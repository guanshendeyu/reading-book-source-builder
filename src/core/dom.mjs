import { normalizeSpace, cssQuote } from './util.mjs';

export const STATE_CLASSES = new Set([
  'active', 'current', 'selected', 'open', 'show', 'hide', 'hidden', 'hover', 'focus', 'disabled',
  'first', 'last', 'odd', 'even', 'clearfix', 'cf', 'clear', 'ellipsis', 'text-center', 'pull-left', 'pull-right',
]);

const CHROME_TAGS = new Set(['nav', 'header', 'footer', 'aside']);
const CHROME_TOKENS = new Set([
  'nav', 'navbar', 'navigation', 'menu', 'topnav', 'top-nav', 'main-nav', 'subnav', 'footer', 'header',
  'site-header', 'site-footer', 'page-header', 'page-footer', 'topbar', 'top-bar', 'sidebar', 'side-bar',
  'breadcrumb', 'breadcrumbs', 'crumb', 'crumbs', 'copyright', 'friendlink', 'friendlinks', 'friend-link',
  'login', 'signin', 'register', 'searchbar', 'search-bar',
]);

const CONTENT_HINT_RE = /(?:^|[-_\s])(?:content|chapter|chaptercontent|chapter-content|read|reader|article|text|novel|story|entry|main|booktext|book-text)(?:$|[-_\s])|正文|内容/i;
const NEGATIVE_HINT_RE = /(?:^|[-_\s])(?:nav|navbar|menu|footer|header|sidebar|comment|comments|recommend|recommended|related|advert|advertisement|ads|breadcrumb|crumb|copyright|pagination|pager|toolbar|login|register|search|toc|catalog|chapterlist|chapter-list|booklist|book-list)(?:$|[-_\s])|导航|推荐阅读|猜你喜欢|评论|广告|版权声明|友情链接/i;
const SAFE_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SEMANTIC_CLASS_RE = /^(?:book|books|novel|novels|story|stories|article|articles|result|results|search|item|items|card|list|lists|main|content|chapter|chapters|read|reader|title|name|author|writer|intro|summary|desc|description|cover|pic|picture|thumb|thumbnail|image|avatar|kind|category|genre|tag|tags|latest|last|update|time|info|meta|detail|details|text|box|wrap|wrapper|container|inner|body|section|entry|row|cell|col|media|info|line|main|page|pager|pagination|toc|catalog|directory|mulu|dir|volume|vip|status|score|label|num|number|words|count|link|links|more|title-link|bookname|book-name|book-title|book-info|bookinfo|search-list|search-result|search-results|result-list|result-item|book-list|book-item|book-card|book-item|chapter-list|chapter-item|chapter-name|chapter-title|catalog-list|catalog-item|article-content|chapter-content|chaptercontent|content-text|read-content|readcontent|novel-content|book-content|book-text)$/i;
// 只过滤明显像构建工具生成的哈希/随机类名；不能仅因名字较长就误伤 search-result-list 这类语义词。
const RANDOM_TOKEN_RE = /^(?:[a-f0-9]{6,}|css-[\w-]+|sc-[\w-]+|[a-z]{1,4}\d{3,}|[a-z]{2,}\d{4,}[a-z0-9]*)$/i;

export function tagChildren(node) {
  return (node?.children || []).filter((x) => x.type === 'tag');
}

export function tagName(node) {
  return String(node?.name || '').toLowerCase();
}

export function rawClassTokens(node) {
  return String(node?.attribs?.class || '').split(/\s+/).filter(Boolean);
}

export function stableClassTokens(node) {
  return rawClassTokens(node).filter((t) => !STATE_CLASSES.has(t.toLowerCase()) && !RANDOM_TOKEN_RE.test(t));
}

export function semanticTokens(node) {
  return (rawClassTokens(node).join(' ') + ' ' + (node?.attribs?.id || '')).toLowerCase();
}

export function nodeText($, node) {
  return normalizeSpace($(node).text());
}

export function isInChrome(node) {
  let cur = node;
  while (cur && cur.type === 'tag') {
    if (CHROME_TAGS.has(tagName(cur))) return true;
    const role = String(cur.attribs?.role || '').toLowerCase();
    if (['navigation', 'banner', 'contentinfo', 'complementary', 'search'].includes(role)) return true;
    const id = String(cur.attribs?.id || '').toLowerCase();
    if (id && CHROME_TOKENS.has(id)) return true;
    for (const token of rawClassTokens(cur)) {
      if (CHROME_TOKENS.has(token.toLowerCase())) return true;
    }
    cur = cur.parent;
  }
  return false;
}

export function hasHint(node, re) {
  return re.test(semanticTokens(node));
}

export function isHiddenNode(node) {
  const a = node?.attribs || {};
  if ('hidden' in a) return true;
  if (String(a['aria-hidden'] || '').toLowerCase() === 'true') return true;
  if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(String(a.style || ''))) return true;
  return false;
}

export function ancestorWith(node, predicate, stopAt = null) {
  let cur = node?.parent;
  while (cur && cur !== stopAt) {
    if (cur.type === 'tag' && predicate(cur)) return cur;
    cur = cur.parent;
  }
  return null;
}

export function isSafeToken(t) {
  return SAFE_TOKEN_RE.test(t);
}

export function classSelectorToken(token) {
  return isSafeToken(token) ? '.' + token : `[class~=${cssQuote(token)}]`;
}

export function simpleSelectorFor(node) {
  const tag = tagName(node) || '*';
  if (!node || node.type !== 'tag' || !tag) return '*';
  const tokens = stableClassTokens(node);
  const ordered = [...tokens].sort((a, b) => {
    const as = SEMANTIC_CLASS_RE.test(a) ? 0 : 1;
    const bs = SEMANTIC_CLASS_RE.test(b) ? 0 : 1;
    return as - bs || a.length - b.length;
  });
  if (!ordered.length) return tag;
  const chosen = ordered.slice(0, 2);
  return tag + chosen.map(classSelectorToken).join('');
}

export function simpleSelectorCandidates(node) {
  const tag = tagName(node) || '*';
  const tokens = stableClassTokens(node);
  const ordered = [...tokens].sort((a, b) => {
    const as = SEMANTIC_CLASS_RE.test(a) ? 0 : 1;
    const bs = SEMANTIC_CLASS_RE.test(b) ? 0 : 1;
    return as - bs || a.length - b.length;
  });
  const out = [];
  const id = node?.attribs?.id;
  if (id && id.length <= 80 && !RANDOM_TOKEN_RE.test(id)) out.push(isSafeToken(id) ? '#' + id : `[id=${cssQuote(id)}]`);
  if (id) {
    for (const token of ordered.slice(0, 2)) out.push(tag + (isSafeToken(id) ? '#' + id : `[id=${cssQuote(id)}]`) + classSelectorToken(token));
  }
  for (const token of ordered.slice(0, 3)) out.push(tag + classSelectorToken(token));
  if (ordered.length > 1) out.push(tag + ordered.slice(0, 2).map(classSelectorToken).join(''));
  if (id) {
    out.push(tag + (isSafeToken(id) ? '#' + id : `[id=${cssQuote(id)}]`));
  }
  // 裸标签名放最后：只有在没有更稳定的 id/class 写法时才使用简短的通用选择器。
  out.push(tag);
  return [...new Set(out)];
}

export function allElements($) {
  return $('html *').toArray().filter((n) => n.type === 'tag');
}

export function queryRelative($, item, selector) {
  let nodes = [];
  try {
    nodes = $(item).find(selector).toArray();
    if ($(item).is(selector)) nodes.unshift(item);
  } catch {
    return [];
  }
  return nodes;
}

function pathSegment(node, index) {
  return `${tagName(node)}:nth-of-type(${index + 1})`;
}

export function structuralSelectorFor(node, $) {
  if (!node || node.type !== 'tag') return '';
  const parts = [];
  let cur = node;
  while (cur && cur.type === 'tag' && tagName(cur) !== 'html') {
    const siblings = tagChildren(cur.parent).filter((x) => tagName(x) === tagName(cur));
    const idx = siblings.indexOf(cur);
    parts.unshift(pathSegment(cur, idx));
    cur = cur.parent;
  }
  const sel = 'html > ' + parts.join(' > ');
  try {
    return $(sel).get(0) === node ? sel : '';
  } catch {
    return '';
  }
}

/** 生成在当前页面唯一命中 node 的 @css 选择器；优先语义化且短的写法，最后才退化到结构路径。 */
export function uniqueSelectorFor($, node) {
  if (!node || node.type !== 'tag') return '';
  const isUnique = (sel) => {
    try {
      const got = $(sel).toArray();
      return got.length === 1 && got[0] === node;
    } catch {
      return false;
    }
  };
  const base = simpleSelectorCandidates(node);
  for (const sel of base) if (isUnique(sel)) return sel;
  // 父级语义 + 自身
  const chain = [];
  let cur = node.parent;
  let depth = 0;
  while (cur && cur.type === 'tag' && tagName(cur) !== 'html' && depth < 5) {
    chain.push(cur);
    cur = cur.parent;
    depth += 1;
  }
  for (let count = 1; count <= chain.length; count += 1) {
    const ancestors = chain.slice(0, count);
    for (const ancSel of simpleSelectorCandidates(ancestors[ancestors.length - 1]).slice(0, 6)) {
      const path = count === 1 ? ancSel : ancestors.slice().reverse().map(simpleSelectorFor).join(' ');
      for (const leaf of base.slice(0, 5)) {
        const sel = `${path} ${leaf}`;
        if (isUnique(sel)) return sel;
      }
    }
  }
  const structural = structuralSelectorFor(node, $);
  if (structural) return structural;
  return '';
}

export function relativeSelectorCandidates($, item, target) {
  if (!target) return [];
  const out = [];
  const withClass = [];
  const bare = [];
  const targetBase = simpleSelectorCandidates(target);
  for (const t of targetBase) {
    if (/[#.\[]/.test(t)) withClass.push(t);
    else bare.push(t);
  }
  out.push(...withClass);
  if (target === item) {
    out.push(...bare);
    return [...new Set(out)];
  }
  let cur = target.parent;
  const ancestors = [];
  let depth = 0;
  while (cur && cur !== item && cur.type === 'tag' && depth < 5) {
    ancestors.push(cur);
    cur = cur.parent;
    depth += 1;
  }
  const targetCandidates = [...targetBase.filter((x) => /[#.\[]/.test(x)).slice(0, 3), tagName(target)];
  for (const anc of ancestors) {
    const ancCandidates = simpleSelectorCandidates(anc).filter((x) => /[#.\[]/.test(x)).slice(0, 3);
    for (const as of ancCandidates) {
      for (const ts of targetCandidates) out.push(`${as} ${ts}`);
    }
  }
  out.push(...bare);
  // 相邻的直接子级写法
  if (target.parent && target.parent !== item) {
    const ps = simpleSelectorFor(target.parent);
    for (const ts of targetCandidates) out.push(`${ps} > ${ts}`);
  }
  return [...new Set(out)];
}

/**
 * 在多个样本条目上验证同一相对选择器都命中各自预期的 target；返回首个通过的规则。
 * picker(item) 返回该条目里期望的节点。
 */
export function findStableRelativeSelector($, items, picker, limit = 4) {
  const sample = items.slice(0, limit);
  if (!sample.length) return null;
  const first = picker(sample[0]);
  if (!first) return null;
  for (const selector of relativeSelectorCandidates($, sample[0], first)) {
    let ok = true;
    for (const item of sample) {
      const target = picker(item);
      if (!target) {
        ok = false;
        break;
      }
      const nodes = queryRelative($, item, selector);
      if (!nodes.length || nodes[0] !== target) {
        ok = false;
        break;
      }
    }
    if (ok) return selector;
  }
  return null;
}

export function groupSignature(node) {
  const tokens = stableClassTokens(node).filter((x) => !/^col(?:-\w+)?$|^row$/i.test(x)).sort();
  return `${tagName(node)}|${tokens.join('.')}`;
}

export function signatureSelector(sig) {
  const [tag, cls] = sig.split('|');
  if (!cls) return tag;
  return tag + cls.split('.').filter(Boolean).map((t) => classSelectorToken(t)).join('');
}

export function countDescendantLinks($, node) {
  return $(node).find('a[href]').length;
}
