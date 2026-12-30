import { loadHtml, fieldRule, extractField, selectList, listRule } from './rules.mjs';
import {
  allElements, tagChildren, tagName, rawClassTokens, stableClassTokens, semanticTokens, nodeText,
  isInChrome, isHiddenNode, simpleSelectorFor, uniqueSelectorFor, findStableRelativeSelector,
  signatureSelector, groupSignature, queryRelative,
} from './dom.mjs';
import {
  normalizeSpace, hasReadableText, isNavText, looksLikeChromeText, resolveUrl, sameSite,
  looksLikeRejectedLink, cssQuote, isHttpProtocol, normalizeInputUrl, isUrlRelatedToBook,
  isSafeFormFieldName, containsRuleScriptSyntax,
} from './util.mjs';
import { PilotError } from './fetcher.mjs';

const KEY_NAME_RE = /^(?:q|s|wd|word|query|keyword|keywords?|key|searchkey|search_key|search-key|kw|k|w|searchtext|searchword|bookname|book_name|book-key|searchkey)$/i;
const KEY_HINT_RE = /搜索|搜书|书名|关键词|關鍵詞|作品名|查找|search|keyword|book\s*name/i;
const SEARCH_ACTION_RE = /search|soso|sou|so\.|seek|find|query|searchresult|search_result/i;

function safeDecode(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, ' '));
  } catch {
    return String(value);
  }
}

function encodeStatic(value) {
  return encodeURIComponent(String(value)).replace(/%20/g, '+');
}

function normalizedControlValue(value, type) {
  if (type === 'checkbox' || type === 'radio') return value || 'on';
  return String(value ?? '');
}

function formHints($, form) {
  return [
    form.attribs?.action || '', form.attribs?.id || '', form.attribs?.class || '',
    form.attribs?.name || '', form.attribs?.role || '',
    ...$(form).find('button,input[type=submit],input[type=button],input[type=image]').toArray().map((n) => `${$(n).text()} ${n.attribs?.value || ''} ${n.attribs?.ariaLabel || ''}`),
  ].join(' ');
}

function keywordControls($, form) {
  const formHintText = formHints($, form);
  const out = [];
  for (const el of $(form).find('input,textarea').toArray()) {
    if (isHiddenNode(el) || 'disabled' in (el.attribs || {})) continue;
    const type = String(el.attribs?.type || (tagName(el) === 'textarea' ? 'textarea' : 'text')).toLowerCase();
    if (!['text', 'search', 'textarea'].includes(type)) continue;
    if (!el.attribs?.name) continue;
    if (!isSafeFormFieldName(el.attribs.name)) continue;
    const meta = [el.attribs.name, el.attribs.id || '', el.attribs.placeholder || '', el.attribs['aria-label'] || '', el.attribs.title || ''].join(' ');
    let score = 0;
    if (type === 'search') score += 10;
    if (KEY_NAME_RE.test(el.attribs.name)) score += 8;
    if (KEY_HINT_RE.test(meta)) score += 5;
    if (/placeholder|aria-label|title/i.test(meta) && KEY_HINT_RE.test(meta)) score += 2;
    if (KEY_HINT_RE.test(formHintText)) score += 3;
    if (SEARCH_ACTION_RE.test(form.attribs?.action || '')) score += 3;
    if (/search|keyword|soso|souzuo|find/i.test(semanticTokens(el))) score += 2;
    out.push({ el, name: el.attribs.name, type, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

function buildFormTemplate($, form, pageUrl, charset, keywordInfo) {
  if (!isSafeFormFieldName(keywordInfo?.name)) return null;
  let actionRaw = String(form.attribs?.action || '').trim();
  if (!actionRaw || actionRaw.startsWith('#')) actionRaw = pageUrl;
  let actionUrl;
  try {
    actionUrl = new URL(actionRaw, pageUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(actionUrl.protocol)) return null;
  actionUrl.hash = '';
  if (!sameSite(actionUrl.href, pageUrl)) return null;
  // 搜索地址本身就是 Legado 模板；页面内容若带入脚本标记，直接放弃这个表单。
  if (containsRuleScriptSyntax(actionUrl.href)) return null;
  const method = String(form.attribs?.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const isGbkLike = ['gbk', 'gb2312', 'gb18030'].includes(String(charset || '').toLowerCase());
  const searchCharset = isGbkLike ? 'gbk' : (String(charset || '').toLowerCase() === 'big5' ? 'big5' : 'utf-8');
  const pairs = [];
  const keywordEl = keywordInfo.el;
  const addPair = (name, value, alreadyEncoded = false) => {
    // 字段名只允许安全 ASCII 命名；恶意/异常名字（如 <js>...、{{...}}）整项丢弃。
    if (!isSafeFormFieldName(name)) return;
    const outValue = value === '{{key}}' ? '{{key}}' : alreadyEncoded ? value : encodeStatic(value);
    pairs.push(`${name}=${outValue}`);
  };
  addPair(keywordInfo.name, '{{key}}');
  for (const el of $(form).find('input,select,textarea').toArray()) {
    if (el === keywordEl || 'disabled' in (el.attribs || {})) continue;
    if (!el.attribs?.name) continue;
    const type = String(el.attribs.type || (tagName(el) === 'select' ? 'select' : 'text')).toLowerCase();
    if (['submit', 'button', 'reset', 'image', 'file', 'password'].includes(type)) continue;
    const name = el.attribs.name;
    if (type === 'checkbox' || type === 'radio') {
      if (!('checked' in (el.attribs || {}))) continue;
      addPair(name, normalizedControlValue(el.attribs.value, type));
    } else if (type === 'select') {
      const selected = $(el).find('option[selected]').first();
      const option = selected.length ? selected : $(el).find('option').first();
      if (option.length) addPair(name, normalizedControlValue(option.attr('value') ?? option.text(), 'select'));
    } else if (type === 'textarea') {
      addPair(name, nodeText($, el).slice(0, 200));
    } else {
      addPair(name, normalizedControlValue(el.attribs.value, type));
    }
  }
  if (pairs.length === 1 && method === 'POST') return null;
  if (method === 'GET') {
    const existing = [];
    for (const [k, v] of actionUrl.searchParams.entries()) {
      if (!isSafeFormFieldName(k)) continue;
      existing.push(`${k}=${encodeStatic(v)}`);
    }
    const query = [...existing, ...pairs].join('&');
    const base = actionUrl.origin + actionUrl.pathname;
    const options = searchCharset !== 'utf-8' ? `,{"charset":${JSON.stringify(searchCharset)}}` : '';
    return { rule: `${base}?${query}${options}`, method, actionUrl: actionUrl.href, charset: searchCharset, fieldCount: pairs.length };
  }
  const options = { method: 'POST', body: pairs.join('&') };
  if (searchCharset !== 'utf-8') options.charset = searchCharset;
  return { rule: `${actionUrl.href},${JSON.stringify(options)}`, method, actionUrl: actionUrl.href, charset: searchCharset, fieldCount: pairs.length };
}

/** 找出页面上可用的站内搜索表单，最多返回 2 个按可信度排序的候选。 */
export function findSearchFormsOnPage($, pageUrl, charset = 'utf-8') {
  const out = [];
  for (const form of $('form').toArray()) {
    if (isHiddenNode(form) || isInChrome(form)) {
      // 头部/导航里的搜索表单很常见；只要不是隐藏，位于 header 本身仍可考虑。
      if (isHiddenNode(form)) continue;
    }
    if (!$(form).find('input,textarea').length) continue;
    const controls = keywordControls($, form);
    if (!controls.length) continue;
    const best = controls[0];
    if (best.score < 5) continue;
    const hintText = formHints($, form) + ' ' + semanticTokens(form);
    for (const keyword of controls.slice(0, 2)) {
      const built = buildFormTemplate($, form, pageUrl, chrOrFormCharset(form, charset), keyword);
      if (!built) continue;
      const score = keyword.score + (KEY_HINT_RE.test(hintText) ? 3 : 0) + (SEARCH_ACTION_RE.test(built.actionUrl) ? 2 : 0)
        + (built.method === 'GET' ? 1 : 0) + (built.fieldCount <= 4 ? 2 : 0);
      out.push({ ...built, keywordName: keyword.name, form, score });
    }
  }
  // 同名/同 action 模板只保留最高分
  const unique = [];
  const seen = new Set();
  for (const x of out.sort((a, b) => b.score - a.score)) {
    const key = x.rule.replace(/\{\{key\}\}/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(x);
  }
  return unique.slice(0, 3);
}

function chrOrFormCharset(form, pageCharset) {
  const accept = String(form.attribs?.getAttribute?.('accept-charset') || form.attribs?.['accept-charset'] || '').trim().split(/\s+/)[0];
  return accept || pageCharset || 'utf-8';
}

function likelySearchLinks($, pageUrl) {
  const out = [];
  for (const a of $('a[href]').toArray()) {
    if (isInChrome(a) && !/search|sousuo|soso/.test(semanticTokens(a))) continue;
    const href = resolveUrl(a.attribs.href, pageUrl);
    if (!href || !sameSite(href, pageUrl)) continue;
    const meta = [nodeText($, a), a.attribs?.title || '', a.attribs?.['aria-label'] || '', semanticTokens(a), href].join(' ');
    if (!/搜索|搜书|search|sousuo|soso/i.test(meta)) continue;
    if (/搜索历史|热搜|热门搜索|热搜榜|热门搜索榜/.test(meta)) continue;
    let score = 0;
    if (/搜索|搜书/.test(nodeText($, a))) score += 5;
    if (/search|sousuo|soso/i.test(href)) score += 3;
    if (isNavText(nodeText($, a))) score += 3;
    out.push({ href, score });
  }
  const seen = new Set();
  return out.sort((a, b) => b.score - a.score).filter((x) => !seen.has(x.href) && seen.add(x.href)).slice(0, 2);
}

/** 先看首页表单；没有的话，允许跟随一个“搜索”链接到站内搜索页再找表单。 */
export async function discoverSearchForms(fetcher, entryPage) {
  const $ = loadHtml(entryPage.html);
  const homepageForms = findSearchFormsOnPage($, entryPage.url, entryPage.charset);
  if (homepageForms.length) return homepageForms;
  const errors = [];
  for (const link of likelySearchLinks($, entryPage.url)) {
    try {
      const page = await fetcher.getPage(link.href);
      const page$ = loadHtml(page.html);
      const forms = findSearchFormsOnPage(page$, page.url, page.charset);
      if (forms.length) return forms;
    } catch (error) {
      errors.push(error.message);
    }
  }
  throw new PilotError('NO_SEARCH_FORM', '未找到可用的站内搜索表单。当前版本仅支持公开 HTML 的 GET/POST 搜索框，不支持脚本生成的搜索、纯外部搜索或登录后搜索', errors.join('；'));
}

export function deriveSiteName($, pageUrl) {
  const metaSite = normalizeSpace($('meta[property="og:site_name"]').attr('content') || '');
  let title = normalizeSpace($('title').first().text());
  const names = [];
  if (metaSite) names.push(metaSite);
  if (title) {
    const parts = title.split(/\s*[-_|—–·]\s*/).map(normalizeSpace).filter((x) => x.length >= 2);
    names.push(...parts.slice(0, 2), title);
  }
  for (const x of names) {
    if (x && x.length <= 30 && hasReadableText(x, 2) && !looksLikeChromeText(x)) return x;
  }
  try {
    return new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {
    return '未命名书源';
  }
}

function keywordText(text) {
  return normalizeSpace(text).replace(/^[《〈「『]+|[》〉」』]+$/g, '').trim();
}

/** 从首页内容链接中自动挑测试关键词；返回按优先级的候选，不要求用户输入书名。 */
export function discoverKeywordCandidates($, pageUrl, override = '') {
  const scored = [];
  for (const a of $('body a[href]').toArray()) {
    if (isInChrome(a)) continue;
    const href = resolveUrl(a.attribs.href, pageUrl);
    if (!href || !sameSite(href, pageUrl) || looksLikeRejectedLink(href)) continue;
    if (href.replace(/\/$/, '') === pageUrl.replace(/\/$/, '')) continue;
    let pathName = '';
    try { pathName = new URL(href).pathname; } catch { continue; }
    // 作者页、栏目页、标签页和列表/排行页的标题不是“书名”，优先排除这类关键词来源。
    if (/\/(?:authors?|zuozhe|writers?|tags?|categories|category|fenlei|sort|rank(?:ing)?|paihang|topics?|zhuanti)(?:\/|[-_.]|$)/i.test(pathName)) continue;
    const text = keywordText(a.attribs?.title || nodeText($, a) || $(a).find('img').attr('alt') || '');
    if (text.length < 2 || text.length > 28 || !hasReadableText(text, 2) || isNavText(text) || looksLikeChromeText(text)) continue;
    if (/作者|最新章节|更新时间|字数|状态|分类|简介|TXT|下载|全本|连载|完结|书架|收藏|投票|月票|推荐|手机版|wap|作家|专题/i.test(text)) continue;
    if (/^\d+[.、\s]/.test(text)) continue;
    let score = 0;
    if (text.length >= 3 && text.length <= 16) score += 2;
    if (/book|novel|story|result|item|title|name/i.test(semanticTokens(a) + ' ' + semanticTokens(a.parent))) score += 2;
    if (a.parent && /^(?:h[1-4])$/.test(tagName(a.parent))) score += 2;
    if (/book|novel|story|read|info|detail/i.test(pathName)) score += 1;
    // 通用网页里书本聚合页通常比单篇文章/单个章节浅一层；过深的文章链接降权，避免只搜到单篇。
    const depth = pathName.split('/').filter(Boolean).length;
    if (depth <= 3) score += 2;
    else if (depth >= 5) score -= 1;
    if (text.includes('《') || text.includes('〈')) score += 1;
    scored.push({ text, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const out = [];
  const add = (x) => {
    const t = normalizeSpace(x);
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  if (override) add(override);
  let titleCount = 0;
  for (const x of scored) {
    add(x.text);
    titleCount += 1;
    if (titleCount >= 5 || out.length >= 7) break;
  }
  // 首页未必有书目链接；用很常见的站内检索词作为自动兜底，仍然不需要用户输入。
  add('小说');
  add('我的');
  add('the');
  add('of');
  return out.slice(0, 9);
}

function anchorText($, a) {
  return normalizeSpace(nodeText($, a) || a.attribs?.title || '');
}

function chooseAnchor($, item, pageUrl, mode) {
  const anchors = tagName(item) === 'a' && item.attribs?.href ? [item] : $(item).find('a[href]').toArray();
  let best = null;
  for (const a of anchors) {
    if (isHiddenNode(a)) continue;
    if (a !== item && isInChrome(a)) continue;
    const href = resolveUrl(a.attribs?.href, pageUrl);
    if (!href || !sameSite(href, pageUrl)) continue;
    if (href.replace(/\/$/, '') === pageUrl.replace(/\/$/, '')) continue;
    const rawText = anchorText($, a) || normalizeSpace(a.attribs?.title || '');
    if (!hasReadableText(rawText, mode === 'search' ? 2 : 1)) continue;
    if (rawText.length > (mode === 'search' ? 60 : 90)) continue;
    if (isNavText(rawText) || looksLikeChromeText(rawText)) continue;
    const hint = semanticTokens(a) + ' ' + semanticTokens(a.parent);
    let score = 0;
    if (mode === 'search') {
      if (looksLikeRejectedLink(href)) continue;
      // 搜索结果必须是可区分的书籍详情链接；站内首页、栏目索引、作者/标签汇聚页不是一本书。
      let pathName = '';
      try { pathName = new URL(href).pathname; } catch { continue; }
      if (!pathName || pathName === '/') continue;
      if (/\/(?:authors?|zuozhe|writers?|tags?|categories|category|fenlei|sort|rank(?:ing)?|paihang|topics?|zhuanti)(?:\/|[-_.]|$)/i.test(pathName)) continue;
      if (/作者|最新章节|更新时间|字数|状态|分类|简介|TXT|下载|全本|连载|完结|书架|收藏|投票|月票|手机版/i.test(rawText)) continue;
      if (rawText.length <= 26) score += 4;
      else if (rawText.length <= 38) score += 2;
      if (/title|name|bookname|book-name|book-title|novel-name/i.test(hint)) score += 3;
      if (a.parent && /^h[1-4]$/.test(tagName(a.parent))) score += 2;
      if (/book|novel|story|read|info|detail|html?$/i.test(new URL(href).pathname)) score += 1;
      if (/(?:cover|pic|thumb|avatar|img|image)(?:$|[-_\s])/i.test(semanticTokens(a) + ' ' + rawClassTokens(a).join(' '))) score -= 2;
      if ($(a).find('img').length && rawText.length < 3) continue;
      score += Math.min(3, Math.max(0, rawText.length - 2) * 0.15);
    } else {
      if (/^[〈《「『]?最新(?:章节|更新)|最新章节|展开全部|查看全部|更多章节|点击加载|加入书架|立即阅读|开始阅读|目录|章节目录$/i.test(rawText)) continue;
      if (/第\s*[0-9零〇一二两三四五六七八九十百千万]{1,10}\s*[章节回卷篇话集幕]/i.test(rawText)) score += 4;
      if (/^(?:序章?|楔子|引子|尾声|后记|番外|终章|chapter\s*\d+|prologue|epilogue)/i.test(rawText)) score += 3;
      if (/chapter|read|content|showchapter|xiaoshuo|book/i.test(new URL(href).pathname)) score += 1;
      if (rawText.length >= 2 && rawText.length <= 40) score += 1;
    }
    if (score > 0 || (mode === 'toc' && rawText.length >= 1)) {
      if (!best || score > best.score) best = { a, href, text: rawText, score };
    }
  }
  return best;
}

function isDataImageLike(value) {
  return !value || /^data:image\//i.test(value) || /(?:loading|placeholder|blank|spacer|transparent)\.(?:gif|png|svg|webp)/i.test(value) || /^about:blank$/i.test(value);
}

function pickCoverAttr($, img) {
  for (const attr of ['data-original', 'data-src', 'data-lazy-src', 'data-url', 'src']) {
    const v = String(img.attribs?.[attr] || '').trim();
    if (v && !isDataImageLike(v)) return { attr, value: v };
  }
  return null;
}

function findByHint(nodes, re) {
  let best = null;
  for (const node of nodes) {
    const text = nodeText(null, node);
    if (!text) continue;
    const hint = semanticTokens(node);
    if (!re.test(hint)) continue;
    if (/^(?:作者|作\s*者|分类|类型|状态|字数|更新|简介|内容简介)\s*[:：]?\s*$/.test(text)) continue;
    const penalty = /nav|menu|footer|title|cover|img|author-link/.test(hint) && !/author|intro|summary|kind|category|genre/i.test(hint) ? 2 : 0;
    if (!best || text.length < best.text.length) best = { node, text, penalty };
  }
  return best?.node || null;
}

function optionalTextFields($, infos, anchors) {
  const rule = {};
  const fields = [
    ['author', /(?:^|[-_\s])(?:author|writer|zuozhe)(?:$|[-_\s])|作者/i, 1, 40, /^(?:作者|作\s*者)\s*[:：]/],
    ['kind', /(?:^|[-_\s])(?:kind|category|genre|categories|tags?|type)(?:$|[-_\s])|分类|类型/i, 1, 24, null],
    ['intro', /(?:^|[-_\s])(?:intro|summary|description|desc|excerpt)(?:$|[-_\s])|简介/i, 8, 220, null],
    ['lastChapter', /(?:^|[-_\s])(?:latest|lastchapter|last-chapter|newchapter|latestchapter|new-chapter)(?:$|[-_\s])|最新章节|最新更新/i, 2, 60, null],
  ];
  for (const [field, re, min, max, reject] of fields) {
    const map = new Map();
    let ok = true;
    for (const info of infos.slice(0, 4)) {
      const { item, anchor } = info;
      const candidates = $(item).find('span,p,em,i,div,a,strong,small').toArray().filter((n) => n !== anchor && !isInChrome(n));
      let best = null;
      for (const n of candidates) {
        if (isHiddenNode(n)) continue;
        const text = nodeText($, n);
        if (text.length < min || text.length > max) continue;
        let hint = semanticTokens(n);
        if (n === candidates[0] || n.parent === item || n.parent === anchor) hint += ' ' + semanticTokens(n.parent);
        if (!re.test(hint)) continue;
        if (reject && reject.test(text)) continue;
        if (field === 'author' && /作者.*简介|简介.*作者/.test(text)) continue;
        if (!best || text.length < nodeText($, best).length) best = n;
      }
      if (!best) {
        ok = false;
        break;
      }
      map.set(item, best);
    }
    if (!ok) continue;
    const selector = findStableRelativeSelector($, infos.map((i) => i.item), (it) => map.get(it), 4);
    if (selector) rule[field] = fieldRule(selector, 'text');
  }
  return rule;
}

function optionalCoverField($, infos) {
  let attr = '';
  const map = new Map();
  for (const info of infos.slice(0, 4)) {
    const imgs = (tagName(info.item) === 'img' ? [info.item] : $(info.item).find('img').toArray());
    const candidates = imgs.filter((img) => !isHiddenNode(img) && pickCoverAttr($, img));
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const aHint = /cover|pic|thumb|avatar|img|image/i.test(semanticTokens(a)) ? 1 : 0;
      const bHint = /cover|pic|thumb|avatar|img|image/i.test(semanticTokens(b)) ? 1 : 0;
      return bHint - aHint;
    });
    const img = candidates[0];
    const picked = pickCoverAttr($, img);
    if (!attr) attr = picked.attr;
    const value = String(img.attribs?.[attr] || '').trim();
    if (!value || isDataImageLike(value)) return null;
    map.set(info.item, img);
  }
  const selector = findStableRelativeSelector($, infos.map((i) => i.item), (it) => map.get(it), 4);
  return selector ? fieldRule(selector, attr) : null;
}

const TOC_NOISE_HEADING_RE = /最近更新|最新更新|最近更新章节|最新更新章节|最近入库|最新入库|今日更新|全站更新|更新列表|最近上架|最新上架|最近发表|最新章节|最新发布|热门推荐|热门小说|热门作品|相关推荐|猜你喜欢|推荐阅读|本周强推|编辑推荐|排行榜|畅销榜|人气榜|点击榜|月票榜|阅读排行|最近读过/;
const TOC_NOISE_CONTAINER_RE = /(?:^|[-_\s])(?:recent|recently|recent[-_]?updates?|recent[-_]?posts?|latest[-_]?updates?|update[-_]?list|updated[-_]?books?|hot[-_]?list|hotlist|recommend(?:ed)?[-_]?(?:list|books?|block)?|related[-_]?(?:books?|list)|popular[-_]?list|rank[-_]?list|book[-_]?rank)(?:$|[-_\s])/i;

function previousElement(node) {
  let cur = node?.prev;
  while (cur && cur.type !== 'tag') cur = cur.prev;
  return cur || null;
}

/** 取一组链接上方/所属模块的小标题，用来识别“最近更新/推荐/排行榜”等全站侧栏或推荐区。 */
function nearbyModuleHeading($, node) {
  let cur = node;
  for (let depth = 0; depth < 3 && cur && cur.type === 'tag' && !['body', 'html', 'main'].includes(tagName(cur)); depth += 1) {
    if (depth === 0) {
      const ownHeading = $(cur).find('h1,h2,h3,h4,h5,h6,legend,caption,.title,.head,.heading,[class*="title"],[class*="head"]').first();
      if (ownHeading.length) {
        const t = nodeText($, ownHeading.get(0));
        if (t && t.length <= 30) return t;
      }
    }
    const prev = previousElement(cur);
    if (prev) {
      let t = nodeText($, prev);
      if (!t || t.length > 30) {
        const heading = $(prev).find('h1,h2,h3,h4,h5,h6,legend,caption,.title,.head,.heading,[class*="title"],[class*="head"]').first();
        t = heading.length ? nodeText($, heading.get(0)) : '';
      }
      if (t && t.length >= 1 && t.length <= 30) return t;
    }
    cur = cur.parent;
  }
  return '';
}

function isTocNoiseContext($, parent) {
  const heading = nearbyModuleHeading($, parent);
  if (heading && TOC_NOISE_HEADING_RE.test(heading)) return true;
  let cur = parent;
  for (let depth = 0; depth < 4 && cur && cur.type === 'tag'; depth += 1) {
    if (TOC_NOISE_CONTAINER_RE.test(semanticTokens(cur))) return true;
    cur = cur.parent;
  }
  return false;
}

/** 选出重复链接组（搜索结果列表 / 章节目录），按可信度排序。
 *  toc 模式可传 context.bookUrl：候选目录链接必须多数属于当前这本书，排除“最近更新/推荐”里别的书。 */
export function findRepeatedLinkGroups($, pageUrl, mode = 'search', context = {}) {
  const results = [];
  for (const parent of allElements($)) {
    const tag = tagName(parent);
    if (['html', 'head', 'body', 'script', 'style'].includes(tag)) continue;
    if (isInChrome(parent)) continue;
    if (parent.attribs?.role && ['navigation', 'banner', 'contentinfo', 'complementary'].includes(String(parent.attribs.role).toLowerCase())) continue;
    const children = tagChildren(parent);
    if (children.length < 2) continue;
    const groups = new Map();
    for (const child of children) {
      const sig = groupSignature(child);
      if (!groups.has(sig)) groups.set(sig, []);
      groups.get(sig).push(child);
    }
    for (const [sig, items] of groups) {
      if (items.length < 2) continue;
      const info = items.map((item) => ({ item, picked: chooseAnchor($, item, pageUrl, mode) }));
      const valid = info.filter((x) => x.picked);
      const ratio = valid.length / items.length;
      if (valid.length < 2 || ratio < 0.5) continue;
      const parentHint = semanticTokens(parent);
      if (mode === 'toc') {
        if (isTocNoiseContext($, parent)) continue;
        if (context.bookUrl) {
          const related = valid.filter((x) => isUrlRelatedToBook(x.picked.href, context.bookUrl)).length;
          if (related < 2 || related / valid.length < 0.8) continue;
        }
      }
      const avgAnchor = valid.reduce((s, x) => s + x.picked.score, 0) / valid.length;
      let score = 0;
      if (mode === 'search') {
        if (items.length > 40) continue;
        score = Math.min(valid.length, 24) * 1.8 + avgAnchor * 0.7;
        if (/result|search|book|novel|story|item|card|suggest|list/i.test(parentHint)) score += 5;
        if (/result|search|book|novel|story|item|card|suggest/i.test(valid[0].picked.href)) score += 1;
        if (items.length > 16) score -= 2;
        const avgLen = valid.reduce((s, x) => s + x.picked.text.length, 0) / valid.length;
        if (avgLen < 2.5) score -= 5;
        if (/nav|menu|tag|category|sort|rank|friend|footer|header|hot/i.test(parentHint)) score -= 6;
        // 搜索页通常会有“搜索/找到/结果/相关”等提示；有则加分，但不作硬性要求。
        const nearby = normalizeSpace($(parent).parent().text()).slice(0, 600);
        if (/搜索|搜书|搜索结果|找到|相关结果|共\s*\d+\s*[条本]|关于/.test(nearby)) score += 2;
      } else {
        score = Math.min(valid.length, 80) * 0.7 + avgAnchor * 0.8;
        if (/chapter|catalog|mulu|dir|toc|volume|list|book/i.test(parentHint)) score += 7;
        if (/latest|newest|更新|最新章节/i.test(parentHint)) score -= 5;
        if (valid.length >= 5) score += 2;
        const markerRatio = valid.filter((x) => /第\s*[0-9零〇一二两三四五六七八九十百千万]{1,10}\s*[章节回卷篇话集幕]/i.test(x.picked.text) || /^(?:序章?|楔子|引子|尾声|后记|番外|终章|chapter\s*\d+)/i.test(x.picked.text)).length / valid.length;
        if (markerRatio >= 0.5) score += 6;
        if (valid.length < 3 && markerRatio < 0.5) score -= 2;
      }
      if (ratio < 0.9) score -= 3;
      if (score <= 0) continue;
      results.push({ parent, sig, items, valid, ratio, score: score + (mode === 'search' ? valid.length * 0.05 : valid.length >= 6 ? 2 : 0) });
    }
  }
  results.sort((a, b) => b.score - a.score || b.valid.length - a.valid.length);
  // 同一批有效条目的嵌套候选只保留分高者
  const seen = new Set();
  const unique = [];
  for (const g of results) {
    const key = g.valid.map((x) => x.picked.href).slice(0, 8).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(g);
  }
  return unique.slice(0, 12);
}

function itemSelectorFor($, g) {
  const parentSel = uniqueSelectorFor($, g.parent);
  if (!parentSel) return null;
  const sigSel = signatureSelector(g.sig);
  if (!sigSel) return null;
  const listSelector = `${parentSel} > ${sigSel}`;
  try {
    const selected = $(listSelector).toArray();
    if (selected.length !== g.items.length) return null;
    for (let i = 0; i < selected.length; i += 1) if (selected[i] !== g.items[i]) return null;
    return { listSelector, parentSel, sigSel };
  } catch {
    return null;
  }
}

function materializeGroup($, g, mode) {
  const itemSel = itemSelectorFor($, g);
  if (!itemSel) return null;
  const valid = g.valid;
  const anchorMap = new Map(valid.map((x) => [x.item, x.picked.a]));
  const anchorRel = findStableRelativeSelector($, valid.map((x) => x.item), (it) => anchorMap.get(it), 4);
  if (!anchorRel) return null;
  const out = {
    score: g.score, count: valid.length, items: valid.map((x) => x.item), listSelector: itemSel.listSelector,
    anchorRel, anchorMap, picks: valid.map((x) => x.picked), parentNode: g.parent,
  };
  if (mode === 'search') {
    const ruleSearch = {
      bookList: listRule(itemSel.listSelector),
      name: fieldRule(anchorRel, 'text'),
      bookUrl: fieldRule(anchorRel, 'href'),
    };
    // 额外字段必须贴合 class/属性语义，并能在前几个条目稳定命中；不把猜测字段当作必选项。
    const auth = optionalTextFields($, valid, anchorMap);
    Object.assign(ruleSearch, auth);
    // 不输出 coverUrl：封面 URL 完全由目标页面控制，会在阅读 App 侧被请求，
    // 可能被恶意页面指向本机/内网；封面是可缺省展示字段，省略不影响搜索/目录/正文链路。
    out.ruleSearch = ruleSearch;
  }
  return out;
}

export function buildSearchCandidates($, pageUrl) {
  const groups = findRepeatedLinkGroups($, pageUrl, 'search');
  const out = [];
  for (const g of groups) {
    const cand = materializeGroup($, g, 'search');
    if (!cand) continue;
    if (cand.ruleSearch) out.push(cand);
    if (out.length >= 5) break;
  }
  return out;
}

export function buildTocCandidates($, pageUrl, context = {}) {
  const groups = findRepeatedLinkGroups($, pageUrl, 'toc', context);
  const out = [];
  for (const g of groups) {
    const cand = materializeGroup($, g, 'toc');
    if (!cand) continue;
    cand.ruleToc = {
      chapterList: listRule(cand.listSelector),
      chapterName: fieldRule(cand.anchorRel, 'text'),
      chapterUrl: fieldRule(cand.anchorRel, 'href'),
    };
    out.push(cand);
    if (out.length >= 6) break;
  }
  return out;
}

const CN_NUM = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function chineseToNumber(s) {
  if (/^\d+$/.test(s)) return Number(s);
  let section = 0;
  let number = 0;
  let total = 0;
  for (const ch of s) {
    if (ch in CN_NUM) {
      number = CN_NUM[ch];
    } else if (ch === '十') {
      section += (number || 1) * 10;
      number = 0;
    } else if (ch === '百') {
      section += (number || 1) * 100;
      number = 0;
    } else if (ch === '千') {
      section += (number || 1) * 1000;
      number = 0;
    } else if (ch === '万') {
      total += (section + number || 1) * 10000;
      section = 0;
      number = 0;
    } else {
      return null;
    }
  }
  return total + section + number;
}

function chapterNumber(title) {
  const t = normalizeSpace(title).replace(/^[〈《【\[（(]+/, '');
  let m = /第\s*([0-9零〇一二两三四五六七八九十百千万]{1,12})\s*[章节回卷篇话集幕]/u.exec(t);
  if (m) return chineseToNumber(m[1]);
  m = /^(?:chapter|ch\.?)\s*(\d{1,5})\b/i.exec(t);
  if (m) return Number(m[1]);
  m = /^(\d{1,5})\s*[.、:：\s]/u.exec(t);
  if (m) return Number(m[1]);
  return null;
}

export function detectDescendingChapterNumbers(titles) {
  const nums = titles.map(chapterNumber).filter((x) => Number.isFinite(x));
  if (nums.length < Math.min(3, titles.length)) return false;
  if (titles.length >= 6 && nums.length < 3) return false;
  const first = nums[0];
  const last = nums[nums.length - 1];
  const tail = nums.slice(-Math.max(2, Math.ceil(nums.length / 3)));
  const head = nums.slice(0, Math.max(2, Math.ceil(nums.length / 3)));
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  return first > last && avg(head) > avg(tail);
}

export function finalizeTocRule(rule, titles) {
  if (detectDescendingChapterNumbers(titles)) return { ...rule, chapterList: listRule(rule.chapterList.replace(/^-?@css:/, '').replace(/^@css:/, ''), { reverse: true }) };
  return rule;
}

export { queryRelative, extractField, selectList, loadHtml, fieldRule, listRule, allElements, tagChildren, stableClassTokens };
