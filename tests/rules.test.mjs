import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchRequest, extractField, extractFieldList, selectList, loadHtml, fieldRule, listRule, parseRuleUrl } from '../src/core/rules.mjs';
import { extractSearchResults, extractChapters } from '../src/core/evaluate.mjs';
import { validateSchema } from '../src/core/validate.mjs';
import { isPrivateAddress } from '../src/core/fetcher.mjs';
import { discoverKeywordCandidates } from '../src/core/discover.mjs';
import { isUrlRelatedToBook } from '../src/core/util.mjs';
import { findNextPageAnchor, findContentNextPageAnchor, findTocNextPageAnchor, tocParentNodes } from '../src/core/pagination.mjs';
import { nextPageRuleFromAnchor } from '../src/core/pagination.mjs';

test('GET 搜索模板：建立请求时按 Legado 顺序替换并编码关键字', () => {
  const source = { bookSourceUrl: 'https://example.com', searchUrl: 'https://example.com/search?q={{key}}&page={{page}}&kind=book' };
  const request = buildSearchRequest(source, '松风 记', 2);
  assert.equal(request.method, 'GET');
  assert.equal(request.url, 'https://example.com/search?q=%E6%9D%BE%E9%A3%8E+%E8%AE%B0&page=2&kind=book');
  assert.equal(request.body, '');
});

test('POST + GBK 搜索模板：在 body 中按 charset 编码，不重新编码静态百分号值', () => {
  const source = {
    bookSourceUrl: 'https://example.com',
    searchUrl: 'https://example.com/s.php,{"method":"POST","charset":"gbk","body":"searchkey={{key}}&type=title&from=%E9%A6%96%E9%A1%B5"}',
  };
  const request = buildSearchRequest(source, '松风', 1);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://example.com/s.php');
  assert.equal(request.body, 'searchkey=%CB%C9%B7%E7&type=title&from=%E9%A6%96%E9%A1%B5');
  assert.equal(request.charset, 'gbk');
});

test('本地执行器：@css 列表/字段、@html、相对范围与倒序目录', () => {
  const html = `<div class="list"><div class="row"><a href="/b/1">书一</a><span class="author">甲</span></div><div class="row"><a href="/b/2">书二</a><span class="author">乙</span></div></div>
    <div id="toc"><a href="/c/4">第四章</a><a href="/c/3">第三章</a></div><div id="c"><p>正文，有标点。</p></div>`;
  const $ = loadHtml(html);
  const ruleSearch = { bookList: listRule('.list > .row'), name: fieldRule('a', 'text'), bookUrl: fieldRule('a', 'href'), author: fieldRule('.author', 'text') };
  const ex = extractSearchResults($, ruleSearch, 'https://example.com/search');
  assert.equal(ex.results.length, 2);
  assert.equal(ex.results[0].name, '书一');
  assert.equal(ex.results[0].bookUrl, 'https://example.com/b/1');
  assert.equal(ex.results[0].author, '甲');
  assert.equal(extractField($, null, fieldRule('#c', 'html')), '<div id="c"><p>正文，有标点。</p></div>');
  const toc = extractChapters($, { chapterList: '-@css:#toc > a', chapterName: fieldRule('a', 'text'), chapterUrl: fieldRule('a', 'href') }, 'https://example.com/c/');
  assert.deepEqual(toc.chapters.map((x) => x.title), ['第三章', '第四章']);
  assert.equal(toc.chapters[0].url, 'https://example.com/c/3');
});

test('字段规则只支持已声明的纯 @css 子集，不执行脚本', () => {
  const $ = loadHtml('<p>abc</p>');
  assert.throws(() => extractField($, null, '@js:java.ajax("x")'), /不支持/);
  assert.throws(() => extractField($, null, 'tag.p@text'), /不支持/);
});

test('搜索地址选项可解析，未知脚本模板拒绝而不是执行', () => {
  const p = parseRuleUrl('https://example.com/s,{"method":"POST","charset":"gbk","body":"a={{key}}"}', 'https://example.com');
  assert.equal(p.template, 'https://example.com/s');
  assert.equal(p.options.method, 'POST');
  assert.throws(() => buildSearchRequest({ bookSourceUrl: 'https://example.com', searchUrl: 'https://example.com/{{java.ajax(1)}}?q={{key}}' }, 'x'), /脚本模板/);
});

test('schema 接受生成的纯文本 JSON 书源并拒绝危险/缺字段结构', () => {
  const source = {
    bookSourceUrl: 'https://example.com', bookSourceName: '示例', bookSourceType: 0, enabled: true, enabledExplore: false,
    header: '{"User-Agent":"test"}', searchUrl: 'https://example.com/s.php,{"method":"POST","body":"k={{key}}"}',
    ruleSearch: { bookList: '@css:.row', name: '@css:a@text', bookUrl: '@css:a@href' },
    ruleBookInfo: {}, ruleToc: { chapterList: '@css:.chapter a', chapterName: '@css:a@text', chapterUrl: '@css:a@href' },
    ruleContent: { content: '@css:#content@html' },
  };
  assert.deepEqual(validateSchema(source), { ok: true, errors: [], warnings: [] });
  assert.equal(validateSchema({ ...source, bookSourceType: 1 }).ok, false);
  assert.equal(validateSchema({ ...source, searchUrl: 'https://example.com/search' }).ok, false);
  assert.equal(validateSchema({ ...source, ruleContent: { content: '@js:evil()' } }).ok, false);
});

test('内网/本机地址识别覆盖 IPv4、IPv6 与映射地址', () => {
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('10.1.2.3'), true);
  assert.equal(isPrivateAddress('172.20.0.1'), true);
  assert.equal(isPrivateAddress('192.168.1.1'), true);
  assert.equal(isPrivateAddress('169.254.169.254'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('fe80::1'), true);
  assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
});

test('可选的测试关键词覆盖项排在自动候选之前，并保持去重', () => {
  const $ = loadHtml('<main><a href="/book/1">松风记</a><a href="/book/2">松风别录</a></main>');
  const auto = discoverKeywordCandidates($, 'https://example.com/');
  assert.equal(auto[0], '松风记');
  const withOverride = discoverKeywordCandidates($, 'https://example.com/', '松风记');
  assert.equal(withOverride[0], '松风记');
  assert.equal(withOverride.filter((x) => x === '松风记').length, 1);
});

test('章节归属校验：同书章节/共享书籍标识通过，其它书与同页链接被拒绝', () => {
  assert.equal(isUrlRelatedToBook('https://example.com/book/123/chapter-1', 'https://example.com/book/123/'), true);
  assert.equal(isUrlRelatedToBook('https://example.com/read/123/456.html', 'https://example.com/book/123.html'), true);
  assert.equal(isUrlRelatedToBook('https://example.com/read.php?book=123&chapter=9', 'https://example.com/book.php?id=123'), true);
  assert.equal(isUrlRelatedToBook('https://example.com/read/songfeng/1.html', 'https://example.com/show/songfeng.html'), true);
  assert.equal(isUrlRelatedToBook('https://example.com/book/124.html', 'https://example.com/book/123.html'), false);
  assert.equal(isUrlRelatedToBook('https://example.com/book/other.html', 'https://example.com/book/songfeng.html'), false);
  assert.equal(isUrlRelatedToBook('https://example.com/book/songfeng-bielu.html', 'https://example.com/book/songfeng.html'), false, '共享前缀书名的另一本书不是同一本');
  assert.equal(isUrlRelatedToBook('https://example.com/book/123.html?from=recent-1', 'https://example.com/book/123.html'), false, '同页/自身推荐不是章节');
  assert.equal(isUrlRelatedToBook('https://other.example.net/book/123/chapter-1', 'https://example.com/book/123/'), false);
});

test('分页链接识别：只认明确的“下一页”，排除下一章/禁用/自循环链接，并可在正文容器附近找到', () => {
  const $ = loadHtml('<div class="wrap"><div id="txt"><p>第一页正文</p></div><div class="pager"><a class="next" href="/read/2.html">下一页</a><a href="/book/next.html">下一章</a></div></div>');
  const next = findNextPageAnchor($, $('a').toArray(), 'https://example.com/read/1.html');
  assert.equal(next?.text, '下一页');
  assert.equal(next?.href, 'https://example.com/read/2.html');
  const node = $('#txt').get(0);
  assert.equal(findContentNextPageAnchor($, 'https://example.com/read/1.html', node)?.href, 'https://example.com/read/2.html');
  const $2 = loadHtml('<a class="disabled" href="/read/3.html">下一页</a><a href="/read/next-chapter.html">下一章</a><a href="/read/3.html">下一页</a>');
  assert.equal(findNextPageAnchor($2, $2('a').toArray(), 'https://example.com/read/2.html')?.href, 'https://example.com/read/3.html', '禁用锚点与下一章必须跳过');
  assert.equal(findNextPageAnchor($2, $2('a').toArray(), 'https://example.com/read/3.html'), null, '指向当前页的“下一页”不能形成自循环');
});

test('目录分页探测：跳过评论/推荐里的“下一页”，只跟随紧邻章节目录的真实翻页条', () => {
  const $ = loadHtml('<main><section class="comments-widget"><h3>书友评论</h3><div class="comments-pager"><a class="next-page" href="/comments/page-2.html">下一页</a></div></section><div class="chapter-list"><div class="chapter-row"><a href="/book/1/chapter-1.html">第一章</a></div><div class="chapter-row"><a href="/book/1/chapter-2.html">第二章</a></div></div><div class="pagination"><a class="next-page" href="/book/1/chapters/page-2.html">下一页</a></div></main>');
  const parents = tocParentNodes($, '@css:div.chapter-list > div.chapter-row');
  assert.equal(parents.length, 1);
  const next = findTocNextPageAnchor($, 'https://example.com/book/1/chapters/', parents);
  assert.equal(next?.href, 'https://example.com/book/1/chapters/page-2.html');
  // 如果没有目录容器上下文，只认处于明确分页容器里的链接；评论分页仍被跳过。
  const unscoped = findTocNextPageAnchor($, 'https://example.com/book/1/chapters/', null);
  assert.equal(unscoped?.href, 'https://example.com/book/1/chapters/page-2.html');
  const onlyComments = loadHtml('<div class="comments-widget"><div class="comments-pager"><a class="next-page" href="/comments/page-2.html">下一页</a></div></div><div class="chapter-list"><div class="chapter-row"><a href="/book/1/chapter-1.html">第一章</a></div></div>');
  assert.equal(findTocNextPageAnchor(onlyComments, 'https://example.com/book/1/chapters/', tocParentNodes(onlyComments, '@css:div.chapter-list > div.chapter-row')), null, '评论翻页不能被当目录分页');
});

test('下一页规则不随翻页条位置漂移：同一父容器里第 2 页首个链接变成上一页时，仍只取“下一页”文字锚点', () => {
  const wrap = (pager) => `<main><section><h1>书</h1><p>详情</p></section><section><h2>章节目录</h2><div class="chapter-list"><div><a href="/book/1/1.html">第一章</a></div></div><nav class="chapter-pager"><div>${pager}</div></nav></section></main>`;
  const p1 = loadHtml(wrap('<a href="/book/1.html?chapter_page=2">下一页</a>'));
  const anchor = p1('nav.chapter-pager a').get(0);
  const rule = nextPageRuleFromAnchor(p1, anchor, '下一页');
  assert.match(rule, /:contains\(下一页\)/);
  assert.doesNotMatch(rule, /a:nth-of-type\(1\)@href$/, '不能再用第 1 页固定的 a:nth-of-type(1) 命中下一页');
  // 第 2 页的位置漂移：同一 div 内第一个 <a> 变成“上一页”，真正的“下一页”移到后面。
  const p2 = loadHtml(wrap('<a href="/book/1.html?chapter_page=1">上一页</a><a href="/book/1.html?chapter_page=2">2</a><a href="/book/1.html?chapter_page=3">下一页</a>'));
  assert.deepEqual(extractFieldList(p2, null, rule), ['/book/1.html?chapter_page=3'], '用生成规则在第 2 页必须仍恰好命中真正的下一页');
  // 最后一页的禁用“下一页”不能被同一规则选中，否则 APP 会跟到 # 或 javascript:; 形成循环。
  const p3 = loadHtml(wrap('<a href="/book/1.html?chapter_page=2">上一页</a><a class="disabled" href="#">下一页</a><a href="javascript:;">下一页</a>'));
  assert.deepEqual(extractFieldList(p3, null, rule), [], '禁用/占位“下一页”必须由规则自身排除');
});

test('下一页 URL 的 #fragment 由 Legado 规则自身的正则替换去掉，本地执行器按同一语义验证', () => {
  const rule = fieldRule('a', 'href') + '##[#].*$';
  const $ = loadHtml('<a href="/books/42.html?chapter_page=2#catalog">下一页</a><a href="/books/42.html?chapter_page=3#catalog">下一页</a>');
  assert.equal(extractField($, null, rule), '/books/42.html?chapter_page=2');
  assert.deepEqual(extractFieldList($, null, rule), ['/books/42.html?chapter_page=2', '/books/42.html?chapter_page=3']);
  const generated = loadHtml('<nav class="pagination_box"><div class="content_box"><a href="/books/42.html?chapter_page=2#catalog">下一页</a></div></nav>');
  const anchor = generated('nav a').get(0);
  const generatedRule = nextPageRuleFromAnchor(generated, anchor, '下一页');
  assert.match(generatedRule, /##\[#\]\.\*\$$/, '生成规则末尾必须带 Legado 的正则替换后缀');
  assert.equal(extractField(generated, null, generatedRule), '/books/42.html?chapter_page=2', 'APP 拿到的 URL 不能再带 #catalog');
});
