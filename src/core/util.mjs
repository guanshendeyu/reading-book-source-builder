const NAV_TEXTS = new Set([
  '首页', '返回首页', '网站首页', '主页', '登录', '注册', '用户登录', '会员登录', '免费注册',
  '分类', '全部分类', '排行榜', '排行', '书架', '我的书架', '我的', '搜索', '搜书', '站内搜索',
  '上一页', '下一页', '上页', '下页', '返回', '返回顶部', '顶部', '目录', '章节目录', '最新章节',
  '开始阅读', '立即阅读', '阅读', '查看详情', '查看', '更多', '查看更多', '更多>>', '加入书架',
  '加入收藏', '收藏', '手机版', '客户端', '下载客户端', '下载APP', '帮助', '关于我们', '联系我们',
  '版权声明', '隐私政策', '用户协议', '网站地图', '简体', '繁體', '繁体', 'English', '设为首页',
  '换源', '投推荐票', '上一章', '下一章', '加入书签', '举报', '章节报错', '下载APP阅读',
  // 真实站点的栏目/SEO 导航词：避免把站点导航误认成搜索结果或章节。
  '诗文', '名句', '古籍', '古诗', '古诗词', '作者', '诗人', '词人', '作家', '推荐', '热门', '最新',
  '全部', '诗词', '文学', '小说', '散文', '作文', '范文', '资讯', '文章', '国学', '典籍', '名篇',
]);

const NAV_PATTERNS = [
  /^(?:首页|返回首页|网站首页|主页)$/,
  /^(?:登录|注册|立即登录|免费注册)[\s>»→-]*$/,
  /^(?:上一页|下一页|上一章|下一章|上页|下页|返回顶部|返回目录|章节目录|目录|加入书架|立即阅读|开始阅读)[\s<>«»←→-]*$/,
  /^(?:查看|阅读)更多[\s>»→-]*$/,
  /^(?:广告|推广|赞助|友情链接|免责声明|联系我们|关于我们|网站地图|帮助中心|客户端下载|下载APP|下载 APP)$/i,
];

const LINK_REJECT_PATH = /\/(?:login|logout|register|signin|signup|sign-in|sign-up|search|sousuo|user|member|account|cart|pay|vip|help|about|contact|privacy|terms|download|app)(?:[\/.?#_-]|$)/i;

export function normalizeSpace(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanInline(value) {
  return normalizeSpace(value).replace(/\s*([：:])\s*/g, '$1').trim();
}

export function isNavText(text) {
  const t = normalizeSpace(text);
  if (!t) return true;
  if (t.length > 32) return false;
  if (NAV_TEXTS.has(t)) return true;
  return NAV_PATTERNS.some((re) => re.test(t));
}

export function looksLikeChromeText(text) {
  const t = normalizeSpace(text).toLowerCase();
  if (!t) return true;
  if (isNavText(t)) return true;
  return /^(?:copyright|©|powered by|icp备|公安备案|站点地图|友情链接|免责声明)/i.test(t)
    || t.startsWith('本站')
    || t.startsWith('版权所有');
}

export function hasReadableText(text, min = 2) {
  const t = normalizeSpace(text);
  if (t.length < min) return false;
  return /[\p{Script=Han}A-Za-z0-9]/u.test(t);
}

/** 与抓取目标比较域名，忽略 www. 前缀。只用于自动分析范围判断，不用于安全校验。 */
export function siteKey(hostname) {
  return String(hostname || '').toLowerCase().replace(/^www\./, '');
}

export function sameSite(a, b) {
  try {
    const ha = new URL(a).hostname.toLowerCase();
    const hb = new URL(b).hostname.toLowerCase();
    const ka = siteKey(ha);
    const kb = siteKey(hb);
    return ha === hb || ka === kb || ha.endsWith('.' + kb) || hb.endsWith('.' + ka);
  } catch {
    return false;
  }
}

export function isHttpProtocol(url) {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function normalizeInputUrl(raw) {
  let input = String(raw ?? '').trim();
  if (!input) throw new Error('请输入网站网址');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = 'https://' + input;
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('网址格式不正确，请填写以 http:// 或 https:// 开头的完整网址');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只支持 http:// 或 https:// 开头的公开网页地址');
  if (url.username || url.password) throw new Error('网址不能包含用户名或密码');
  url.hash = '';
  return url.href;
}

export function canonicalSourceUrl(finalUrl) {
  const u = new URL(finalUrl);
  return u.origin;
}

export function resolveUrl(raw, baseUrl) {
  const value = String(raw ?? '').trim();
  if (!value || /^(?:javascript|mailto|tel|data|vbscript):/i.test(value) || value.startsWith('#')) return '';
  try {
    const u = new URL(value, baseUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    u.hash = '';
    return u.href;
  } catch {
    return '';
  }
}

export function looksLikeRejectedLink(href) {
  if (!href) return true;
  try {
    const u = new URL(href);
    return LINK_REJECT_PATH.test(u.pathname + '/');
  } catch {
    return true;
  }
}

export function countReadableChars(text) {
  const t = normalizeSpace(text);
  const m = t.match(/[\p{Script=Han}A-Za-z0-9]/gu);
  return m ? m.length : 0;
}

export function countCjk(text) {
  const m = normalizeSpace(text).match(/\p{Script=Han}/gu);
  return m ? m.length : 0;
}

export function punctuationCount(text) {
  const m = normalizeSpace(text).match(/[，。！？；：、,.!?;:]/g);
  return m ? m.length : 0;
}

export function titleMatches(a, b) {
  const x = normalizeSpace(a).toLowerCase().replace(/[\s《》〈〉「」『』【】\[\]（）()·•:：\-—_]+/g, '');
  const y = normalizeSpace(b).toLowerCase().replace(/[\s《》〈〉「」『』【】\[\]（）()·•:：\-—_]+/g, '');
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

export function truncate(text, max = 120) {
  const t = normalizeSpace(text);
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function stripTags(html) {
  return normalizeSpace(String(html ?? '')
    .replace(/<(?:script|style|noscript|template)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|template)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|dd|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s*\n\s*/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** HTML 转义值用于生成 CSS 属性选择器。 */
export function cssQuote(value) {
  return '"' + String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    // 目标网页的 class/id 来自不可信输入：转义可能被 Legado 当作规则/脚本标记的字符，
    // 保证它们只会作为 CSS 属性字符串的一部分被解析。
    .replace(/[<>@{}]/g, (c) => `\\${c.codePointAt(0).toString(16)} `)
    .replace(/[\r\n]/g, ' ') + '"';
}

/** 表单字段名只允许常见 ASCII 命名字符，避免把页面可控文本拼进 Legado 规则模板。 */
export function isSafeFormFieldName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 120 && /^[A-Za-z0-9_.\-\[\]]+$/.test(name);
}

/**
 * Legado 规则会执行内嵌 JS：<js>...</js>、@js:...、{{...}} 等。
 * 生成器只输出纯 @css 规则；任何页面数据把这些标记带进规则/搜索地址都视为注入并拒绝。
 * 注意：searchUrl 中的 {{key}}/{{page}} 是唯一允许的占位符，调用方应先移除再检查。
 */
export function containsRuleScriptSyntax(value) {
  return /<\s*\/?\s*js\b|@js\s*:|javascript\s*:|\{\{|\}\}|<\s*script\b/i.test(String(value ?? ''));
}

const GENERIC_URL_TOKENS = new Set([
  'book', 'books', 'novel', 'novels', 'story', 'stories', 'read', 'reader', 'chapter', 'chapters',
  'show', 'view', 'info', 'index', 'html', 'htm', 'php', 'asp', 'aspx', 'jsp', 'list', 'catalog',
  'catalogue', 'mulu', 'quanben', 'all', 'article', 'articles', 'content', 'txt', 'file', 'files',
  'detail', 'details', 'page', 'pages', 'bookid', 'book_id', 'id', 'bid', 'sid', 'cid', 'site', 'html5',
]);

function urlPathTokens(pathname, dropFirstSegment = true) {
  const segments = String(pathname || '').toLowerCase().split('/').filter(Boolean);
  if (dropFirstSegment && segments.length > 1) segments.shift();
  const tokens = new Set();
  for (const segment of segments) {
    const clean = segment.replace(/\.(?:html?|php|aspx?|jsp)$/i, '');
    for (const token of clean.split(/[._-]+/)) {
      if (token.length >= 3 && !/^\d+$/.test(token) && !GENERIC_URL_TOKENS.has(token)) tokens.add(token);
    }
  }
  return tokens;
}

/**
 * 判断一个章节目录里的链接是否像“当前这本书”的章节链接，而不是全站“最近更新/热门推荐”里的别的书。
 * 只用于本工具的目录防误判，不是严格站点规则：
 *  1) 同站且路径有公共的书籍前缀（/book/123 与 /book/123/chapter-1）；
 *  2) 去掉首段站点前缀后，共享有辨识度的书名 slug/编号词（/show/songfeng.html 与 /read/songfeng/1.html）；
 *  3) 当前书 URL 中较长的数字书籍 ID 出现在章节 URL 中（/book/123.html 与 /read/123/456.html）。
 * 同站但指向另一本书（不同 slug、不同 ID）的链接返回 false；同一页返回 false。
 */
export function isUrlRelatedToBook(url, bookUrl) {
  try {
    const chapter = new URL(url);
    const book = new URL(bookUrl);
    if (!sameSite(chapter.href, book.href)) return false;
    const cp = chapter.pathname.replace(/\/+$/, '').toLowerCase();
    const bp = book.pathname.replace(/\/+$/, '').toLowerCase();
    if (!cp || !bp || cp === bp) return false;
    if (cp.startsWith(bp + '/') || bp.startsWith(cp + '/')) return true;
    const cTokens = urlPathTokens(cp, true);
    const bTokens = urlPathTokens(bp, true);
    let shared = false;
    for (const token of bTokens) if (cTokens.has(token)) shared = true;
    // 章节路径里不能多出当前书名没有的其它有辨识度单词；否则像 /book/songfeng.html
    // 与 /book/songfeng-bielu.html 这种“同前缀的别的书”会被误认为同一本。
    if (shared && [...cTokens].every((token) => bTokens.has(token))) return true;
    const bookText = `${book.pathname}&${book.search}`;
    const ids = bookText.match(/\d{2,}/g) || [];
    const chapterText = `${chapter.pathname}${chapter.search}`;
    for (const id of ids) {
      if (/^(?:19|20)\d{2}$/.test(id)) continue; // 年份通常不是书籍 ID
      const re = new RegExp(`(?:^|[^0-9])${id}(?:[^0-9]|$)`);
      if (re.test(chapterText)) return true;
    }
    return false;
  } catch {
    return false;
  }
}
