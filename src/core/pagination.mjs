import { normalizeSpace, resolveUrl, sameSite } from './util.mjs';
import { nodeText, isHiddenNode, isInChrome, semanticTokens, uniqueSelectorFor, tagName } from './dom.mjs';
import { fieldRule, parseListRule } from './rules.mjs';

const NEXT_PAGE_RE = /^(?:(?:下一页|下页|下一頁|下頁|next(?:\s*page)?)(?:\s*[»›>→》〉]|[\s>])*|[»›>→》〉]+\s*(?:下一页|下页|下一頁|下頁|next(?:\s*page)?))$/i;
const NEXT_CHAPTER_RE = /下一章|下章|下一节|下一節|下一回|下一卷|下一集|next\s*chapter/i;
const PAGER_HINT_RE = /(?:^|[-_\s])(?:pagination|pager|paginator|paging|page[-_]?list|page[-_]?nav|page[-_]?bar|page[-_]?box|page[-_]?links|page[-_]?numbers|pages|pagelist|pagenav|pagenum|page[-_]?controls?|page[-_]?turn|next[-_]?page|fenye)(?:$|[-_\s])|分页|翻页|页码/i;
// 评论、推荐、最近更新、排行榜里的“下一页”不是目录/正文的分页。
const NOISE_PAGER_CONTEXT_RE = /(?:^|[-_\s])(?:recent|recently|latest|new|newest|update|updated|hot|hotlist|rank|ranking|recommend|recommended|related|comment|comments|popular|guess|review|reviews)(?:$|[-_\s])|最近更新|最新更新|热门|推荐|排行|评论|猜你喜欢|相关阅读|最近读过/i;

function isDisabledAnchor(a) {
  if (String(a?.attribs?.['aria-disabled'] || '').toLowerCase() === 'true') return true;
  return /(?:^|\s)(?:disabled|is-disabled|disable)(?:\s|$)/i.test(String(a?.attribs?.class || ''));
}

function isDescendantOf(node, ancestor) {
  let cur = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function paginationContext($, a) {
  const parts = [];
  let cur = a;
  for (let depth = 0; depth < 5 && cur && cur.type === 'tag'; depth += 1) {
    parts.push(semanticTokens(cur));
    cur = cur.parent;
  }
  return parts.join(' ');
}

function relationToToc(a, tocParents) {
  for (const parent of tocParents) {
    if (isDescendantOf(a, parent)) return { inside: true, after: false };
    let sibling = parent.next;
    for (let count = 0; count < 2 && sibling; count += 1) {
      while (sibling && sibling.type !== 'tag') sibling = sibling.next;
      if (!sibling) break;
      if (isDescendantOf(a, sibling)) return { inside: false, after: true };
      sibling = sibling.next;
    }
  }
  return { inside: false, after: false };
}

/** 由生成的 chapterList CSS 选择器找到当前页的章节目录容器父节点，供分页锚点范围判断使用。 */
export function tocParentNodes($, chapterListRule) {
  try {
    const { selector } = parseListRule(chapterListRule);
    return [...new Set($(selector).toArray().map((node) => node.parent).filter(Boolean))];
  } catch {
    return [];
  }
}

/**
 * 在一组 <a> 中找“下一页”链接。只认明确文字（下一页 / 下页 / Next Page 等），
 * 明确排除“下一章/下一节/下一卷”，并跳过禁用锚点、站外链接、空 javascript 链接和自循环链接。
 * 传入 tocParents 时，目录分页锚点还必须位于目录容器内、紧邻其后的翻页块内，或明确带分页语义的容器内；
 * 评论/推荐/最近更新/排行榜等噪声模块内的“下一页”一律跳过。正文调用不传 tocParents，但同样跳过噪声模块。
 */
export function findNextPageAnchor($, anchors, pageUrl, options = {}) {
  let best = null;
  const current = pageUrl.replace(/\/$/, '');
  const tocParents = (Array.isArray(options.tocParents) ? options.tocParents : options.tocParents ? [options.tocParents] : []).filter(Boolean);
  for (const a of anchors || []) {
    if (!a?.attribs?.href || isHiddenNode(a) || isDisabledAnchor(a)) continue;
    const text = normalizeSpace(nodeText($, a));
    if (!text || text.length > 24 || NEXT_CHAPTER_RE.test(text) || !NEXT_PAGE_RE.test(text)) continue;
    const href = resolveUrl(a.attribs.href, pageUrl);
    if (!href || href.replace(/\/$/, '') === current || !sameSite(href, pageUrl)) continue;
    const hint = paginationContext($, a);
    if (NOISE_PAGER_CONTEXT_RE.test(hint)) continue;
    const pagerHint = PAGER_HINT_RE.test(hint);
    const relation = tocParents.length ? relationToToc(a, tocParents) : { inside: false, after: false };
    if (tocParents.length) {
      // 只接受与目录相关的翻页条；绝不因为页面角落里有一条无关“下一页”就认为目录分页了。
      if (!pagerHint && !relation.inside && !relation.after) continue;
    } else if (options.requirePagerHint && !pagerHint) {
      continue;
    }
    let score = 1;
    if (pagerHint || /next[-_]?page|next[-_]?pager|next/i.test(hint)) score += 3;
    if (relation.inside) score += 4;
    else if (relation.after) score += 2;
    if (String(a.attribs.rel || '').toLowerCase() === 'next') score += 1;
    if (isInChrome(a)) score -= 2;
    if (score > 0 && (!best || score > best.score)) best = { anchor: a, href, text, score };
  }
  return best;
}

function nextPageTextToken($, anchor, textHint) {
  const text = normalizeSpace(textHint || nodeText($, anchor));
  const cn = /下一页|下页|下一頁|下頁/i.exec(text);
  if (cn) return cn[0];
  const en = /next(?:\s*page)?/i.exec(text);
  if (en) return en[0].split(/\s+/)[0]; // 取 Next 一词，避免 :contains 里带空格/箭头；同一站点大小写一致
  return text.replace(/[»›>→》〉\s]+$/g, '').trim().slice(0, 20);
}

/**
 * 为“下一页”锚点生成跨页稳定的选择器。
 * 之前 uniqueSelectorFor 在没有语义 class/id 的锚点上会退化为“绝对 nth-of-type 路径”：
 * 第 1 页的 a:nth-of-type(1) 是下一页，第 2 页同一位置可能是上一页/页码 1，导致 nextTocUrl 指回旧页。
 * 这里用 :contains(下一页) 锁定文字，并加 :not(...) 排除禁用/占位链接；优先用锚点语义类名或父级语义容器限定范围，
 * 避免顶部/底部两个同名“下一页”同时命中（传给 Legado 的 nextTocUrl 必须恰好返回一个 URL，才会逐页跟随）。
 * 返回的候选已在当前页验证：恰好命中 1 个节点且就是传入的锚点。
 * 末尾追加 Legado 正则替换 `##[#].*$`（替换为空）：原版阅读的 AnalyzeUrl 会把 GET 片段并进查询参数值
 * （?chapter_page=2#section 会被编码成 chapter_page=2%23section 导致 404/回第一页），
 * 而本地 resolveUrl 会先丢弃 fragment，因此必须在规则层去掉 # 及其后内容，APP 才能正确翻页。
 */
export function nextPageRuleFromAnchor($, anchor, textHint = '') {
  if (!anchor) return '';
  const token = nextPageTextToken($, anchor, textHint);
  if (!token) return '';
  const tag = tagName(anchor) || 'a';
  const textPart = `:contains(${token}):not(.disabled):not([disabled]):not([aria-disabled="true"]):not([href^="#"]):not([href^="javascript"]):not([href^="JavaScript"])`;
  const candidates = [];
  const add = (selector) => {
    if (!selector || candidates.includes(selector)) return;
    try {
      const got = $(selector).toArray();
      if (got.length === 1 && got[0] === anchor) candidates.push(selector);
    } catch { /* 忽略非法候选 */ }
  };
  const classes = String(anchor.attribs?.class || '').split(/\s+/).filter((c) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(c)).slice(0, 2);
  for (const cls of classes) add(`${tag}.${cls}${textPart}`);
  if (classes.length > 1) add(`${tag}.${classes.join('.')}${textPart}`);
  if (String(anchor.attribs?.rel || '').toLowerCase() === 'next') add(`${tag}[rel="next"]${textPart}`);
  // 父级/祖父级的语义容器（如 div.pagination、div.chapter-pager）限定范围，排除页面其它“下一页”。
  const semanticAncestors = [];
  const structuralAncestors = [];
  let cur = anchor.parent;
  for (let depth = 0; depth < 3 && cur && cur.type === 'tag' && !['body', 'html'].includes(tagName(cur)); depth += 1) {
    const sel = uniqueSelectorFor($, cur);
    if (sel) {
      if (!sel.includes(':nth-of-type')) {
        // 祖先自身的语义选择器可能也依赖 nth-of-type（例如 nav:nth-of-type(1)），仍可作为结构候选。
        if (sel.includes('>')) structuralAncestors.push(sel);
        else semanticAncestors.push(sel);
      } else {
        structuralAncestors.push(sel);
      }
    }
    cur = cur.parent;
  }
  for (const sel of semanticAncestors) add(`${sel} ${tag}${textPart}`);
  // 整页只有一个“下一页”时，:text-only 是最稳的（不依赖翻页条位置）。
  add(`${tag}${textPart}`);
  for (const sel of structuralAncestors) add(`${sel} ${tag}${textPart}`);
  if (!candidates.length) return '';
  return fieldRule(candidates[0], 'href') + '##[#].*$';
}

/**
 * 目录分页锚点：必须与目录容器相邻/在翻页容器内。没有目录容器上下文时（很少使用）只认明确分页语义容器。
 */
export function findTocNextPageAnchor($, pageUrl, tocParents = null) {
  const parents = Array.isArray(tocParents) ? tocParents.filter(Boolean) : tocParents ? [tocParents] : [];
  const anchors = $('a[href]').toArray();
  if (parents.length) return findNextPageAnchor($, anchors, pageUrl, { tocParents: parents });
  return findNextPageAnchor($, anchors, pageUrl, { requirePagerHint: true });
}

/**
 * 在正文容器内部、包裹它的父级（如 article 内的翻页条）或再上一层找“下一页”。
 * 不使用全页搜索，避免把评论分页、推荐列表分页误当成本章正文的下一页。
 */
export function findContentNextPageAnchor($, pageUrl, contentNode) {
  let cur = contentNode;
  for (let depth = 0; depth < 3 && cur && cur.type === 'tag'; depth += 1) {
    const found = findNextPageAnchor($, $(cur).find('a[href]').toArray(), pageUrl);
    if (found) return found;
    cur = cur.parent;
  }
  return null;
}
