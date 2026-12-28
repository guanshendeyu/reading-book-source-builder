import { extractField, selectList } from './rules.mjs';
import { resolveUrl, isHttpProtocol, isNavText, looksLikeChromeText, normalizeSpace } from './util.mjs';

/** 按 3.25 BookList.getSearchItem 的字段读取方式，在单页搜索结果上执行生成的搜索规则。 */
export function extractSearchResults($, ruleSearch, pageUrl) {
  let selected;
  try {
    selected = selectList($, ruleSearch.bookList);
  } catch (error) {
    return { items: [], results: [], error: error.message };
  }
  const rows = selected.nodes.map((item) => {
    try {
      const name = extractField($, item, ruleSearch.name);
      const href = extractField($, item, ruleSearch.bookUrl);
      const cover = ruleSearch.coverUrl ? extractField($, item, ruleSearch.coverUrl) : '';
      return {
        name,
        bookUrl: resolveUrl(href, pageUrl),
        author: ruleSearch.author ? extractField($, item, ruleSearch.author) : '',
        kind: ruleSearch.kind ? extractField($, item, ruleSearch.kind) : '',
        intro: ruleSearch.intro ? extractField($, item, ruleSearch.intro) : '',
        lastChapter: ruleSearch.lastChapter ? extractField($, item, ruleSearch.lastChapter) : '',
        coverUrl: cover ? resolveUrl(cover, pageUrl) : '',
      };
    } catch (error) {
      return { name: '', bookUrl: '', error: error.message };
    }
  });
  const seen = new Set();
  const results = rows.filter((r) => {
    if (!r.name || !isHttpProtocol(r.bookUrl) || seen.has(r.bookUrl)) return false;
    const name = normalizeSpace(r.name);
    if (isNavText(name) || looksLikeChromeText(name)) return false;
    try {
      const path = new URL(r.bookUrl).pathname;
      if (!path || path === '/' || path === '/index.html' || path === '/index.htm') return false;
    } catch {
      return false;
    }
    seen.add(r.bookUrl);
    return true;
  });
  return { items: selected.nodes, results, error: '' };
}

/** 按 3.25 BookChapterList 的字段读取方式执行目录规则。 */
export function extractChapters($, ruleToc, pageUrl) {
  let selected;
  try {
    selected = selectList($, ruleToc.chapterList);
  } catch (error) {
    return { nodes: [], chapters: [], error: error.message };
  }
  const rows = selected.nodes.map((item) => {
    try {
      const title = extractField($, item, ruleToc.chapterName);
      const href = extractField($, item, ruleToc.chapterUrl);
      return { title, url: resolveUrl(href, pageUrl) };
    } catch (error) {
      return { title: '', url: '', error: error.message };
    }
  });
  const seen = new Set();
  const chapters = rows.filter((r) => {
    if (!r.title || !isHttpProtocol(r.url) || seen.has(r.url)) return false;
    seen.add(r.url);
    return true;
  });
  return { nodes: selected.nodes, chapters, error: '' };
}

export function evaluateContentRule($, ruleContent, pageUrl) {
  const raw = extractField($, null, ruleContent.content);
  return { raw };
}
