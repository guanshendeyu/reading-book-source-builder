import { Fetcher, PilotError, describeError } from './fetcher.mjs';
import {
  loadHtml, fieldRule, extractField, extractFieldList, buildSearchRequest, parseValueRule,
} from './rules.mjs';
import {
  discoverSearchForms, discoverKeywordCandidates, deriveSiteName, buildSearchCandidates, buildTocCandidates,
  detectDescendingChapterNumbers,
} from './discover.mjs';
import { extractSearchResults, extractChapters } from './evaluate.mjs';
import { analyzeBookInfo, findContentCandidates } from './book.mjs';
import { validateBookSource, VALIDATOR_VERSION, PILOT_LIMITS } from './validate.mjs';
import { findTocNextPageAnchor, nextPageRuleFromAnchor, findContentNextPageAnchor, tocParentNodes } from './pagination.mjs';
import {
  canonicalSourceUrl, normalizeInputUrl, resolveUrl, sameSite, stripTags, normalizeSpace,
  countReadableChars, punctuationCount, titleMatches, truncate, isUrlRelatedToBook,
} from './util.mjs';

export const PILOT_VERSION = '1.0.3.123019';
const MAX_TOC_PAGES = 200;
const MAX_CONTENT_PAGES = 12;
// 站点级分页探测：验证抽到的书可能只是短篇（目录只有一页）。再往同站搜索结果里
// 多看几本，找到确实分页的书来推导 nextTocUrl；上限避免在大站点上无限请求。
const MAX_TOC_PROBE_BOOKS = 16;
// 推导 nextTocUrl 只需证明规则能连续翻几页；不为一本上千章的长书把整个目录抓完。
const MAX_TOC_PROBE_PAGES = 4;
const PROBE_STOP_CODES = new Set(['ROBOTS_DISALLOWED', 'ROBOTS_UNAVAILABLE', 'REQUEST_BUDGET', 'PRIVATE_ADDRESS', 'INVALID_URL']);

const STAGE_LABELS = {
  fetch: '打开网站',
  search: '寻找搜索并验证结果',
  detail: '读取详情',
  toc: '识别目录',
  content: '抽取并交叉验证正文',
  validate: '本地全链路验收',
};
const STAGE_ORDER = ['fetch', 'search', 'detail', 'toc', 'content', 'validate'];

export const PILOT_LIMITATIONS = Object.freeze([
  '本地兼容子集验证不等于原版阅读 3.25 真机导入测试；真机导入仍需人工完成。',
  '当前版本只支持无需登录、无需脚本渲染的公开 HTML 页面；不执行 @js、WebView、登录、验证码、付费墙或 DRM。',
  '识别站内搜索、书籍详情、目录、正文；支持由公开 HTML 中“下一页”链接驱动的目录分页（nextTocUrl，最多 200 页）与正文分页（nextContentUrl，单章最多 12 页），并会在本地验收中实际翻完。不生成发现页或搜索分页；脚本/无限滚动加载的下一页、倒序且分页的目录暂不支持。',
  '标题/作者/封面等展示字段是可选项；跨两本书验证的是搜索→详情→目录→正文的可执行链路，不保证站点所有字段或后续章节都正确。',
  '网站改版后书源可能失效；本地通过只代表生成时当前网络与页面的抽检结果。',
  '不内置任何站点清单或书源合集，只对用户有权访问的公开页面生成规则，不提供批量下载、存储或传播正文的功能。',
]);

function stageRecord(id, status, message, extra = {}) {
  return { id, label: STAGE_LABELS[id] || id, status, message, ...extra };
}

function pilotErrorFrom(error, stage) {
  if (error instanceof PilotError) return error;
  const message = error?.message || String(error);
  return new PilotError(stage === 'fetch' || stage === 'search' ? 'INVALID_INPUT_OR_NETWORK' : 'GENERATION_ERROR', message);
}

function createValidatorFetcher(options) {
  if (options.validatorFetcher) return options.validatorFetcher;
  return new Fetcher({
    allowPrivate: options.allowPrivate === true,
    minDelayMs: options.validationDelayMs ?? options.minDelayMs ?? 450,
    timeoutMs: options.timeoutMs ?? 18000,
    respectRobots: options.respectRobots !== false,
    maxRequests: options.validationMaxRequests ?? 500,
  });
}

function normalizePageUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href.replace(/\/$/, '');
  } catch {
    return String(url || '');
  }
}

const FATAL_FETCH_CODES = new Set(['ROBOTS_DISALLOWED', 'ROBOTS_UNAVAILABLE', 'REQUEST_BUDGET', 'PRIVATE_ADDRESS', 'INVALID_URL']);

/**
 * 目录分页：从第一页的“下一页”链接生成 nextTocUrl，顺着翻到最后一页并合并章节。
 * 3.25 的 BookChapterList 在 nextTocUrl 仅返回一个 URL 时逐页跟随，并在已见 URL 处防循环；
 * 这里按同一语义预演，遇到循环、空页、归属错误、超过页数上限等则拒绝生成“只含第一页”的半成品。
 */
async function followTocPagination({ fetcher, tocDom, tocUrl, cand, ruleToc, firstChapters, bookUrl, onPage = null, stopAfterPages = 0 }) {
  const firstAnchor = findTocNextPageAnchor(tocDom, tocUrl, cand.parentNode);
  if (!firstAnchor) return { ruleToc, chapters: firstChapters, pages: 1, pageSizes: [firstChapters.length], pagination: null };
  const nextTocUrl = nextPageRuleFromAnchor(tocDom, firstAnchor.anchor, firstAnchor.text);
  if (!nextTocUrl) return { error: '目录有“下一页”，但无法生成稳定的下一页链接规则' };
  const trace = [{
    page: 1, url: tocUrl, chapterCount: firstChapters.length, added: firstChapters.length,
    first: truncate(firstChapters[0]?.title || '', 48), last: truncate(firstChapters[firstChapters.length - 1]?.title || '', 48),
    nextLink: { text: firstAnchor.text, href: firstAnchor.href }, nextRule: nextTocUrl,
  }];
  const fail = (message) => ({ error: message, trace });
  let currentDom = tocDom;
  let currentUrl = tocUrl;
  const chapters = [...firstChapters];
  const knownUrls = new Set([normalizePageUrl(tocUrl)]);
  const pageSizes = [firstChapters.length];
  let pages = 1;
  while (true) {
    let hrefs = [];
    try { hrefs = extractFieldList(currentDom, null, nextTocUrl).map((v) => v.trim()).filter(Boolean); } catch (error) { return fail(`目录下一页规则执行失败：${error.message}`); }
    if (hrefs.length > 1) return fail(`nextTocUrl 规则在目录第 ${pages} 页命中 ${hrefs.length} 个链接，Legado 会并发当成多页而不会逐页跟随；已拒绝生成`);
    const raw = hrefs[0] || '';
    const nextUrl = resolveUrl(raw, currentUrl);
    if (!nextUrl) {
      // 规则没有产出链接时，确认当前页确实没有可点的“下一页”锚点（最后页通常是无链接的“下一页”文本）。
      const anchorStillThere = findTocNextPageAnchor(currentDom, currentUrl, tocParentNodes(currentDom, ruleToc.chapterList));
      if (anchorStillThere) return fail(`nextTocUrl 规则没有命中目录里的下一页链接（当前页 ${currentUrl} 的“下一页”实际指向 ${anchorStillThere.href}）`);
      break;
    }
    if (pages >= MAX_TOC_PAGES) return fail(`目录超过 ${MAX_TOC_PAGES} 页，当前版本暂不自动生成，避免只取前几页`);
    if (!sameSite(nextUrl, bookUrl)) return fail('目录下一页指向站外');
    if (knownUrls.has(normalizePageUrl(nextUrl))) return fail(`目录下一页形成循环，已停止而不是生成不完整目录（重复 URL：${nextUrl}）`);
    let nextPage;
    try {
      nextPage = await fetcher.getPage(nextUrl);
    } catch (error) {
      if (FATAL_FETCH_CODES.has(error.code)) throw error;
      trace.push({ page: pages + 1, requestedUrl: nextUrl, error: error.message });
      return fail(`打开目录第 ${pages + 1} 页失败：${error.message}（请求 URL：${nextUrl}）`);
    }
    knownUrls.add(normalizePageUrl(nextUrl));
    knownUrls.add(normalizePageUrl(nextPage.url));
    const nextDom = loadHtml(nextPage.html);
    let extracted;
    try { extracted = extractChapters(nextDom, ruleToc, nextPage.url); } catch (error) { trace.push({ page: pages + 1, requestedUrl: nextUrl, url: nextPage.url, error: error.message }); return fail(`目录第 ${pages + 1} 页解析失败：${error.message}`); }
    if (extracted.error) { trace.push({ page: pages + 1, requestedUrl: nextUrl, url: nextPage.url, error: extracted.error }); return fail(`目录第 ${pages + 1} 页解析失败：${extracted.error}`); }
    const fresh = extracted.chapters.filter((c) => !chapters.some((old) => old.url === c.url));
    const entry = {
      page: pages + 1, requestedUrl: nextUrl, url: nextPage.url, chapterCount: extracted.chapters.length, added: fresh.length,
      first: truncate(extracted.chapters[0]?.title || '', 48), last: truncate(extracted.chapters[extracted.chapters.length - 1]?.title || '', 48),
      firstTitles: extracted.chapters.slice(0, 3).map((c) => truncate(c.title, 48)),
    };
    trace.push(entry);
    if (extracted.chapters.length === 0) return fail(`目录第 ${pages + 1} 页没有可用章节，已拒绝生成只含第一页的书源（打开 URL：${nextPage.url}）`);
    const related = extracted.chapters.filter((c) => isUrlRelatedToBook(c.url, bookUrl));
    if (related.length < Math.ceil(extracted.chapters.length * 0.8)) return fail(`目录第 ${pages + 1} 页多数链接不像当前书的章节（打开 URL：${nextPage.url}）`);
    if (fresh.length === 0) return fail(`目录第 ${pages + 1} 页没有带来新章节：打开的是 ${nextPage.url}，解析到 ${extracted.chapters.length} 个章节（如「${entry.first}」），全部与已收录章节重复；请核对上一页的“下一页”实际 URL 与 nextTocUrl 规则`);
    chapters.push(...fresh);
    pageSizes.push(fresh.length);
    pages += 1;
    currentDom = nextDom;
    currentUrl = nextPage.url;
    if (typeof onPage === 'function') {
      try { onPage({ pages, totalChapters: chapters.length, url: nextPage.url }); } catch { /* 进度回调不影响翻页 */ }
    }
    if (stopAfterPages > 0 && pages >= stopAfterPages) break;
  }
  return { ruleToc: { ...ruleToc, nextTocUrl }, chapters, pages, pageSizes, pagination: { nextTocUrl, pages, pageSizes }, trace };
}

async function followContentPaginationForSample({ fetcher, dom, pageUrl, contentRule, nextRule }) {
  const selector = parseValueRule(contentRule).selector;
  let currentDom = dom;
  let currentUrl = pageUrl;
  const knownUrls = new Set([normalizePageUrl(pageUrl)]);
  const parts = [];
  while (true) {
    let raw = '';
    try { raw = extractField(currentDom, null, contentRule); } catch (error) { return { error: `正文规则执行失败：${error.message}` }; }
    const text = normalizeSpace(stripTags(raw));
    const chars = countReadableChars(text);
    if (parts.length > 0 && chars === 0) return { error: `正文第 ${parts.length + 1} 页没有可用正文，已拒绝生成缺页正文` };
    parts.push({ url: currentUrl, chars, punct: punctuationCount(text), text });
    const node = selector ? currentDom(selector).first().get(0) : null;
    let nextRaw = '';
    if (nextRule) {
      let hrefs = [];
      try { hrefs = extractFieldList(currentDom, null, nextRule).map((v) => v.trim()).filter(Boolean); } catch (error) { return { error: `正文下一页规则执行失败：${error.message}` }; }
      if (hrefs.length > 1) return { error: `nextContentUrl 规则在正文第 ${parts.length} 页命中 ${hrefs.length} 个链接，Legado 会并发当成多页而不会顺序跟随；已拒绝生成` };
      nextRaw = hrefs[0] || '';
    }
    const nextUrl = nextRule ? resolveUrl(nextRaw, currentUrl) : '';
    const anchorOnPage = node ? findContentNextPageAnchor(currentDom, currentUrl, node) : null;
    if (!nextUrl) {
      if (anchorOnPage) return { error: 'nextContentUrl 规则没有命中正文里的下一页链接' };
      break;
    }
    if (parts.length >= MAX_CONTENT_PAGES) return { error: `单章正文超过 ${MAX_CONTENT_PAGES} 页，当前版本暂不自动生成，避免只取前几页` };
    if (!sameSite(nextUrl, pageUrl)) return { error: '正文下一页指向站外' };
    if (knownUrls.has(normalizePageUrl(nextUrl))) return { error: '正文下一页形成循环，已停止而不是生成缺页正文' };
    let nextPage;
    try {
      nextPage = await fetcher.getPage(nextUrl);
    } catch (error) {
      if (FATAL_FETCH_CODES.has(error.code)) throw error;
      return { error: `打开正文第 ${parts.length + 1} 页失败：${error.message}` };
    }
    knownUrls.add(normalizePageUrl(nextUrl));
    knownUrls.add(normalizePageUrl(nextPage.url));
    currentDom = loadHtml(nextPage.html);
    currentUrl = nextPage.url;
  }
  const joined = parts.map((p) => p.text).join('\n');
  return {
    pages: parts.length,
    perPageChars: parts.map((p) => p.chars),
    chars: countReadableChars(joined),
    punct: punctuationCount(joined),
    preview: truncate(joined, 110),
  };
}

async function attachContentPagination({ fetcher, samplePages, contentCand, contentRule }) {
  const samples = samplePages.map((sample, index) => {
    const node = index === 0 ? contentCand.node : sample.dom(contentCand.selector).first().get(0);
    return { ...sample, node, anchor: node ? findContentNextPageAnchor(sample.dom, sample.page.url, node) : null };
  });
  const base = samples.find((s) => s.anchor);
  if (!base) return { ruleContent: { content: contentRule }, measurements: null, pagination: null };
  const nextContentUrl = nextPageRuleFromAnchor(base.dom, base.anchor.anchor, base.anchor.text);
  if (!nextContentUrl) return { error: '正文里有“下一页”，但无法生成稳定的下一页链接规则' };
  // 同一章节规则在不同章节的正文版式可能不同：只要另一页有“下一页”，固定规则也必须命中原生的下一页锚点。
  for (const sample of samples) {
    if (sample === base || !sample.anchor) continue;
    let raw = '';
    try { raw = extractField(sample.dom, null, nextContentUrl); } catch (error) { return { error: `正文下一页规则在不同章节执行失败：${error.message}` }; }
    if (!resolveUrl(raw, sample.page.url)) return { error: '正文下一页规则在不同章节的下一页链接上不一致' };
  }
  const measurements = [];
  for (const sample of samples) {
    const walked = await followContentPaginationForSample({
      fetcher, dom: sample.dom, pageUrl: sample.page.url, contentRule, nextRule: nextContentUrl,
    });
    if (walked.error) return { error: walked.error };
    measurements.push({ chapter: sample.chapter.title, ...walked });
  }
  return {
    ruleContent: { content: contentRule, nextContentUrl },
    measurements,
    pagination: { nextContentUrl, pages: measurements.map((m) => m.pages), perPageChars: measurements.map((m) => m.perPageChars) },
  };
}

/**
 * 目录分页是“站点模板级”能力，不是某一本书的能力。如果用于验证的书恰好是单页目录的
 * 短篇，它的目录里不会出现“下一页”，也就推导不出 nextTocUrl；但同站另一本长篇可能分页。
 * 这里在验证书没有发现分页时，继续用搜索结果里的同站其它书寻找“有下一页且能翻完”的目录，
 * 用同一套规则（chapterList 已确认可解析）推导 nextTocUrl。只返回真正翻完过的规则；
 * 不会因为某本探测书失败就否定已经通过的验证书。
 */
async function probeSiteTocPagination({ fetcher, source, searchResults, skipBookUrls = [] }) {
  const tried = [];
  const ruleToc = source.ruleToc || {};
  const detailTocRule = source.ruleBookInfo?.tocUrl || '';
  const skip = new Set((skipBookUrls || []).filter(Boolean).map(normalizePageUrl));
  let probed = 0;
  for (const book of Array.isArray(searchResults) ? searchResults : []) {
    if (probed >= MAX_TOC_PROBE_BOOKS) break;
    const bookUrl = book?.bookUrl;
    if (!bookUrl || skip.has(normalizePageUrl(bookUrl))) continue;
    if (!sameSite(bookUrl, source.bookSourceUrl)) continue;
    probed += 1;
    const entry = { bookUrl, title: truncate(book.name || book.title || '', 48) };
    tried.push(entry);
    try {
      const detailPage = await fetcher.getPage(bookUrl);
      const detailDom = loadHtml(detailPage.html);
      let tocUrl = '';
      if (detailTocRule) {
        try { tocUrl = extractField(detailDom, null, detailTocRule); } catch (error) {
          entry.outcome = `目录入口规则执行失败：${truncate(error.message, 80)}`;
          continue;
        }
      }
      tocUrl = resolveUrl(tocUrl, detailPage.url);
      if (!tocUrl || !sameSite(tocUrl, source.bookSourceUrl)) tocUrl = detailPage.url;
      let tocPage = detailPage;
      let tocDom = detailDom;
      if (normalizePageUrl(tocUrl) !== normalizePageUrl(detailPage.url)) {
        tocPage = await fetcher.getPage(tocUrl);
        tocDom = loadHtml(tocPage.html);
      }
      entry.tocUrl = tocPage.url;
      let extracted;
      try {
        extracted = extractChapters(tocDom, ruleToc, tocPage.url);
      } catch (error) {
        entry.outcome = `目录规则执行失败：${truncate(error.message, 80)}`;
        continue;
      }
      if (extracted.error) { entry.outcome = truncate(extracted.error, 100); continue; }
      entry.firstPageChapters = extracted.chapters.length;
      if (extracted.chapters.length === 0) { entry.outcome = '目录第一页没有章节'; continue; }
      const parents = tocParentNodes(tocDom, ruleToc.chapterList);
      const anchor = findTocNextPageAnchor(tocDom, tocPage.url, parents);
      if (!anchor) { entry.outcome = 'single-page'; continue; }
      entry.nextLink = { text: anchor.text, href: anchor.href };
      const nextTocUrl = nextPageRuleFromAnchor(tocDom, anchor.anchor, anchor.text);
      if (!nextTocUrl) { entry.outcome = '无法生成稳定的下一页规则'; continue; }
      const walked = await followTocPagination({
        fetcher, tocDom, tocUrl: tocPage.url, cand: { parentNode: parents[0] || null },
        ruleToc, firstChapters: extracted.chapters, bookUrl, stopAfterPages: MAX_TOC_PROBE_PAGES,
      });
      if (walked.error) { entry.outcome = `翻页验证失败：${truncate(walked.error, 160)}`; continue; }
      if (walked.pages < 2) { entry.outcome = 'single-page'; continue; }
      entry.outcome = 'paged';
      entry.pages = walked.pages;
      entry.pageSizes = walked.pageSizes;
      entry.chapterCount = walked.chapters.length;
      entry.truncated = walked.pages >= MAX_TOC_PROBE_PAGES;
      return {
        found: true, nextTocUrl: walked.ruleToc.nextTocUrl, tried,
        probe: {
          sourceBook: { title: entry.title, bookUrl, tocUrl: tocPage.url },
          pages: walked.pages, pageSizes: walked.pageSizes, chapterCount: walked.chapters.length,
          truncated: entry.truncated,
          nextTocUrl: walked.ruleToc.nextTocUrl,
        },
      };
    } catch (error) {
      entry.outcome = `探测失败：${truncate(error?.message || String(error), 120)}`;
      if (PROBE_STOP_CODES.has(error?.code)) break;
    }
  }
  return { found: false, tried };
}

function publicAttempts(attempts) {
  return attempts.map((x) => ({ keyword: x.keyword, method: x.method || '', candidateGroups: x.candidateGroups ?? 0, validBooks: x.validBooks ?? 0, error: x.error || '' }));
}

/**
 * 输入一个站点入口网址，自动完成分析、规则组装与独立本地验收。
 * 返回 {source, report}。失败时 source 可能为 null，或是一份明确标为未通过的草稿；report.status 是唯一可信状态。
 */
export async function generateBookSource(entryUrl, options = {}) {
  const started = Date.now();
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const f = options.fetcher || new Fetcher({
    allowPrivate: options.allowPrivate === true,
    minDelayMs: options.minDelayMs ?? 450,
    timeoutMs: options.timeoutMs ?? 18000,
    respectRobots: options.respectRobots !== false,
    maxRequests: options.analysisMaxRequests ?? 320,
  });
  const report = {
    tool: '书源小助手（正式版）',
    version: PILOT_VERSION,
    validatorVersion: VALIDATOR_VERSION,
    targetApp: '原版阅读 3.25 · 传统 JSON 书源',
    generatedAt: new Date().toISOString(),
    status: 'failed',
    summary: '尚未完成',
    entryInput: String(entryUrl ?? ''),
    finalEntryUrl: '',
    siteName: '',
    keyword: '',
    stages: [],
    analysis: {},
    localValidation: null,
    realAppTested: false,
    limitations: [...PILOT_LIMITATIONS],
    disclaimer: '本地验证通过只是导入前检查，不等于 Android 真机实测，也不构成对网站内容合法性的背书。请只在有权使用的范围内制作和使用书源。',
    elapsedMs: 0,
    requestsByPhase: { analysis: 0, validation: 0 },
  };
  const stageMap = new Map();
  let currentStage = 'fetch';
  let source = null;
  let validator = null;

  const update = (id, status, message, extra = {}) => {
    stageMap.set(id, stageRecord(id, status, message, extra));
    onProgress({ id, label: STAGE_LABELS[id], status, message });
  };
  const begin = (id, message) => {
    currentStage = id;
    update(id, 'running', message);
  };
  const failPhase = (id, message) => {
    currentStage = id;
    update(id, 'fail', message);
  };

  try {
    begin('fetch', '正在打开网站，检查公开页面与 robots.txt…');
    let normalized;
    try {
      normalized = normalizeInputUrl(entryUrl);
    } catch (error) {
      throw new PilotError('INVALID_INPUT', error.message);
    }
    let entry;
    try {
      entry = await f.getPage(normalized);
    } catch (error) {
      throw pilotErrorFrom(error, 'fetch');
    }
    const entry$ = loadHtml(entry.html);
    const siteName = deriveSiteName(entry$, entry.url);
    const baseUrl = canonicalSourceUrl(entry.url);
    report.finalEntryUrl = entry.url;
    report.baseUrl = baseUrl;
    report.siteName = siteName;
    update('fetch', 'pass', `已打开「${siteName}」：${entry.url}（编码：${entry.charset}，${entry.bytes} 字节）`, { finalUrl: entry.url, charset: entry.charset, bytes: entry.bytes });

    // ---------- 搜索入口与首个关键词 ----------
    begin('search', '正在寻找站内搜索表单…');
    let forms;
    try {
      forms = await discoverSearchForms(f, entry);
    } catch (error) {
      throw pilotErrorFrom(error, 'search');
    }
    report.analysis.searchForm = forms.map((x) => ({ method: x.method, action: x.actionUrl, charset: x.charset, fieldCount: x.fieldCount, keywordParam: x.keywordName }));
    const keywordCandidates = discoverKeywordCandidates(entry$, entry.url, String(options.keyword || '').trim());
    report.analysis.triedKeywords = keywordCandidates;
    update('search', 'running', `找到 ${forms.length} 个搜索入口候选，正在用网站内容自动挑选测试书名并解析结果…`);
    const attempts = [];
    const searchOptions = [];
    const MAX_OPTIONS = 3;
    for (const form of forms.slice(0, 2)) {
      for (const kw of keywordCandidates.slice(0, 5)) {
        if (searchOptions.length >= MAX_OPTIONS) break;
        let request;
        try {
          request = buildSearchRequest({ searchUrl: form.rule, bookSourceUrl: baseUrl }, kw, 1);
        } catch (error) {
          attempts.push({ keyword: kw, error: error.message });
          continue;
        }
        let searchRes;
        try {
          searchRes = await f.submitForm(request.url, { method: request.method, body: request.body, charset: request.charset });
        } catch (error) {
          attempts.push({ keyword: kw, method: request.method, error: error.message });
          if (['ROBOTS_DISALLOWED', 'ROBOTS_UNAVAILABLE', 'REQUEST_BUDGET', 'PRIVATE_ADDRESS', 'INVALID_URL'].includes(error.code)) throw error;
          continue;
        }
        let search$;
        try {
          search$ = loadHtml(searchRes.html);
        } catch (error) {
          attempts.push({ keyword: kw, method: request.method, error: '搜索页 HTML 无法解析' });
          continue;
        }
        const candidates = buildSearchCandidates(search$, searchRes.url);
        let bestOnPage = { validBooks: 0, candidateGroups: candidates.length };
        let option = null;
        for (const cand of candidates) {
          const ex = extractSearchResults(search$, cand.ruleSearch, searchRes.url);
          const usable = ex.results.filter((r) => sameSite(r.bookUrl, baseUrl));
          if (usable.length > bestOnPage.validBooks) bestOnPage = { validBooks: usable.length, candidateGroups: candidates.length };
          if (usable.length >= PILOT_LIMITS.requiredBooks && !option) {
            option = {
              formRule: form.rule, keyword: kw, ruleSearch: cand.ruleSearch, searchResults: usable,
              searchPageUrl: searchRes.url, method: request.method, candidateCount: candidates.length, discoveredOrder: searchOptions.length,
            };
            break;
          }
        }
        attempts.push({ keyword: kw, method: request.method, ...bestOnPage });
        if (option) searchOptions.push(option);
      }
      if (searchOptions.length >= MAX_OPTIONS) break;
    }
    report.analysis.searchAttempts = publicAttempts(attempts);
    const optionPreference = (option) => {
      const top = option.searchResults.slice(0, PILOT_LIMITS.requiredBooks);
      let totalDepth = 0;
      let articleLike = 0;
      for (const result of top) {
        try { totalDepth += new URL(result.bookUrl).pathname.split('/').filter(Boolean).length; } catch { totalDepth += 6; }
        if (/(?:poem|chapter|part|section|passage)\s*\d+|第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节卷篇]/i.test(result.name)) articleLike += 1;
      }
      return totalDepth / Math.max(1, top.length) + articleLike * 2.5;
    };
    searchOptions.sort((a, b) => optionPreference(a) - optionPreference(b) || a.discoveredOrder - b.discoveredOrder);
    report.analysis.searchOptions = searchOptions.map((o) => ({
      keyword: o.keyword, validBooks: o.searchResults.length, preference: Number(optionPreference(o).toFixed(2)),
      top: o.searchResults.slice(0, 3).map((r) => truncate(r.name, 48)),
    }));
    if (!searchOptions.length) {
      throw new PilotError('SEARCH_RULE_NOT_FOUND', '找到了搜索入口，但没能从搜索结果里识别出至少两本可用的书。可能是结果由脚本加载、被验证码或登录拦截，或页面结构超出当前版本的纯 HTML 识别范围。');
    }
    update('search', 'running', `已找到 ${searchOptions.length} 组可验证的搜索词，正在选择更可能指向整本书的一组…`);

    // ---------- 详情与目录入口 ----------
    let chosen = null;
    let detailChoice = null;
    let chosenToc = null;
    let chosenContent = null;
    const failedOptions = [];
    const FATAL_CODES = new Set(['ROBOTS_DISALLOWED', 'ROBOTS_UNAVAILABLE', 'REQUEST_BUDGET', 'PRIVATE_ADDRESS', 'INVALID_URL', 'INVALID_INPUT']);
    for (const trial of searchOptions) {
      report.keyword = trial.keyword;
      report.analysis.searchMethod = trial.method;
      report.analysis.searchCandidateGroups = trial.candidateCount;
      report.analysis.searchResults = trial.searchResults.slice(0, 6).map((r) => ({ name: truncate(r.name, 60), author: truncate(r.author || '', 40), bookUrl: r.bookUrl, coverUrl: r.coverUrl || '' }));
      update('search', 'pass', `关键词「${trial.keyword}」搜到 ${trial.searchResults.length} 本可用书，已生成搜索规则`, { keyword: trial.keyword, validBooks: trial.searchResults.length, method: trial.method });
      update('toc', 'pending', '等待上一步完成');
      update('content', 'pending', '等待上一步完成');
      detailChoice = null;
      chosenToc = null;
      chosenContent = null;
      begin('detail', `正在用关键词「${trial.keyword}」读取详情页，核对书名并寻找目录入口…`);
      try {
      const detailAttempts = [];
      for (const sr of trial.searchResults.slice(0, 3)) {
      if (!sameSite(sr.bookUrl, baseUrl)) continue;
      try {
        const detailPage = await f.getPage(sr.bookUrl);
        const detail$ = loadHtml(detailPage.html);
        const info = analyzeBookInfo(detail$, detailPage.url, { siteName });
        let title = sr.name;
        const extractedName = info.ruleBookInfo.name ? extractField(detail$, null, info.ruleBookInfo.name) : '';
        if (extractedName) title = extractedName;
        if (!titleMatches(title, sr.name)) {
          detailAttempts.push({ bookUrl: sr.bookUrl, error: `详情页书名不一致：「${title}」/「${sr.name}」` });
          continue;
        }
        detailChoice = { page: detailPage, dom: detail$, info, searchBook: sr, title };
        detailAttempts.push({ bookUrl: sr.bookUrl, ok: true, title });
        break;
      } catch (error) {
        detailAttempts.push({ bookUrl: sr.bookUrl, error: error.message });
        if (['ROBOTS_DISALLOWED', 'ROBOTS_UNAVAILABLE', 'REQUEST_BUDGET', 'PRIVATE_ADDRESS', 'INVALID_URL'].includes(error.code)) throw error;
      }
    }
    report.analysis.detailAttempts = detailAttempts.map((x) => ({ ok: x.ok === true, title: x.title || '', error: x.error || '' }));
    if (!detailChoice) {
      throw new PilotError('DETAIL_RULE_NOT_FOUND', '搜索能返回书，但没能读取第一本书的有效详情页（页面打不开，或详情书名与搜索结果不一致）。');
    }
    report.analysis.bookInfoFields = Object.fromEntries(Object.entries(detailChoice.info.values).filter(([key]) => key !== 'intro').map(([k, v]) => [k, k === 'coverUrl' || k === 'tocUrl' ? Boolean(v) : truncate(v, 50)]));
    update('detail', 'pass', `详情页书名匹配：「${truncate(detailChoice.title, 40)}」${detailChoice.info.tocLinkText ? `，找到目录入口「${truncate(detailChoice.info.tocLinkText, 20)}」` : '，未发现独立目录链接，将在详情页寻找目录'}`, { title: truncate(detailChoice.title, 50) });

    // ---------- 目录 ----------
    begin('toc', '正在打开目录页并识别章节列表…');
    const tocUrl = detailChoice.info.values.tocUrl || detailChoice.page.url;
    let tocPage = detailChoice.page;
    let toc$ = detailChoice.dom;
    if (resolveUrl(tocUrl, detailChoice.page.url) && tocUrl.replace(/\/$/, '') !== detailChoice.page.url.replace(/\/$/, '')) {
      try {
        tocPage = await f.getPage(tocUrl);
        toc$ = loadHtml(tocPage.html);
      } catch (error) {
        throw pilotErrorFrom(error, 'toc');
      }
    }
    const tocCandidates = buildTocCandidates(toc$, tocPage.url, { bookUrl: detailChoice.page.url });
    report.analysis.tocUrl = tocPage.url;
    report.analysis.tocCandidateGroups = tocCandidates.length;
    if (!tocCandidates.length) {
      const onDetailPage = tocPage.url.replace(/\/$/, '') === detailChoice.page.url.replace(/\/$/, '');
      throw new PilotError('TOC_RULE_NOT_FOUND', onDetailPage
        ? '没有在详情页的公开 HTML 中找到成组的章节链接。如果站点需要点开“章节选择/开始阅读”后再由脚本加载目录，当前版本只读静态 HTML 的方式无法解析；这不是账号登录问题。'
        : '打开了从详情页找到的目录入口页面，但没有识别到成组的章节链接。可能需要脚本渲染、登录，或页面结构超出当前版本识别范围。');
    }

    // ---------- 组合目录候选与正文候选，两章交叉验证 ----------
    const contentDiagnostics = [];
    const tocPaginationTraces = [];
    let tryTocCount = 0;
    let tocPassed = false;
    for (const cand of tocCandidates.slice(0, 4)) {
      tryTocCount += 1;
      let initial;
      try {
        initial = extractChapters(toc$, cand.ruleToc, tocPage.url);
      } catch (error) {
        contentDiagnostics.push({ tocCandidate: tryTocCount, error: error.message });
        continue;
      }
      if (initial.chapters.length < PILOT_LIMITS.requiredChaptersPerBook) {
        contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: initial.chapters.length, error: `目录第一页只解析到 ${initial.chapters.length} 个有效章节` });
        continue;
      }
      const reverse = detectDescendingChapterNumbers(initial.chapters.map((c) => c.title));
      let chapters = reverse ? [...initial.chapters].reverse() : initial.chapters;
      let ruleToc = { ...cand.ruleToc };
      if (reverse) ruleToc.chapterList = '-' + cand.ruleToc.chapterList.replace(/^[+-]/, '');
      if (reverse && findTocNextPageAnchor(toc$, tocPage.url, cand.parentNode)) {
        contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, error: '倒序目录同时带分页，当前版本暂不自动生成' });
        continue;
      }
      let tocPagination = { pages: 1, pageSizes: [chapters.length], pagination: null };
      try {
        tocPagination = await followTocPagination({
          fetcher: f, tocDom: toc$, tocUrl: tocPage.url, cand, ruleToc, firstChapters: chapters, bookUrl: detailChoice.page.url,
          onPage: ({ pages, totalChapters }) => update('toc', 'running', `正在翻目录：已读取 ${pages} 页，累计 ${totalChapters} 个章节，继续检查下一页…`),
        });
      } catch (error) {
        const pe = pilotErrorFrom(error, currentStage);
        if (FATAL_CODES.has(pe.code)) throw pe;
        contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, error: pe.message });
        continue;
      }
      if (tocPagination.error) {
        contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, error: tocPagination.error });
        if (tocPagination.trace?.length) {
          tocPaginationTraces.push({ tocCandidate: tryTocCount, trace: tocPagination.trace });
          report.analysis.tocPaginationTraces = tocPaginationTraces;
        }
        continue;
      }
      if (tocPagination.trace?.length) {
        tocPaginationTraces.push({ tocCandidate: tryTocCount, trace: tocPagination.trace });
        report.analysis.tocPaginationTraces = tocPaginationTraces;
      }
      chapters = tocPagination.chapters;
      ruleToc = tocPagination.ruleToc;
      if (!tocPassed) {
        tocPassed = true;
        report.analysis.toc = {
          chapterCount: chapters.length, reversed: reverse, candidateGroups: tocCandidates.length,
          tocPages: tocPagination.pages, tocPageSizes: tocPagination.pageSizes,
          firstChapters: chapters.slice(0, 3).map((c) => truncate(c.title, 48)),
        };
        update('toc', 'pass', `解析到 ${chapters.length} 个章节${tocPagination.pages > 1 ? `（目录分 ${tocPagination.pages} 页合并）` : ''}${reverse ? '（识别为倒序目录，已配置倒序）' : ''}`, { chapterCount: chapters.length, reversed: reverse, tocPages: tocPagination.pages });
        begin('content', '正在打开两个不同章节，交叉验证正文规则…');
      }
      const sampleIndexes = [...new Set([0, Math.max(1, Math.floor(chapters.length / 2))])].filter((i) => i < chapters.length);
      if (sampleIndexes.length < 2) continue;
      const samplePages = [];
      let fetchFailed = '';
      for (const index of sampleIndexes) {
        const ch = chapters[index];
        if (!sameSite(ch.url, source?.bookSourceUrl || baseUrl)) {
          fetchFailed = '章节链接指向站外，当前版本不跨站验证';
          break;
        }
        try {
          const page = await f.getPage(ch.url);
          samplePages.push({ chapter: ch, page, dom: loadHtml(page.html) });
        } catch (error) {
          fetchFailed = `打开章节「${truncate(ch.title, 24)}」失败：${error.message}`;
          break;
        }
      }
      if (fetchFailed || samplePages.length < 2) {
        contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, error: fetchFailed || '有效章节样本不足' });
        continue;
      }
      const candidates = findContentCandidates(samplePages[0].dom, samplePages[0].page.url);
      let bestAttempt = null;
      for (const contentCand of candidates.slice(0, 6)) {
        const rule = fieldRule(contentCand.selector, 'html');
        const measurements = samplePages.map((sample) => {
          let raw = '';
          try {
            raw = extractField(sample.dom, null, rule);
          } catch {
            raw = '';
          }
          const text = normalizeSpace(stripTags(raw));
          return { chapter: sample.chapter.title, chars: countReadableChars(text), punct: punctuationCount(text), preview: truncate(text, 110) };
        });
        const noiseRatio = contentCand.metrics?.noiseRatio ?? 0;
        const ok = noiseRatio <= 0.12 && measurements.every((m) => m.chars >= PILOT_LIMITS.minContentChars && m.punct >= 1);
        if (!bestAttempt || measurements.reduce((s, m) => s + m.chars, 0) > bestAttempt.measurements.reduce((s, m) => s + m.chars, 0)) {
          bestAttempt = { selector: contentCand.selector, measurements, score: contentCand.score, noiseRatio };
        }
        if (ok) {
          let paginationResult;
          try {
            paginationResult = await attachContentPagination({ fetcher: f, samplePages, contentCand, contentRule: rule });
          } catch (error) {
            const pe = pilotErrorFrom(error, currentStage);
            if (FATAL_CODES.has(pe.code)) throw pe;
            contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, error: pe.message });
            continue;
          }
          if (paginationResult.error) {
            contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, error: `正文分页验证失败：${paginationResult.error}` });
            continue;
          }
          const finalMeasurements = paginationResult.measurements || measurements.map((m) => ({ ...m, pages: 1, perPageChars: [m.chars] }));
          const ruleContent = paginationResult.ruleContent || { content: rule };
          chosenToc = {
            ruleToc, chapters, reversed: reverse, candidateGroups: tocCandidates.length,
            tocPages: tocPagination.pages, tocPagination: tocPagination.pagination,
            sampleIndexes, sampleTitles: samplePages.map((x) => truncate(x.chapter.title, 60)),
          };
          chosenContent = {
            ruleContent, selector: contentCand.selector, score: contentCand.score, measurements: finalMeasurements,
            pagination: paginationResult.pagination,
          };
          break;
        }
      }
      contentDiagnostics.push({ tocCandidate: tryTocCount, chapters: chapters.length, contentCandidates: candidates.length, best: bestAttempt });
      if (chosenToc && chosenContent) break;
    }
    report.analysis.contentDiagnostics = contentDiagnostics.map((x) => ({
      tocCandidate: x.tocCandidate || 0, chapters: x.chapters || 0, contentCandidates: x.contentCandidates || 0, error: x.error || '',
      best: x.best ? { selector: x.best.selector, measurements: x.best.measurements.map((m) => ({ chars: m.chars, punct: m.punct })) } : null,
    }));
    if (!chosenToc || !chosenContent) {
      const lastDiag = [...contentDiagnostics].reverse().find((x) => x.error) || contentDiagnostics[contentDiagnostics.length - 1];
      const lastError = lastDiag?.error || '';
      if (!tocPassed) {
        throw new PilotError('TOC_RULE_NOT_FOUND', `找到了疑似章节链接，但目录没有通过检查：${lastError || '没有找到可用的成组章节列表'}。此时还没有开始验收正文。`);
      }
      throw new PilotError('CONTENT_RULE_NOT_FOUND', `没有找到能在两个不同章节都抽到足够正文的规则${lastError ? `；最后一次失败原因：${lastError}` : ''}。可能是内容由脚本渲染、需要登录/付费、正文在 iframe/图片里，或页面结构超出当前版本识别范围。`);
    }
    report.analysis.toc = {
      chapterCount: chosenToc.chapters.length, reversed: chosenToc.reversed, candidateGroups: chosenToc.candidateGroups,
      tocPages: chosenToc.tocPages || 1, tocPageSizes: chosenToc.tocPagination?.pageSizes || [chosenToc.chapters.length],
      hasNextTocUrl: Boolean(chosenToc.ruleToc.nextTocUrl),
      firstChapters: chosenToc.chapters.slice(0, 3).map((c) => truncate(c.title, 48)),
    };
    report.analysis.content = {
      selector: chosenContent.selector, score: Number(chosenContent.score.toFixed(2)),
      hasNextContentUrl: Boolean(chosenContent.ruleContent.nextContentUrl),
      samples: chosenContent.measurements.map((m) => ({ chapter: truncate(m.chapter, 48), chars: m.chars, punct: m.punct, pages: m.pages, perPageChars: m.perPageChars, preview: m.preview })),
    };
    update('toc', 'pass', `解析到 ${chosenToc.chapters.length} 个章节${chosenToc.tocPages > 1 ? `（目录分 ${chosenToc.tocPages} 页合并）` : ''}${chosenToc.reversed ? '（识别为倒序目录，已配置倒序）' : ''}`, { chapterCount: chosenToc.chapters.length, reversed: chosenToc.reversed, tocPages: chosenToc.tocPages });
    update('content', 'pass', `两个不同章节均抽到足够正文（${chosenContent.measurements.map((m) => m.chars).join(' / ')} 字符）${chosenContent.measurements.some((m) => m.pages > 1) ? '，已按正文分页合并' : ''}`, { samples: chosenContent.measurements.map((m) => ({ chapter: truncate(m.chapter, 30), chars: m.chars, pages: m.pages })) });
    chosen = trial;
    break;
      } catch (error) {
        const pe = pilotErrorFrom(error, currentStage);
        if (FATAL_CODES.has(pe.code)) throw pe;
        failedOptions.push({ keyword: trial.keyword, code: pe.code, stage: currentStage, message: pe.message });
        report.analysis.failedOptions = failedOptions.map((x) => ({ keyword: x.keyword, code: x.code, stage: x.stage, message: x.message }));
        continue;
      }
    }
    if (!chosen) {
      const last = failedOptions[failedOptions.length - 1];
      throw new PilotError(last?.code || 'GENERATION_FAILED', last?.message || '自动尝试的测试关键词都未能生成完整规则');
    }

    // ---------- 组装传统 JSON 书源（字段对照 3.25 源码） ----------
    const comment = [
      `书源小助手 ${PILOT_VERSION} 自动生成；目标：原版阅读 3.25 传统 JSON 书源。`,
      `生成时间：${report.generatedAt}；测试关键词：${chosen.keyword}。`,
      '仅使用公开可访问页面、@css 选择器与去除下一页 URL #片段的正则替换；不包含登录、脚本、验证码或付费绕过。',
      '本地验证通过不等于真机通过；请导入原版阅读 3.25 后自行复核，并遵守目标网站条款与著作权规定。',
    ].join('\n');
    source = {
      bookSourceUrl: baseUrl,
      bookSourceName: siteName,
      bookSourceGroup: '正式版生成',
      bookSourceType: 0,
      bookSourceComment: comment,
      enabled: true,
      enabledExplore: false,
      enabledCookieJar: false,
      customOrder: 0,
      header: JSON.stringify({ 'User-Agent': f.userAgent }),
      searchUrl: chosen.formRule,
      ruleSearch: chosen.ruleSearch,
      ruleBookInfo: detailChoice.info.ruleBookInfo,
      ruleToc: chosenToc.ruleToc,
      ruleContent: chosenContent.ruleContent,
    };
    if (!source.ruleToc.nextTocUrl) {
      // 抽到的验证书是单页目录时，它本身推导不出 nextTocUrl。分页规则是站点模板级的：
      // 再看同站其它搜索结果，找到真正分页并且能翻完的目录，补上站点级 nextTocUrl。
      try {
        const probed = await probeSiteTocPagination({
          fetcher: f, source, searchResults: chosen.searchResults,
          skipBookUrls: [detailChoice.page.url, report.analysis.tocUrl],
        });
        if (probed.found) {
          source.ruleToc = { ...source.ruleToc, nextTocUrl: probed.nextTocUrl };
          chosenToc.ruleToc = source.ruleToc;
          report.analysis.tocPaginationProbe = {
            found: true, ...probed.probe,
            triedBooks: probed.tried.map((x) => ({ title: x.title, bookUrl: x.bookUrl, outcome: x.outcome || '' })),
          };
          if (report.analysis.toc) report.analysis.toc.hasNextTocUrl = true;
        } else {
          report.analysis.tocPaginationProbe = {
            found: false,
            triedBooks: probed.tried.map((x) => ({ title: x.title, bookUrl: x.bookUrl, outcome: x.outcome || '' })),
          };
        }
      } catch (error) {
        // 分页探测只是补足站点级信息；探测失败不否定已经通过的验证书，但要留下诊断。
        report.analysis.tocPaginationProbe = { found: false, error: truncate(error?.message || String(error), 160) };
      }
    }

    // ---------- 独立验证器重新联网验收 ----------
    begin('validate', '规则已生成，正在用独立请求重新执行搜索→详情→目录→正文验收…');
    validator = createValidatorFetcher(options);
    const validation = await validateBookSource(source, {
      fetcher: validator, keyword: chosen.keyword,
      onProgress: (message) => update('validate', 'running', message),
    });
    report.localValidation = validation;
    const unsafeTemplate = !validation.schema?.ok
      && validation.schema?.errors?.some((message) => /脚本|模板/.test(message));
    if (unsafeTemplate) {
      // 安全兜底：如果 schema 发现任何脚本/模板注入片段，连“失败草稿”都不返回，
      // 避免用户从诊断区域手工复制后导入阅读器。
      source = null;
      report.error = {
        code: 'UNSAFE_RULE_TEMPLATE',
        message: '检测到规则或搜索地址含脚本/模板注入片段，已丢弃生成的规则，不会作为通过或草稿提供。',
        stage: 'validate',
      };
    }
    if (validation.status !== 'passed' && source) {
      source.bookSourceGroup = '正式版草稿·未通过';
      source.bookSourceComment = `【未通过本地全链路验收，仅作草稿，不建议导入】本次验收：${validation.summary}\n` + source.bookSourceComment;
    }
    report.requestsByPhase = { analysis: f.requestCount, validation: validation.requests };
    report.status = validation.status;
    if (validation.status === 'passed') {
      update('validate', 'pass', validation.summary);
      report.summary = `本地全链路通过：${siteName}，两本书各抽检两个不同章节。可复制书源；仍请在阅读 3.25 中完成真机导入复核。`;
    } else if (validation.status === 'partial') {
      update('validate', 'partial', validation.summary);
      report.summary = `只部分通过本地验收：${validation.summary} 不建议作为正式可用书源，请查看各阶段原因。`;
    } else {
      update('validate', 'fail', validation.summary || '本地验收未通过');
      report.summary = unsafeTemplate
        ? `检测到规则/搜索地址含脚本或模板注入片段，已丢弃生成的规则：${report.error.message}`
        : `已生成规则草稿，但本地全链路验收未通过：${validation.summary || '查看阶段原因'}`;
    }
    return { source, report };
  } catch (error) {
    const pe = pilotErrorFrom(error, currentStage);
    if (!stageMap.has(currentStage) || stageMap.get(currentStage).status === 'running') {
      failPhase(currentStage, pe.message);
    }
    report.status = 'failed';
    report.summary = `未能生成可验证的书源：${pe.message}`;
    report.error = { code: pe.code, message: pe.message, stage: currentStage };
    if (source) {
      source.bookSourceGroup = '正式版草稿·未通过';
      source.bookSourceComment = `【未通过本地全链路验收，仅作草稿，不建议导入】本次失败：${pe.message}\n` + source.bookSourceComment;
    }
    if (validator) {
      report.requestsByPhase = { analysis: f.requestCount, validation: validator.requestCount };
    }
    // 生成后验证阶段之外抛错时，若已有草稿则保留，但状态明确为 failed。
    return { source, report };
  } finally {
    report.stages = STAGE_ORDER.map((id) => {
      const s = stageMap.get(id);
      if (!s || ['pending', 'running'].includes(s.status)) return stageRecord(id, 'skipped', '未执行');
      return s;
    });
    report.elapsedMs = Date.now() - started;
    if (!report.requestsByPhase.analysis) report.requestsByPhase.analysis = f.requestCount;
  }
}
