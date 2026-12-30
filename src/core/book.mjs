import { extractField, fieldRule, loadHtml } from './rules.mjs';
import {
  allElements, tagName, semanticTokens, nodeText, isInChrome, isHiddenNode, uniqueSelectorFor,
  hasHint,
} from './dom.mjs';
import {
  normalizeSpace, hasReadableText, isNavText, looksLikeChromeText, looksLikeRejectedLink, resolveUrl,
  sameSite, countReadableChars, punctuationCount, truncate, titleMatches, cssQuote, isUrlRelatedToBook,
} from './util.mjs';
import { PILOT_UA } from './fetcher.mjs';

function metaContent($, property) {
  const escaped = property.replace(/"/g, '\\"');
  const node = $(`meta[property="${escaped}"]`).first().length
    ? $(`meta[property="${escaped}"]`).first()
    : $(`meta[name="${escaped}"]`).first();
  return normalizeSpace(node.attr('content') || '');
}

function isPlausibleTitle(text, siteName = '') {
  return typeof text === 'string' && text.length >= 1 && text.length <= 120 && hasReadableText(text, 1)
    && !looksLikeChromeText(text) && (!siteName || !titleMatches(text, siteName));
}

function bestMetaRule($, items) {
  for (const [selector, property] of items) {
    if ($(selector).length && metaContent($, property)) return { rule: fieldRule(selector, 'content'), value: metaContent($, property) };
  }
  return null;
}

function findDetailName($, siteName) {
  const meta = bestMetaRule($, [
    ['meta[property="og:novel:book_name"]', 'og:novel:book_name'],
    ['meta[property="og:title"]', 'og:title'],
    ['meta[name="title"]', 'title'],
  ]);
  if (meta && isPlausibleTitle(meta.value, siteName)) return meta;
  for (const h of $('h1').toArray()) {
    if (isHiddenNode(h) || isInChrome(h)) continue;
    const text = nodeText($, h);
    if (!isPlausibleTitle(text, siteName) || text.length > 80) continue;
    const selector = uniqueSelectorFor($, h);
    if (selector) return { rule: fieldRule(selector, 'text'), value: text };
  }
  for (const sel of ['.book-name', '.book-title', '.bookname', '[class*="book-name"]', 'h2.title', 'h2.book-title', 'h2']) {
    const h = $(sel).filter((_, el) => !isHiddenNode(el) && !isInChrome(el)).first();
    if (!h.length) continue;
    const text = nodeText($, h.get(0));
    if (!isPlausibleTitle(text, siteName) || text.length > 80) continue;
    const selector = uniqueSelectorFor($, h.get(0));
    if (selector) return { rule: fieldRule(selector, 'text'), value: text };
  }
  const title = normalizeSpace($('title').first().text());
  if (title) {
    const first = title.split(/\s*[-_|—–·]\s*/).map(normalizeSpace).find((x) => x.length >= 1);
    if (first) return { rule: fieldRule('title', 'text'), value: title };
  }
  return null;
}

function hintElements($, re, { exclude = new Set(), min = 1, max = 1000 } = {}) {
  const out = [];
  for (const el of allElements($)) {
    if (exclude.has(el) || isHiddenNode(el) || isInChrome(el)) continue;
    const hint = semanticTokens(el) + ' ' + semanticTokens(el.parent);
    if (!re.test(hint)) continue;
    const text = nodeText($, el);
    if (text.length < min || text.length > max) continue;
    if (/^(?:作者|作\s*者|分类|类型|状态|字数|更新|简介|内容简介|最新章节)\s*[:：]?\s*$/.test(text)) continue;
    out.push({ el, text });
  }
  return out;
}

function findAuthor($) {
  const meta = bestMetaRule($, [['meta[property="og:novel:author"]', 'og:novel:author']]);
  if (meta && meta.value.length >= 1 && meta.value.length <= 60) return meta;
  const candidates = hintElements($, /(?:^|[-_\s])(?:author|writer|zuozhe|author-name|author_name)(?:$|[-_\s])|作者/i, { min: 1, max: 40 });
  candidates.sort((a, b) => {
    const ax = /^作者\s*[:：]/.test(a.text) ? 1 : 0;
    const bx = /^作者\s*[:：]/.test(b.text) ? 1 : 0;
    return ax - bx || a.text.length - b.text.length;
  });
  for (const c of candidates) {
    const selector = uniqueSelectorFor($, c.el);
    if (selector) return { rule: fieldRule(selector, 'text'), value: c.text.replace(/^作\s*者\s*[:：]\s*/, '') };
  }
  return null;
}

function findCover($, detailUrl) {
  const meta = bestMetaRule($, [['meta[property="og:image"]', 'og:image']]);
  if (meta) return { rule: meta.rule, value: resolveUrl(meta.value, detailUrl) };
  const imgs = hintElements($, /(?:^|[-_\s])(?:cover|bookcover|book-cover|book-pic|bookpic|cover-img|cover-image)(?:$|[-_\s])/i, { min: 1, max: 10 })
    .map((c) => c.el);
  for (const img of imgs) {
    if (tagName(img) === 'img') {
      for (const attr of ['data-original', 'data-src', 'src']) {
        const value = String(img.attribs?.[attr] || '').trim();
        if (!value || /^data:image\//i.test(value)) continue;
        const selector = uniqueSelectorFor($, img);
        if (selector) return { rule: fieldRule(selector, attr), value: resolveUrl(value, detailUrl) };
      }
    }
  }
  return null;
}

function findIntro($) {
  const candidates = hintElements($, /(?:^|[-_\s])(?:intro|summary|description|desc|brief|bookintro|book-intro|book-desc|bookdesc)(?:$|[-_\s])|简介|内容介绍/i, { min: 12, max: 2000 });
  candidates.sort((a, b) => {
    const ah = /(?:intro|summary|description|简介|内容介绍)/i.test(semanticTokens(a.el)) ? 0 : 1;
    const bh = /(?:intro|summary|description|简介|内容介绍)/i.test(semanticTokens(b.el)) ? 0 : 1;
    return ah - bh || b.text.length - a.text.length;
  });
  for (const c of candidates) {
    const selector = uniqueSelectorFor($, c.el);
    if (selector) return { rule: fieldRule(selector, 'text'), value: c.text };
  }
  const meta = bestMetaRule($, [['meta[name="description"]', 'description']]);
  if (meta && meta.value.length >= 12) return meta;
  return null;
}

function findKind($) {
  const candidates = hintElements($, /(?:^|[-_\s])(?:kind|category|genre|genres|tags?|book-kind|book-category)(?:$|[-_\s])|分类|类型/i, { min: 1, max: 50 });
  candidates.sort((a, b) => {
    const ax = /^分类\s*[:：]/.test(a.text) ? 1 : 0;
    const bx = /^分类\s*[:：]/.test(b.text) ? 1 : 0;
    return ax - bx || a.text.length - b.text.length;
  });
  for (const c of candidates) {
    if (/作者|简介|状态|字数/.test(c.text)) continue;
    const selector = uniqueSelectorFor($, c.el);
    if (selector) return { rule: fieldRule(selector, 'text'), value: c.text.replace(/^(?:分类|类型)\s*[:：]\s*/, '') };
  }
  return null;
}

function findTocLink($, detailUrl) {
  let best = null;
  for (const a of $('a[href]').toArray()) {
    if (isHiddenNode(a) || isInChrome(a)) continue;
    const href = resolveUrl(a.attribs?.href, detailUrl);
    if (!href || !sameSite(href, detailUrl)) continue;
    if (href.replace(/\/$/, '') === detailUrl.replace(/\/$/, '')) continue;
    if (looksLikeRejectedLink(href)) continue;
    const text = normalizeSpace(nodeText($, a));
    if (!text || text.length > 30 || isNavText(text) && !/目录|章节/.test(text)) continue;
    // 章节条目本身也有“第…章”文本，绝不能把它误作目录入口；只认明确的目录按钮/链接语义。
    if (/第\s*[0-9零〇一二两三四五六七八九十百千万]{1,12}\s*[章节回卷篇话集幕]/.test(text)) continue;
    if (/^(?:上一章|下一章|上一页|下一页|开始阅读|立即阅读|加入书架)$/.test(text)) continue;
    // “最近更新/最新更新/推荐/排行榜”通常是全站书目或推荐区，不是某本书的章节目录入口。
    if (/最近更新|最新更新|更新列表|最近入库|最新入库|热门推荐|相关推荐|猜你喜欢|排行榜|畅销榜|人气榜/.test(text)) continue;
    // 站点全局导航/全站书目不是当前这本书的目录入口；用户截图中的“全部小说”就属于这一类。
    if (/^(?:全部小说|全部作品|全部书籍|小说大全|书库|书城|作品库|返回书库|首页|网站首页|返回首页|全部分类|分类|排行榜|排行|完本小说|全本小说|免费小说|最近更新|最新更新|全站小说|所有小说)$/.test(text)) continue;
    const selfHint = semanticTokens(a);
    const parentHint = semanticTokens(a.parent) + ' ' + semanticTokens(a.parent?.parent);
    let score = 0;
    const strongLabel = /^(?:(?:查看|点击查看|展开)?(?:全部|完整|本章)?(?:目录|章节列表|章节选择)|查看全部章节|查看完整目录|点击查看全部章节|查看目录|返回目录|全部章节|完整目录|完整章节|正文目录|章节目录|章节选择|选择章节|查看章节|查看章节列表|点此查看目录)$/;
    if (strongLabel.test(text) || /^(?:查看)?(?:全部)?(?:章节)?(?:目录|章节列表)(?:[(（]?\d+[)）]?)?$/.test(text)) score += 9;
    else if (/目录|章节列表|章节选择|选择章节|全部章节|完整目录|完整章节|查看章节/.test(text) && text.length <= 16) score += 5;
    if (/(?:^|[-_\s])(?:catalog|mulu|mu_lu|toc|directory|chapterlist|chapter-list|chapter_list|all-chapters|zhangjie)(?:$|[-_\s])/i.test(selfHint)) score += 4;
    else if (/(?:^|[-_\s])(?:catalog|mulu|mu_lu|toc|directory|chapterlist|chapter-list|chapter_list)(?:$|[-_\s])/i.test(parentHint)) score += 1;
    if (/\/catalog|\/mulu|\/chapter[-_]?list|\/chapters?(?:\/|$)|\/toc(?:\/|$)|\/directory/i.test(new URL(href).pathname)) score += 2;
    if (isUrlRelatedToBook(href, detailUrl)) score += 2;
    if (/最新章节|加入书架|立即阅读|开始阅读/.test(text)) score -= 2;
    // 需要足够的“这是目录入口”证据；只靠一个泛化成组/列表类名或全局链接（如“全部小说”）不再入选。
    if (score >= 4 && (!best || score > best.score)) best = { score, href, text, a };
  }
  if (!best) return null;
  const selector = uniqueSelectorFor($, best.a);
  if (!selector) return null;
  return { rule: fieldRule(selector, 'href'), value: best.href, text: best.text };
}

/**
 * 生成详情页规则。详情页只负责书名/作者/封面/简介/目录入口等“可缺省展示字段”；
 * 真正决定链路能否跑通的是 tocUrl，以及目录和正文的识别。
 */
export function analyzeBookInfo($, detailUrl, { siteName = '' } = {}) {
  const name = findDetailName($, siteName);
  const author = findAuthor($);
  const intro = findIntro($);
  const kind = findKind($);
  const tocLink = findTocLink($, detailUrl);
  const rules = {};
  if (name) rules.name = name.rule;
  if (author) rules.author = author.rule;
  if (intro) rules.intro = intro.rule;
  if (kind) rules.kind = kind.rule;
  if (tocLink) rules.tocUrl = tocLink.rule;
  return {
    ruleBookInfo: rules,
    // 封面 URL 是页面可控且由阅读 App 在运行期请求的展示字段：为避免 App 侧被恶意页面
    // 引向本机/内网，生成器不输出 coverUrl 规则（封面是可选展示字段，不影响核心链路）。
    values: { name: name?.value || '', author: author?.value || '', coverUrl: '', intro: intro?.value || '', kind: kind?.value || '', tocUrl: tocLink?.value || '' },
    tocLinkText: tocLink?.text || '',
  };
}

const CONTENT_TAGS = new Set(['div', 'article', 'section', 'main', 'td', 'dd']);

function visibleText(node, skip = new Set()) {
  if (!node) return '';
  if (node.type === 'text') return node.data || '';
  if (node.type !== 'tag' && node.type !== 'root') return '';
  if (node.type === 'tag') {
    const name = tagName(node);
    if (['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'select', 'option', 'button'].includes(name)) return '';
    if (skip.has(node) || isHiddenNode(node)) return '';
  }
  let out = '';
  for (const child of node.children || []) out += ' ' + visibleText(child, skip);
  return out;
}

function linkTextLength($, node) {
  let total = 0;
  for (const a of $(node).find('a').toArray()) {
    if (isHiddenNode(a)) continue;
    total += countReadableChars(nodeText($, a));
  }
  return total;
}

// h1 通常是正文容器里重复的章节标题/页首大标题；把它计入噪声可让更内层的纯段落容器优先。
const CONTENT_NOISE_TAGS = new Set(['header', 'nav', 'aside', 'footer', 'form', 'dialog', 'noscript', 'menu', 'template', 'h1']);
const CONTENT_NOISE_HINT_RE = /(?:^|[-_\s])(?:comment|comments|review|reviews|recommend|recommended|recommendation|related|share|social|advert|advertisement|advertising|ads?|promo|promotion|sponsor|sponsored|toolbar|pagination|pager|breadcrumb|breadcrumbs|copyright|sidebar|navbar|nav|menu|footer|header|login|signin|register|dialog|popup|modal|reward|subscribe|bookmark|rating|reader-tools)(?:$|[-_\s])|评论|推荐|广告|打赏|相关阅读|猜你喜欢|登录|注册/i;

function isContentNoiseElement(node) {
  if (!node || node.type !== 'tag') return false;
  if (CONTENT_NOISE_TAGS.has(tagName(node))) return true;
  const role = String(node.attribs?.role || '').toLowerCase();
  if (['navigation', 'banner', 'contentinfo', 'complementary', 'dialog', 'search', 'form'].includes(role)) return true;
  return CONTENT_NOISE_HINT_RE.test(semanticTokens(node));
}

/**
 * 统计一个候选正文容器里“明显不是正文”的顶层块（页眉、导航、页脚、评论、推荐、广告、弹窗等）
 * 占可见文本的比例。外层 Wrapper 常把评论/导航和正文一起包住，单看总字符数会误选整个 Wrapper。
 */
export function contentNoiseMetrics($, node) {
  if (!node) return { noiseTextLen: 0, noiseBlocks: 0 };
  const noisy = $(node).find('*').toArray().filter((el) => isContentNoiseElement(el) && !isHiddenNode(el));
  const noisySet = new Set(noisy);
  let noiseTextLen = 0;
  let noiseBlocks = 0;
  for (const el of noisy) {
    let parent = el.parent;
    let nested = false;
    while (parent && parent !== node) {
      if (noisySet.has(parent)) { nested = true; break; }
      parent = parent.parent;
    }
    if (nested) continue;
    noiseTextLen += countReadableChars(normalizeSpace(visibleText(el)));
    noiseBlocks += 1;
  }
  return { noiseTextLen, noiseBlocks };
}

/** 按文本密度、标点、段落线索、链接占比和语义提示选择正文容器。 */
export function findContentCandidates($, pageUrl) {
  const out = [];
  for (const node of allElements($)) {
    const tag = tagName(node);
    if (!CONTENT_TAGS.has(tag)) continue;
    if (isHiddenNode(node) || isInChrome(node)) continue;
    const rawText = normalizeSpace(visibleText(node));
    const textLen = countReadableChars(rawText);
    if (textLen < 40) continue;
    const punct = punctuationCount(rawText);
    const linkLen = linkTextLength($, node);
    const linkRatio = linkLen / Math.max(1, textLen);
    // 正文容器必须“像正文”：导航、推荐、列表页的链接占比通常明显偏高。
    // 本工具宁可漏掉链接较多的正文，也不把整站导航/Wrapper 当成正文交给阅读 APP。
    if (linkRatio > 0.12) continue;
    const hint = semanticTokens(node);
    if (/(?:^|[-_\s])(?:comment|comments|recommend|related|footer|sidebar|navbar|menu|breadcrumb|copyright|pagination)(?:$|[-_\s])/.test(hint)) continue;
    const pCount = $(node).find('p').length;
    const brCount = $(node).find('br').length;
    const noise = contentNoiseMetrics($, node);
    const noiseRatio = noise.noiseTextLen / Math.max(1, textLen);
    let score = Math.min(textLen, 7000) * 0.34 + Math.min(punct, 160) * 1.3 + Math.min(pCount, 50) * 6 + Math.min(brCount, 40) * 1.5;
    if (CONTENT_HINT_RE.test(hint)) score *= 1.35;
    else if (NEGATIVE_HINT_RE.test(hint)) score *= 0.25;
    if (linkRatio > 0.12) score *= 0.45;
    else if (linkRatio > 0.04) score *= 0.8;
    if (textLen > 6000) score *= 0.8;
    if (tag === 'td') score *= 0.8;
    if (punct < 2) score *= 0.4;
    // 外层 Wrapper 混入评论/导航时，即使总文字更多、链接占比不高，也必须显著降权，让干净的内层正文容器胜出。
    if (noiseRatio > 0) score *= Math.max(0.1, 1 - Math.min(0.9, noiseRatio * 2));
    if (score <= 0) continue;
    out.push({ node, selector: uniqueSelectorFor($, node), score, metrics: { textLen, punct, paragraphs: pCount, br: brCount, linkRatio: Number(linkRatio.toFixed(3)), noiseChars: noise.noiseTextLen, noiseRatio: Number(noiseRatio.toFixed(3)), noiseBlocks: noise.noiseBlocks } });
  }
  out.sort((a, b) => b.score - a.score || a.metrics.textLen - b.metrics.textLen);
  const seen = new Set();
  return out.filter((x) => {
    if (!x.selector || seen.has(x.selector)) return false;
    seen.add(x.selector);
    return true;
  }).slice(0, 8);
}

const CONTENT_HINT_RE = /(?:^|[-_\s])(?:content|chapter|chaptercontent|chapter-content|read|reader|article|text|novel|story|entry|main|booktext|book-text|chapter-body|content-box|article-content|read-content|novel-content)(?:$|[-_\s])|正文|内容/i;
const NEGATIVE_HINT_RE = /(?:^|[-_\s])(?:nav|navbar|menu|footer|header|sidebar|comment|comments|recommend|recommended|related|advert|advertisement|ads|breadcrumb|crumb|copyright|pagination|pager|toolbar|login|register|search|toc|catalog|chapterlist|chapter-list|booklist|book-list)(?:$|[-_\s])|导航|推荐阅读|猜你喜欢|评论|广告|版权声明|友情链接/i;
