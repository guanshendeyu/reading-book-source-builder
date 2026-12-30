import { Fetcher, describeError } from './fetcher.mjs';
import {
  loadHtml, buildSearchRequest, extractField, extractFieldList, parseValueRule, parseListRule, parseRuleUrl,
} from './rules.mjs';
import { extractSearchResults, extractChapters, evaluateContentRule } from './evaluate.mjs';
import { findTocNextPageAnchor, findContentNextPageAnchor, tocParentNodes } from './pagination.mjs';
import { contentNoiseMetrics } from './book.mjs';
import {
  countReadableChars, isHttpProtocol, normalizeSpace, punctuationCount, resolveUrl, sameSite, stripTags,
  titleMatches, truncate, isUrlRelatedToBook, containsRuleScriptSyntax,
} from './util.mjs';

export const VALIDATOR_VERSION = '1.0.3.123019';
export const PILOT_LIMITS = Object.freeze({
  requiredBooks: 2,
  requiredChaptersPerBook: 2,
  minContentChars: 80,
  maxContentLinkRatio: 0.12,
  maxContentNoiseRatio: 0.25,
  minParagraphMarkers: 1,
  maxTocPages: 200,
  maxContentPages: 12,
});

function normalizeUrlForCycle(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href.replace(/\/$/, '');
  } catch {
    return String(url || '');
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 字段白名单对照 LegadoTeam/legado 3.25 的 BookSource 及各 rule 数据类。 */
export function validateSchema(source) {
  const errors = [];
  const warnings = [];
  if (!isObject(source)) return { ok: false, errors: ['书源不是 JSON 对象'], warnings };
  if (source.bookSourceType !== 0) errors.push('bookSourceType 必须为 0（文本）');
  for (const key of ['bookSourceUrl', 'bookSourceName', 'searchUrl']) {
    if (typeof source[key] !== 'string' || !source[key].trim()) errors.push(`缺少字符串字段 ${key}`);
  }
  if (source.bookSourceUrl && !isHttpProtocol(source.bookSourceUrl)) errors.push('bookSourceUrl 不是 http(s) 地址');
  if (source.bookSourceUrl && !/^https?:\/\/[^/\s]+/.test(source.bookSourceUrl)) errors.push('bookSourceUrl 格式异常');
  if (typeof source.enabled !== 'boolean') errors.push('enabled 必须是布尔值');
  if (typeof source.enabledExplore !== 'boolean') errors.push('enabledExplore 必须是布尔值');
  for (const key of ['searchUrl', 'ruleSearch', 'ruleBookInfo', 'ruleToc', 'ruleContent']) {
    if (!(key in source)) errors.push(`缺少字段 ${key}`);
  }
  if (source.header != null) {
    try {
      const h = typeof source.header === 'string' ? JSON.parse(source.header) : source.header;
      if (!isObject(h)) errors.push('header 应为 JSON 对象字符串');
    } catch {
      errors.push('header 不是有效 JSON');
    }
  }
  const ruleKeys = {
    ruleSearch: ['checkKeyWord', 'bookList', 'name', 'author', 'intro', 'kind', 'lastChapter', 'updateTime', 'bookUrl', 'coverUrl', 'wordCount'],
    ruleBookInfo: ['init', 'name', 'author', 'intro', 'kind', 'lastChapter', 'updateTime', 'coverUrl', 'tocUrl', 'wordCount', 'canReName', 'downloadUrls'],
    ruleToc: ['preUpdateJs', 'chapterList', 'chapterName', 'chapterUrl', 'formatJs', 'isVolume', 'isVip', 'isPay', 'updateTime', 'nextTocUrl'],
    ruleContent: ['content', 'title', 'nextContentUrl', 'webJs', 'sourceRegex', 'replaceRegex', 'imageStyle', 'imageDecode', 'payAction'],
  };
  for (const [ruleName, allowed] of Object.entries(ruleKeys)) {
    if (!(ruleName in source)) continue;
    if (!isObject(source[ruleName])) {
      errors.push(`${ruleName} 应为对象`);
      continue;
    }
    for (const [key, value] of Object.entries(source[ruleName])) {
      if (value == null || value === '') continue;
      if (!allowed.includes(key)) errors.push(`${ruleName}.${key} 不在 3.25 的已知字段中`);
      if (typeof value !== 'string') {
        errors.push(`${ruleName}.${key} 应为字符串`);
        continue;
      }
      if (containsRuleScriptSyntax(value)) errors.push(`${ruleName}.${key} 含脚本/模板注入片段，本工具只允许纯 @css 规则`);
    }
  }
  const checkList = (rule, name) => {
    if (!rule) return;
    try { parseListRule(rule); } catch (e) { errors.push(`${name}: ${e.message}`); }
  };
  const checkValue = (rule, name) => {
    if (!rule) return;
    try { parseValueRule(rule); } catch (e) { errors.push(`${name}: ${e.message}`); }
  };
  checkList(source.ruleSearch?.bookList, 'ruleSearch.bookList');
  checkValue(source.ruleSearch?.name, 'ruleSearch.name');
  checkValue(source.ruleSearch?.bookUrl, 'ruleSearch.bookUrl');
  checkList(source.ruleToc?.chapterList, 'ruleToc.chapterList');
  checkValue(source.ruleToc?.chapterName, 'ruleToc.chapterName');
  checkValue(source.ruleToc?.chapterUrl, 'ruleToc.chapterUrl');
  checkValue(source.ruleContent?.content, 'ruleContent.content');
  if (!source.ruleSearch?.bookList || !source.ruleSearch?.name || !source.ruleSearch?.bookUrl) errors.push('ruleSearch 缺少 bookList/name/bookUrl 必要规则');
  if (!source.ruleToc?.chapterList || !source.ruleToc?.chapterName || !source.ruleToc?.chapterUrl) errors.push('ruleToc 缺少 chapterList/chapterName/chapterUrl 必要规则');
  if (!source.ruleContent?.content) errors.push('ruleContent.content 为空');
  if (typeof source.searchUrl === 'string') {
    const withoutAllowedPlaceholders = source.searchUrl
      .replace(/\{\{key\}\}/g, '')
      .replace(/\{\{page\}\}/g, '');
    if (containsRuleScriptSyntax(withoutAllowedPlaceholders)) {
      errors.push('searchUrl 含脚本/模板注入片段，只允许 {{key}}/{{page}} 占位符');
    }
  }
  try {
    const parsed = parseRuleUrl(source.searchUrl, source.bookSourceUrl || 'https://example.invalid');
    const u = new URL(parsed.template, source.bookSourceUrl || 'https://example.invalid');
    if (!/{{key}}/.test(source.searchUrl)) errors.push('searchUrl 缺少 {{key}} 关键字占位符');
    if (!['http:', 'https:'].includes(u.protocol)) errors.push('searchUrl 不是 http(s) 地址');
  } catch (error) {
    errors.push('searchUrl 不能按 URL 解析：' + error.message);
  }
  return { ok: errors.length === 0, errors, warnings };
}

function failedStage(stage, error, message) {
  return { status: 'fail', stage, message: message || error?.message || '阶段未通过', error: error ? describeError(error) : null };
}

function normalizeError(error) {
  return describeError(error);
}

/**
 * 在本地执行与阅读 3.25 生成规则写法一致的解析路径，按真实的搜索→详情→目录→正文请求逐层验收。
 * 严格的“全链路本地通过”要求搜索至少返回两本不同的站内书，且两本各有两个章节抽到足够正文。
 * 该验收不是 Android APP 真机测试，也不覆盖 JS/WebView、登录态、付费章节或脚本接口。
 */
export async function validateBookSource(source, { fetcher, keyword, page = 1, limits = PILOT_LIMITS, onProgress = null } = {}) {
  const started = Date.now();
  const schema = validateSchema(source);
  const report = {
    validatorVersion: VALIDATOR_VERSION,
    generatedFor: '原版阅读 3.25 传统 JSON 书源（本地兼容子集验证）',
    status: 'failed',
    keyword: String(keyword || '我的'),
    limits,
    schema,
    stages: {
      search: { status: 'skipped', message: '尚未执行' },
      detail: { status: 'skipped', message: '尚未执行' },
      toc: { status: 'skipped', message: '尚未执行' },
      content: { status: 'skipped', message: '尚未执行' },
    },
    books: [],
    elapsedMs: 0,
    requests: 0,
  };
  const progress = (message) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress(message); } catch { /* 进度回调失败不影响验收 */ }
  };
  if (!schema.ok) {
    report.stages.search = failedStage('schema', null, '书源结构校验未通过：' + schema.errors[0]);
    report.elapsedMs = Date.now() - started;
    return report;
  }
  const f = fetcher || new Fetcher();
  const before = f.requestCount;
  const finish = () => {
    report.requests = f.requestCount - before;
    report.elapsedMs = Date.now() - started;
    return report;
  };
  let request;
  try {
    request = buildSearchRequest(source, report.keyword, page);
  } catch (error) {
    report.stages.search = failedStage('search', error, `构造搜索请求失败：${error.message}`);
    return finish();
  }
  let searchRes;
  try {
    searchRes = await f.submitForm(request.url, { method: request.method, body: request.body, charset: request.charset });
  } catch (error) {
    report.stages.search = failedStage('search', error, `搜索请求失败：${error.message}`);
    if (error.code === 'ROBOTS_DISALLOWED') report.stages.search.complianceStop = true;
    return finish();
  }
  let search$;
  try {
    search$ = loadHtml(searchRes.html);
  } catch (error) {
    report.stages.search = failedStage('search', error, '搜索页 HTML 无法解析');
    return finish();
  }
  const extracted = extractSearchResults(search$, source.ruleSearch, searchRes.url);
  const visibleSearch = searchRes.html;
  report.stages.search = {
    status: extracted.results.length >= limits.requiredBooks ? 'pass' : extracted.results.length > 0 ? 'fail' : 'fail',
    message: extracted.error
      ? `搜索规则执行失败：${extracted.error}`
      : extracted.results.length >= limits.requiredBooks
        ? `找到 ${extracted.results.length} 本可用书籍`
        : extracted.results.length === 1 ? '只找到 1 本可用书籍，不足以做两本书的交叉验证' : '搜索页未执行出书籍列表（可能是脚本搜索、验证码、登录限制或规则不匹配）',
    bookNodes: extracted.items.length,
    validBooks: extracted.results.length,
    requestUrl: request.url,
    finalUrl: searchRes.url,
    method: request.method,
    books: extracted.results.slice(0, 6).map((r) => ({ name: r.name, author: r.author || '', bookUrl: r.bookUrl, coverUrl: r.coverUrl || '', kind: r.kind || '', introPreview: r.intro ? truncate(r.intro, 100) : '' })),
    hint: /登录|登陆|sign in|login|验证码|人机验证|captcha|拖动|滑块|安全验证/i.test(visibleSearch) ? '搜索页文本中出现登录或验证提示，工具不会绕过，需重新评估该站是否适合自动制作' : '',
  };
  if (extracted.results.length === 0) return finish();

  const candidates = extracted.results.slice(0, limits.requiredBooks);
  const books = [];
  for (let bi = 0; bi < candidates.length; bi += 1) {
    const searchBook = candidates[bi];
    const book = {
      index: bi + 1,
      searchName: searchBook.name,
      searchAuthor: searchBook.author || '',
      searchUrl: searchBook.bookUrl,
      detailUrl: '',
      title: '',
      author: '',
      tocUrl: '',
      chapterCount: 0,
      verifiedChapters: [],
      status: 'failed',
      stages: {
        detail: { status: 'fail', message: '未执行' },
        toc: { status: 'skipped', message: '未执行' },
        content: { status: 'skipped', message: '未执行' },
      },
    };
    books.push(book);
    if (!sameSite(searchBook.bookUrl, source.bookSourceUrl)) {
      book.stages.detail = failedStage('detail', null, '搜索结果指向站外地址，本工具不自动跨站验证');
      continue;
    }
    let detailRes;
    try {
      detailRes = await f.getPage(searchBook.bookUrl);
    } catch (error) {
      book.stages.detail = failedStage('detail', error, `打开详情页失败：${error.message}`);
      continue;
    }
    book.detailUrl = detailRes.url;
    let detail$;
    try {
      detail$ = loadHtml(detailRes.html);
    } catch (error) {
      book.stages.detail = failedStage('detail', error, '详情页 HTML 无法解析');
      continue;
    }
    const info = {};
    let infoError = '';
    for (const [key, rule] of Object.entries(source.ruleBookInfo || {})) {
      if (!rule) continue;
      try {
        info[key] = extractField(detail$, null, rule);
      } catch (error) {
        infoError ||= `${key}: ${error.message}`;
      }
    }
    const detailTitle = normalizeSpace(info.name || searchBook.name);
    book.title = detailTitle;
    book.author = normalizeSpace(info.author || searchBook.author || '');
    book.authorPreview = truncate(book.author, 40);
    book.coverUrl = info.coverUrl ? resolveUrl(info.coverUrl, detailRes.url) : '';
    book.introPreview = info.intro ? truncate(normalizeSpace(info.intro), 100) : '';
    book.kind = normalizeSpace(info.kind || '');
    if (infoError) {
      book.stages.detail = failedStage('detail', null, `详情字段规则执行失败：${infoError}`);
      continue;
    }
    if (!detailTitle || !titleMatches(detailTitle, searchBook.name)) {
      book.stages.detail = failedStage('detail', null, `详情书名与搜索结果不一致：搜索「${searchBook.name}」，详情「${detailTitle || '空'}」`);
      continue;
    }
    book.stages.detail = { status: 'pass', message: `详情页书名匹配：${truncate(detailTitle, 48)}` };

    const tocRuleUrl = info.tocUrl ? resolveUrl(info.tocUrl, detailRes.url) : '';
    let tocRes = detailRes;
    let toc$ = detail$;
    if (tocRuleUrl && tocRuleUrl.replace(/\/$/, '') !== detailRes.url.replace(/\/$/, '')) {
      if (!sameSite(tocRuleUrl, source.bookSourceUrl)) {
        book.stages.toc = failedStage('toc', null, '目录入口指向站外，本工具不跨站验证');
        continue;
      }
      try {
        tocRes = await f.getPage(tocRuleUrl);
        toc$ = loadHtml(tocRes.html);
      } catch (error) {
        book.stages.toc = failedStage('toc', error, `打开目录页失败：${error.message}`);
        continue;
      }
    }
    book.tocUrl = tocRes.url;
    // 目录分页：APP 在 nextTocUrl 只返回一个链接时逐页跟随（BookChapterList 3.25）。
    // 验证器按同一方式翻到最后一页并合并章节；如果页面明明还有“下一页”而规则缺失/未命中，直接失败，
    // 不能把“只有第一页”的目录判为通过。
    const tocChapters = [];
    const seenTocUrls = new Set([normalizeUrlForCycle(tocRes.url)]);
    let currentToc$ = toc$;
    let currentTocUrl = tocRes.url;
    let tocPages = 1;
    let tocError = '';
    const isReversedToc = String(source.ruleToc.chapterList || '').startsWith('-');
    while (true) {
      let pageToc;
      try {
        pageToc = extractChapters(currentToc$, source.ruleToc, currentTocUrl);
      } catch (error) {
        tocError = `目录第 ${tocPages} 页规则执行失败：${error.message}`;
        break;
      }
      if (pageToc.error) {
        tocError = `目录第 ${tocPages} 页规则执行失败：${pageToc.error}`;
        break;
      }
      if (pageToc.chapters.length === 0) {
        tocError = `目录第 ${tocPages} 页没有解析到有效章节`;
        break;
      }
      tocChapters.push(...pageToc.chapters);
      const nextAnchor = findTocNextPageAnchor(currentToc$, currentTocUrl, tocParentNodes(currentToc$, source.ruleToc.chapterList));
      let nextUrl = '';
      if (source.ruleToc.nextTocUrl) {
        try {
          const rawNext = extractFieldList(currentToc$, null, source.ruleToc.nextTocUrl).map((v) => String(v).trim()).filter(Boolean);
          if (rawNext.length > 1) {
            tocError = `nextTocUrl 规则在目录第 ${tocPages} 页命中 ${rawNext.length} 个链接，Legado 会并发当成多页而不会逐页跟随`;
            break;
          }
          nextUrl = rawNext.length === 1 ? resolveUrl(rawNext[0], currentTocUrl) : '';
        } catch (error) {
          tocError = `目录下一页规则执行失败：${error.message}`;
          break;
        }
      }
      if (!nextUrl) {
        if (nextAnchor) tocError = source.ruleToc.nextTocUrl
          ? 'nextTocUrl 规则没有命中目录里的下一页链接'
          : '目录页面还有“下一页”，但书源没有 nextTocUrl 规则，APP 只会显示第一页';
        break;
      }
      if (isReversedToc && tocPages === 1 && nextAnchor) {
        tocError = '倒序目录同时带分页，当前版本暂未支持合并顺序';
        break;
      }
      if (tocPages >= limits.maxTocPages) {
        tocError = `目录超过 ${limits.maxTocPages} 页，当前版本暂不判通过`;
        break;
      }
      if (!sameSite(nextUrl, source.bookSourceUrl)) {
        tocError = '目录下一页指向站外，本工具不跨站验证';
        break;
      }
      const nextKey = normalizeUrlForCycle(nextUrl);
      if (seenTocUrls.has(nextKey)) {
        tocError = '目录下一页形成循环，已停止而不是判为通过';
        break;
      }
      try {
        const nextPage = await f.getPage(nextUrl);
        seenTocUrls.add(nextKey);
        seenTocUrls.add(normalizeUrlForCycle(nextPage.url));
        currentToc$ = loadHtml(nextPage.html);
        currentTocUrl = nextPage.url;
        tocPages += 1;
        progress(`正在验收目录：已打开第 ${tocPages} 页，之前累计已解析 ${tocChapters.length} 章，正在解析本页…`);
      } catch (error) {
        tocError = `打开目录第 ${tocPages + 1} 页失败：${error.message}`;
        break;
      }
    }
    book.chapterCount = tocChapters.length;
    book.tocPages = tocPages;
    if (tocError) {
      book.stages.toc = failedStage('toc', null, tocError);
      continue;
    }
    const toc = { chapters: tocChapters };
    if (toc.chapters.length < limits.requiredChaptersPerBook) {
      book.stages.toc = failedStage('toc', null, `只解析到 ${toc.chapters.length} 个有效章节，至少需要 ${limits.requiredChaptersPerBook} 个`);
      continue;
    }
    // 不能只看“能抽出一组成组链接”：全站“最近更新/推荐”也常常是一组链接，却不属于当前这本书。
    // 抽样要求至少 80% 的章节链接与详情页 URL 指向同一本书（公共路径前缀、书名 slug 或书籍数字 ID）。
    const relatedChapters = toc.chapters.filter((c) => isUrlRelatedToBook(c.url, book.detailUrl));
    if (relatedChapters.length < Math.max(limits.requiredChaptersPerBook, Math.ceil(toc.chapters.length * 0.8))) {
      book.stages.toc = failedStage('toc', null, `解析到 ${toc.chapters.length} 个链接，但只有 ${relatedChapters.length} 个看起来属于当前这本书的章节目录；可能误把首页“最近更新/推荐阅读”等全站列表当成了章节列表`);
      continue;
    }
    book.stages.toc = {
      status: 'pass',
      message: `解析到 ${toc.chapters.length} 个有效章节${tocPages > 1 ? `（目录分 ${tocPages} 页合并）` : ''}（与当前书地址/书籍标识关联）`,
      relatedChapters: relatedChapters.length,
      tocPages,
      first: toc.chapters.slice(0, 3).map((c) => ({ title: truncate(c.title, 48), url: c.url })),
    };
    const picks = [];
    const addPick = (i) => {
      if (i >= 0 && i < toc.chapters.length && !picks.some((p) => p.url === toc.chapters[i].url)) picks.push(toc.chapters[i]);
    };
    addPick(0);
    addPick(Math.floor(toc.chapters.length / 2));
    addPick(toc.chapters.length - 1);
    addPick(1);
    for (const ch of picks.slice(0, 3)) {
      if (book.verifiedChapters.filter((x) => x.status === 'pass').length >= limits.requiredChaptersPerBook) break;
      const sample = { title: truncate(ch.title, 60), url: ch.url, status: 'fail', chars: 0, punct: 0 };
      book.verifiedChapters.push(sample);
      if (!sameSite(ch.url, source.bookSourceUrl)) {
        sample.message = '章节链接指向站外，本工具不跨站验证';
        continue;
      }
      let chRes;
      try {
        chRes = await f.getPage(ch.url);
      } catch (error) {
        sample.message = `打开章节失败：${error.message}`;
        continue;
      }
      let ch$;
      try {
        ch$ = loadHtml(chRes.html);
      } catch {
        sample.message = '章节页 HTML 无法解析';
        continue;
      }
      const contentSelector = parseValueRule(source.ruleContent.content).selector;
      const chIndex = toc.chapters.findIndex((c) => c.url === ch.url);
      const nextChapterUrl = chIndex >= 0 ? toc.chapters[chIndex + 1]?.url || '' : '';
      const contentParts = [];
      const seenContentUrls = new Set([normalizeUrlForCycle(ch.url), normalizeUrlForCycle(chRes.url)]);
      let currentContent$ = ch$;
      let currentContentUrl = chRes.url;
      let contentPagesFail = '';
      // 正文分页：APP 逐页跟随 nextContentUrl 并把各页正文拼接（BookContent 3.25）。
      // 验证器按同一语义累计每页正文，不能只读第一页就把章节判为通过。
      while (true) {
        let pageRaw = '';
        try {
          pageRaw = evaluateContentRule(currentContent$, source.ruleContent, currentContentUrl).raw;
        } catch (error) {
          contentPagesFail = `正文第 ${contentParts.length + 1} 页规则执行失败：${error.message}`;
          break;
        }
        if (contentParts.length > 0 && countReadableChars(normalizeSpace(stripTags(pageRaw))) === 0) {
          contentPagesFail = `正文第 ${contentParts.length + 1} 页没有可用正文，nextContentUrl 可能指向了无关页面`;
          break;
        }
        contentParts.push({ url: currentContentUrl, raw: pageRaw });
        const contentNode = contentSelector ? currentContent$(contentSelector).first().get(0) : null;
        const nextAnchor = contentNode ? findContentNextPageAnchor(currentContent$, currentContentUrl, contentNode) : null;
        let nextUrl = '';
        if (source.ruleContent.nextContentUrl) {
          try {
            const rawNext = extractFieldList(currentContent$, null, source.ruleContent.nextContentUrl).map((v) => String(v).trim()).filter(Boolean);
            if (rawNext.length > 1) {
              contentPagesFail = `nextContentUrl 规则在正文第 ${contentParts.length} 页命中 ${rawNext.length} 个链接，Legado 会并发当成多页而不会顺序跟随`;
              break;
            }
            nextUrl = rawNext.length === 1 ? resolveUrl(rawNext[0], currentContentUrl) : '';
          } catch (error) {
            contentPagesFail = `正文下一页规则执行失败：${error.message}`;
            break;
          }
        }
        if (!nextUrl) {
          if (nextAnchor) contentPagesFail = source.ruleContent.nextContentUrl
            ? 'nextContentUrl 规则没有命中正文里的下一页链接'
            : '正文页面还有“下一页”，但书源没有 nextContentUrl 规则，APP 只会显示第一页';
          break;
        }
        if (nextChapterUrl && normalizeUrlForCycle(nextUrl) === normalizeUrlForCycle(nextChapterUrl)) {
          // APP 遇到 mNextChapterUrl 会停止；如果页面上明明还有“下一页”，那就是把下一章误当成了下一页。
          if (nextAnchor) contentPagesFail = 'nextContentUrl 指向了下一章而不是正文下一页，APP 会在第一页停止';
          break;
        }
        if (contentParts.length >= limits.maxContentPages) {
          contentPagesFail = `单章正文超过 ${limits.maxContentPages} 页，当前版本暂不判通过`;
          break;
        }
        if (!sameSite(nextUrl, source.bookSourceUrl)) {
          contentPagesFail = '正文下一页指向站外，本工具不跨站验证';
          break;
        }
        if (seenContentUrls.has(normalizeUrlForCycle(nextUrl))) {
          contentPagesFail = '正文下一页形成循环，已停止而不是判为通过';
          break;
        }
        try {
          const nextContentPage = await f.getPage(nextUrl);
          seenContentUrls.add(normalizeUrlForCycle(nextUrl));
          seenContentUrls.add(normalizeUrlForCycle(nextContentPage.url));
          currentContent$ = loadHtml(nextContentPage.html);
          currentContentUrl = nextContentPage.url;
        } catch (error) {
          contentPagesFail = `打开正文第 ${contentParts.length + 1} 页失败：${error.message}`;
          break;
        }
      }
      sample.pages = contentParts.length;
      sample.perPageChars = contentParts.map((p) => countReadableChars(normalizeSpace(stripTags(p.raw))));
      if (contentPagesFail) {
        sample.message = contentPagesFail;
        continue;
      }
      const raw = contentParts.map((p) => p.raw).join('\n');
      const text = contentParts.map((p) => normalizeSpace(stripTags(p.raw))).join('\n').trim();
      sample.chars = countReadableChars(text);
      sample.punct = punctuationCount(text);
      sample.preview = text ? truncate(text, 120) : '';
      let linkChars = 0;
      let paragraphMarkers = 0;
      let noiseRatio = 0;
      try {
        const raw$ = loadHtml(raw);
        for (const a of raw$('a').toArray()) linkChars += countReadableChars(raw$(a).text());
        paragraphMarkers = raw$('p').length + raw$('br').length;
        const noise = contentNoiseMetrics(raw$, raw$('body').get(0));
        noiseRatio = noise.noiseTextLen / Math.max(1, sample.chars);
        sample.noiseChars = noise.noiseTextLen;
        sample.noiseRatio = Number(noiseRatio.toFixed(3));
      } catch { /* 下方统一按正文不足处理 */ }
      sample.linkRatio = Number((linkChars / Math.max(1, sample.chars)).toFixed(3));
      if (!raw || sample.chars < limits.minContentChars) {
        sample.message = `正文过短或为空（可读字符 ${sample.chars}，门槛 ${limits.minContentChars}）`;
        continue;
      }
      if (sample.linkRatio > limits.maxContentLinkRatio) {
        sample.message = `正文容器里链接文字占比 ${Math.round(sample.linkRatio * 100)}%，可能抓到了导航、推荐或列表页`;
        continue;
      }
      if (noiseRatio > limits.maxContentNoiseRatio) {
        sample.message = `正文容器里夹杂了约 ${Math.round(noiseRatio * 100)}% 的页眉、导航、评论或推荐等非正文内容（门槛 ${Math.round(limits.maxContentNoiseRatio * 100)}%）`;
        continue;
      }
      if (sample.punct < 1) {
        sample.message = '提取结果几乎没有标点，可能只抓到了标题或导航';
        continue;
      }
      if (paragraphMarkers < limits.minParagraphMarkers) {
        sample.message = '正文里没有段落或换行结构，可能是导航拼接或非正文容器';
        continue;
      }
      sample.status = 'pass';
      sample.message = `正文 ${sample.chars} 个可读字符${sample.pages > 1 ? `（${sample.pages} 页合并）` : ''}`;
    }
    const passedChapters = book.verifiedChapters.filter((x) => x.status === 'pass');
    if (passedChapters.length >= limits.requiredChaptersPerBook) {
      const paginatedCount = passedChapters.filter((x) => x.pages > 1).length;
      book.stages.content = {
        status: 'pass',
        message: `抽检 ${passedChapters.length} 个不同章节，均提取到有效正文${paginatedCount ? `（其中 ${paginatedCount} 个章节已验证正文分页合并）` : ''}`,
        paginatedChapters: paginatedCount,
      };
    } else {
      book.stages.content = { status: 'fail', message: `只验证到 ${passedChapters.length} 个有效正文章节，需要 ${limits.requiredChaptersPerBook} 个`, failures: book.verifiedChapters.filter((x) => x.status !== 'pass').map((x) => ({ title: x.title, message: x.message })) };
    }
    book.status = book.stages.content.status === 'pass' ? 'passed' : 'partial';
  }

  const fullPassed = books.filter((b) => b.stages.detail.status === 'pass' && b.stages.toc.status === 'pass' && b.stages.content.status === 'pass');
  report.stages.detail = {
    status: books.length > 0 && books.every((b) => b.stages.detail.status === 'pass') ? 'pass' : 'fail',
    message: `${books.filter((b) => b.stages.detail.status === 'pass').length}/${books.length} 本通过`,
  };
  report.stages.toc = {
    status: books.length > 0 && books.every((b) => b.stages.toc.status === 'pass') ? 'pass' : 'fail',
    message: `${books.filter((b) => b.stages.toc.status === 'pass').length}/${books.length} 本通过`,
  };
  report.stages.content = {
    status: books.length > 0 && books.every((b) => b.stages.content.status === 'pass') ? 'pass' : 'fail',
    message: `${books.filter((b) => b.stages.content.status === 'pass').length}/${books.length} 本通过`,
  };
  report.books = books;
  report.stages.search.status = extracted.results.length >= limits.requiredBooks ? 'pass' : 'fail';
  report.status = report.stages.search.status === 'pass' && fullPassed.length >= limits.requiredBooks ? 'passed' : (fullPassed.length > 0 || (report.stages.search.status === 'pass' && books.some((b) => b.stages.toc.status === 'pass'))) ? 'partial' : 'failed';
  report.summary = report.status === 'passed'
    ? `本地全链路通过：搜索得到 ${extracted.results.length} 本书，抽检 ${fullPassed.length} 本 × ${limits.requiredChaptersPerBook} 个章节。`
    : report.status === 'partial'
      ? `仅部分通过：${fullPassed.length}/${limits.requiredBooks} 本书完成搜索→详情→目录→正文验证。`
      : '未达到两本书的全链路本地验证门槛。';
  report.realAppTested = false;
  report.disclaimer = '这是本地兼容子集验证，不是 Android 阅读 3.25 真机导入测试；未覆盖 JS/WebView、登录、验证码、付费章节或脚本接口。';
  return finish();
}
