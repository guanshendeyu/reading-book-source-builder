import * as cheerio from 'cheerio';
import iconv from 'iconv-lite';
import { normalizeCharset } from './fetcher.mjs';
import { normalizeSpace, resolveUrl } from './util.mjs';

/**
 * 本工具的自研规则执行器只覆盖生成器实际输出的 Legado 3.25 写法：
 * - 列表：@css:<selector>（chapterList 可前缀 - 表示倒序）
 * - 字段：@css:<selector>@text | @html | @href | @src | 任意属性名
 * - 搜索地址：{{key}} / {{page}}、方法 POST、body、charset
 * 不执行 @js、<js>、XPath、JSONPath 或网页脚本；仅支持字段规则末尾的 `##regex##replacement`
 * 替换（生成器只用它去掉下一页 URL 的 `#fragment`，例如 `##[#].*$` 替换为空）。
 * 这是“本地兼容子集”，不能代替在 3.25 APP 内实测。
 */

export const MAX_HTML_DEPTH = 128;
export const MAX_HTML_NODES = 20000;

/**
 * 加载页面 HTML 并限制 DOM 复杂度。
 * 正文发现会按候选容器递归遍历子树；若不限制嵌套深度/元素数，一个很小的深层嵌套页面
 * 就能让单线程 Node 服务长时间同步阻塞（CPU DoS）。这里在解析后立刻用迭代遍历检查，
 * 超限时快速失败，避免进入后续 O(depth^2) 级别的候选分析。
 */
export function loadHtml(html) {
  const $ = cheerio.load(String(html ?? ''), { decodeEntities: true });
  const root = $.root()[0];
  const stack = [[root, 0]];
  let nodes = 0;
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (!node) continue;
    let childDepth = depth;
    if (node.type === 'tag') {
      nodes += 1;
      if (nodes > MAX_HTML_NODES) throw new Error(`页面 HTML 元素超过 ${MAX_HTML_NODES} 个上限，已停止分析`);
      if (depth > MAX_HTML_DEPTH) throw new Error(`页面 HTML 嵌套超过 ${MAX_HTML_DEPTH} 层上限，已停止分析`);
      childDepth = depth + 1;
    }
    for (const child of node.children || []) stack.push([child, childDepth]);
  }
  return $;
}

export function fieldRule(selector, attr) {
  return `@css:${selector}@${attr}`;
}

export function listRule(selector, { reverse = false } = {}) {
  return (reverse ? '-' : '') + `@css:${selector}`;
}

export function parseValueRule(rule) {
  const parts = String(rule ?? '').trim().split('##');
  const text = parts[0].trim();
  if (!/^@css:/i.test(text)) throw new Error('本地验证器不支持该规则写法（仅支持 @css:）');
  const body = text.replace(/^@css:/i, '').trim();
  const at = body.lastIndexOf('@');
  if (at <= 0 || at === body.length - 1) throw new Error('字段规则需要以 @text、@href、@html 或属性名结尾');
  const selector = body.slice(0, at).trim();
  const attr = body.slice(at + 1).trim();
  if (!selector) throw new Error('规则缺少 CSS 选择器');
  return { selector, attr, replaceRegex: parts[1] || '', replacement: parts[2] || '' };
}

export function parseListRule(rule) {
  let text = String(rule ?? '').trim();
  let reverse = false;
  if (text.startsWith('-')) {
    reverse = true;
    text = text.slice(1);
  } else if (text.startsWith('+')) {
    text = text.slice(1);
  }
  if (!/^@css:/i.test(text)) throw new Error('本地验证器不支持该列表规则写法（仅支持 @css:）');
  const selector = text.replace(/^@css:/i, '').trim();
  if (!selector) throw new Error('列表规则缺少 CSS 选择器');
  return { selector, reverse };
}

export function selectList($, rule) {
  const { selector, reverse } = parseListRule(rule);
  const nodes = $(selector).toArray();
  if (reverse) nodes.reverse();
  return { selector, reverse, nodes };
}

export function extractField($, item, rule) {
  const parsed = parseValueRule(rule);
  const { selector, attr } = parsed;
  let nodes;
  if (!item) nodes = $(selector).toArray();
  else {
    nodes = $(item).find(selector).toArray();
    if ($(item).is(selector)) nodes.unshift(item);
  }
  for (const node of nodes) {
    let value = '';
    if (attr === 'text') value = normalizeSpace($(node).text());
    else if (attr === 'html') value = $.html(node) || '';
    else value = String($(node).attr(attr) ?? '').trim();
    value = applyValueReplace(value, parsed);
    if (value) return value;
  }
  return '';
}

export function extractFieldList($, item, rule) {
  const parsed = parseValueRule(rule);
  const { selector, attr } = parsed;
  let nodes;
  if (!item) nodes = $(selector).toArray();
  else {
    nodes = $(item).find(selector).toArray();
    if ($(item).is(selector)) nodes.unshift(item);
  }
  return nodes.map((node) => {
    let value;
    if (attr === 'text') value = normalizeSpace($(node).text());
    else if (attr === 'html') value = $.html(node) || '';
    else value = String($(node).attr(attr) ?? '').trim();
    return applyValueReplace(value, parsed);
  });
}

function applyValueReplace(value, { replaceRegex, replacement }) {
  if (!replaceRegex) return value;
  try {
    return String(value).replace(new RegExp(replaceRegex, 'g'), replacement);
  } catch {
    return String(value);
  }
}

export function parseRuleUrl(urlRule, baseUrl) {
  const raw = String(urlRule ?? '').trim();
  const marker = raw.search(/\s*,\s*(?=\{)/);
  let template = raw;
  let options = {};
  if (marker !== -1) {
    template = raw.slice(0, marker).trim();
    const jsonPart = raw.slice(marker).replace(/^\s*,\s*/, '');
    try {
      options = JSON.parse(jsonPart);
    } catch {
      throw new Error('搜索地址后的选项不是有效 JSON');
    }
  }
  if (/\{\{(?!key\}\}|page\}\})/.test(template)) throw new Error('本地验证器不支持搜索地址中的脚本模板');
  return { template, options, baseUrl };
}

function encodeWithCharset(value, charset) {
  const normalized = normalizeCharset(charset || 'utf-8');
  const c = normalized === 'gb18030' ? 'gb18030' : normalized;
  if (c === 'utf-8') {
    return encodeURIComponent(value)
      .replace(/[!'()*]/g, (x) => '%' + x.charCodeAt(0).toString(16).toUpperCase())
      .replace(/%20/g, '+');
  }
  const bytes = iconv.encode(value, c);
  let out = '';
  for (const b of bytes) {
    if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39) || b === 0x2d || b === 0x5f || b === 0x2e || b === 0x2a) {
      out += String.fromCharCode(b);
    } else if (b === 0x20) {
      out += '+';
    } else {
      out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

function encodeFormPairs(pairsText, charset) {
  const pieces = String(pairsText ?? '').split('&').filter((x) => x.length > 0);
  return pieces.map((piece) => {
    const at = piece.indexOf('=');
    const key = at === -1 ? piece : piece.slice(0, at);
    const value = at === -1 ? '' : piece.slice(at + 1);
    // 生成器会预先对表单里的静态值做 UTF-8 百分号编码，避免值里的 & / = 破坏表单结构；
    // 与 3.25 AnalyzeUrl 对已 URL 编码值的处理一致，这些值不再二次编码，关键字等未编码值按 charset 编码。
    const encodedKey = encodeWithCharset(key, charset);
    const encodedValue = /%[0-9a-fA-F]{2}/.test(value) ? value : encodeWithCharset(value, charset);
    return `${encodedKey}=${encodedValue}`;
  }).join('&');
}

/** 按 3.25 AnalyzeUrl 的字段替换顺序（先代入关键字/页码，再按 charset 编码表单值）构造请求。 */
export function buildSearchRequest(source, keyword, page = 1) {
  const { template: rawTemplate, options } = parseRuleUrl(source.searchUrl, source.bookSourceUrl);
  const keywords = String(keyword ?? '我的');
  const filled = rawTemplate
    .replace(/\{\{key\}\}/g, keywords)
    .replace(/\{\{page\}\}/g, String(page));
  const method = String(options.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const charset = options.charset || '';
  const resolveBase = new URL(source.bookSourceUrl).href;
  if (method === 'POST') {
    let urlPart = filled;
    let bodyTemplate = options.body ?? '';
    // Legado 的 POST 搜索把 body 模板作为表单；表单里的关键字已替换，再编码。
    if (typeof bodyTemplate !== 'string') bodyTemplate = JSON.stringify(bodyTemplate);
    bodyTemplate = bodyTemplate
      .replace(/\{\{key\}\}/g, keywords)
      .replace(/\{\{page\}\}/g, String(page));
    const resolved = new URL(urlPart, resolveBase).href;
    return {
      url: resolved,
      method: 'POST',
      body: encodeFormPairs(bodyTemplate, charset),
      charset: charset || 'utf-8',
    };
  }
  const question = filled.indexOf('?');
  const pathPart = question === -1 ? filled : filled.slice(0, question);
  const queryPart = question === -1 ? '' : filled.slice(question + 1);
  const u = new URL(pathPart, resolveBase);
  const encodedQuery = encodeFormPairs(queryPart, charset);
  u.search = encodedQuery ? '?' + encodedQuery : '';
  return { url: u.href, method: 'GET', body: '', charset: charset || 'utf-8' };
}

export function resolveExtractedUrl($, item, rule, baseUrl) {
  return resolveUrl(extractField($, item, rule), baseUrl);
}

export function compactRuleSummary(source) {
  return {
    searchUrl: source.searchUrl,
    search: source.ruleSearch,
    bookInfo: source.ruleBookInfo,
    toc: source.ruleToc,
    content: source.ruleContent,
  };
}
