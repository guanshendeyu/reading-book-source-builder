import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFixtureServer } from './fixture-server.mjs';
import { Fetcher, PilotError } from '../src/core/fetcher.mjs';
import { generateBookSource, PILOT_VERSION } from '../src/core/generate.mjs';
import { validateBookSource, validateSchema } from '../src/core/validate.mjs';
import { buildSearchRequest } from '../src/core/rules.mjs';
import { toLegadoImportText } from '../public/export-format.js';

let main;
let blocked;

before(async () => {
  main = await startFixtureServer();
  blocked = await startFixtureServer({ robotsText: 'User-agent: *\nDisallow: /blocked/search\nAllow: /\n' });
});
after(async () => {
  await main.close();
  await blocked.close();
});

function newFetchers() {
  const opts = { allowPrivate: true, minDelayMs: 0, maxRequests: 200, maxBytes: 5 * 1024 * 1024 };
  return { fetcher: new Fetcher(opts), validatorFetcher: new Fetcher(opts) };
}

async function run(site, base = main.url, extra = {}) {
  const { fetcher, validatorFetcher } = newFetchers();
  const started = Date.now();
  const result = await generateBookSource(`${base}/${site}/`, { fetcher, validatorFetcher, ...extra });
  return { ...result, fetcher, validatorFetcher, ms: Date.now() - started };
}

test('六个自建合法站型：只输入首页网址即可生成并通过本地全链路（2 本 × 2 章）', async (t) => {
  for (const site of ['qingfeng', 'hanshan', 'bamboo', 'lotus', 'plum', 'willow']) {
    await t.test(site, async () => {
      const { source, report } = await run(site);
      assert.equal(report.status, 'passed', `${site}: ${report.summary} ${JSON.stringify(report.error || '')}`);
      assert.equal(report.analysis.searchResults.length >= 2, true);
      assert.ok(source, '通过时应有可导出的书源');
      assert.equal(report.realAppTested, false);
      assert.equal(report.localValidation.status, 'passed');
      assert.equal(report.localValidation.books.length, 2);
      for (const book of report.localValidation.books) {
        assert.equal(book.stages.detail.status, 'pass');
        assert.equal(book.stages.toc.status, 'pass');
        assert.equal(book.stages.content.status, 'pass');
        const verified = book.verifiedChapters.filter((x) => x.status === 'pass');
        assert.equal(verified.length, 2, '每本书恰好抽检两个不同章节');
        assert.notEqual(verified[0].url, verified[1].url);
        assert.ok(verified.every((x) => x.chars >= 80 && x.punct >= 1));
      }
      assert.deepEqual(validateSchema(source), { ok: true, errors: [], warnings: [] });
      const exported = JSON.parse(toLegadoImportText(source));
      assert.equal(Array.isArray(exported), true, '对外导出的根必须是 JSON 数组');
      assert.equal(exported.length, 1);
      assert.deepEqual(exported[0], source);
      assert.equal(source.bookSourceType, 0);
      assert.equal(source.enabled, true);
      assert.equal(source.enabledExplore, false);
      assert.equal(source.enabledCookieJar, false);
      assert.equal(source.bookSourceGroup, '正式版生成');
      assert.equal(report.stages.find((x) => x.id === 'validate').status, 'pass');
      assert.equal(report.version, PILOT_VERSION);
      assert.ok(report.limitations.some((x) => x.includes('真机')));
      // 只生成声明过的本地兼容子集；没有脚本字段或 jsLib/loginUrl。
      const serialized = JSON.stringify(source);
      assert.equal(/@js:|<js|loginUrl|loginUi|jsLib/.test(serialized), false);
      assert.match(source.searchUrl, /\{\{key\}\}/);
      assert.ok(source.searchUrl.startsWith(main.url));
      assert.match(source.ruleContent.content, /^@css:/);
    });
  }
});

test('GET 搜索、语义化选择器与元数据详情均来自页面，而非固定模板', async () => {
  const q = await run('qingfeng');
  assert.match(q.source.searchUrl, /\/qingfeng\/search\?keyword=\{\{key\}\}$/);
  assert.match(q.source.ruleSearch.bookList, /\.search-result-list/);
  assert.match(q.source.ruleSearch.bookList, /\.search-result-item/);
  assert.match(q.source.ruleSearch.name, /\.book-title a@text/);
  assert.match(q.source.ruleSearch.author, /\.author@text/);
  assert.match(q.source.ruleBookInfo.tocUrl, /\.catalog-link@href/);
  assert.equal(q.source.ruleContent.content, '@css:#chapter-content@html');

  const lotus = await run('lotus');
  assert.match(lotus.source.ruleBookInfo.name, /og:novel:book_name/);
  assert.match(lotus.source.ruleBookInfo.author, /og:novel:author/);
  assert.match(lotus.source.ruleContent.content, /reader-body/);
  assert.equal(lotus.report.localValidation.books[0].author, '林岚');

  const willow = await run('willow');
  assert.equal(willow.source.ruleBookInfo.tocUrl, undefined, '同页目录不应误把第一章链接当作目录入口');
  assert.match(willow.source.ruleSearch.bookList, /a\.book/);
  assert.match(willow.source.ruleToc.chapterList, /div\.chapter-list > p\.chapter-row/);
});

test('第一个关键词只搜到无目录的单篇碎页时，按验证结果换下一个关键词重试并成功', async () => {
  const { source, report } = await run('retry');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.analysis.failedOptions || []));
  assert.ok(source);
  assert.ok(report.analysis.failedOptions?.some((x) => x.keyword === '松风记' && x.code === 'TOC_RULE_NOT_FOUND'), '第一个关键词应记录失败原因');
  assert.ok(report.keyword && report.keyword !== '松风记', '最终应使用后续有效关键词');
  assert.equal(report.localValidation.status, 'passed');
  assert.equal(report.localValidation.books.length, 2);
});

test('目录不会把“最近更新”里成排的其它小说当成当前书的章节', async () => {
  const { source, report } = await run('tocguard');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.error || ''));
  assert.ok(source);
  assert.match(source.ruleToc.chapterList, /chapter-list|chapter-row/);
  assert.equal(/recent-updates|update-list/i.test(source.ruleToc.chapterList), false);
  const firstBook = report.localValidation.books[0];
  assert.equal(firstBook.stages.toc.status, 'pass');
  assert.equal(firstBook.chapterCount, 4, '应识别真正的 4 章目录，而不是 24 条最近更新');
  assert.equal(firstBook.stages.toc.relatedChapters, 4);
  assert.deepEqual(firstBook.verifiedChapters.filter((x) => x.status === 'pass').map((x) => x.title), ['第一章 山门初雪', '第三章 渡口听潮']);
  assert.equal(firstBook.verifiedChapters.some((x) => ['松风记', '松风别录', '松风夜话'].includes(x.title)), false);
});

test('独立验证器也会拒绝把“最近更新”列表当作目录的规则，即使它关联的页面本身有正文', async () => {
  const good = await run('tocguard');
  const badRuleToc = { chapterList: '@css:ul.update-list > li', chapterName: '@css:a@text', chapterUrl: '@css:a@href' };
  const validator = new Fetcher({ allowPrivate: true, minDelayMs: 0, maxRequests: 120 });
  const report = await validateBookSource({ ...good.source, ruleToc: badRuleToc }, { fetcher: validator, keyword: good.report.keyword });
  assert.notEqual(report.status, 'passed');
  for (const book of report.books) {
    assert.equal(book.stages.toc.status, 'fail');
    assert.match(book.stages.toc.message, /当前这本书|最近更新/);
  }
});

test('详情页的“全部小说”全局导航不会被误当章节目录入口，而是选择“章节选择”', async () => {
  const { source, report } = await run('toclink');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.error || ''));
  assert.ok(source);
  assert.match(source.ruleBookInfo.tocUrl || '', /btn-chapter-select/);
  assert.equal(/全部小说|all-books/.test(source.ruleBookInfo.tocUrl || ''), false);
  assert.match(report.analysis.tocUrl, /\/chapters$/);
  for (const book of report.localValidation.books) {
    assert.equal(book.stages.toc.status, 'pass');
    assert.equal(book.chapterCount, 4);
    assert.equal(book.verifiedChapters.some((x) => ['松风记', '松风别录', '松风夜话'].includes(x.title)), false);
  }
});

test('分页站型：目录翻完 3 页合并 120 章，每章正文翻 2 页合并后才通过验收', async () => {
  const { source, report } = await run('paged');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.error || ''));
  assert.ok(source);
  assert.match(source.ruleToc.nextTocUrl, /^@css:div\.pagination a:contains\(下一页\)/);
  assert.match(source.ruleContent.nextContentUrl, /^@css:a\.next-page:contains\(下一页\)/);
  assert.equal(source.ruleToc.nextTocUrl.endsWith('##[#].*$'), true, '目录下一页必须去掉 #fragment（APP 的 AnalyzeUrl 不会像本地校验器那样忽略它）');
  assert.equal(source.ruleContent.nextContentUrl.endsWith('##[#].*$'), true, '正文下一页同样去掉可能存在的 #fragment');
  assert.equal(report.analysis.toc.chapterCount, 120);
  assert.equal(report.analysis.toc.tocPages, 3);
  assert.deepEqual(report.analysis.toc.tocPageSizes, [50, 50, 20]);
  assert.equal(report.analysis.toc.hasNextTocUrl, true);
  assert.equal(report.analysis.content.hasNextContentUrl, true);
  assert.deepEqual(report.analysis.content.samples.map((x) => x.pages), [2, 2]);
  for (const book of report.localValidation.books) {
    assert.equal(book.status, 'passed');
    assert.equal(book.chapterCount, 120);
    assert.equal(book.tocPages, 3);
    assert.match(book.stages.toc.message, /目录分 3 页合并/);
    assert.equal(book.stages.content.status, 'pass');
    assert.match(book.stages.content.message, /正文分页合并/);
    assert.equal(book.verifiedChapters.length, 2);
    for (const sample of book.verifiedChapters) {
      assert.equal(sample.status, 'pass');
      assert.equal(sample.pages, 2);
      assert.equal(sample.perPageChars.length, 2);
      assert.ok(sample.perPageChars.every((n) => n >= 80), '每页正文各自都应达到门槛，不是第一页加空页');
      assert.ok(sample.chars > Math.max(...sample.perPageChars), '验收字符数是两页合并后的总量');
      assert.match(sample.message, /2 页合并/);
    }
  }
});

test('分页验收不是说说的：缺少 nextTocUrl/nextContentUrl，或把下一章当下一页，都必须失败', async () => {
  const good = await run('paged');
  const opts = { allowPrivate: true, minDelayMs: 0, maxRequests: 260, maxBytes: 5 * 1024 * 1024 };
  // 1) 去掉目录下一页规则：第一页 50 章看起来完全正常，但验证器必须指出目录还有下一页。
  const { nextTocUrl: _omitTocNext, ...tocWithoutNext } = good.source.ruleToc;
  const noTocNext = await validateBookSource({ ...good.source, ruleToc: tocWithoutNext }, { fetcher: new Fetcher(opts), keyword: good.report.keyword });
  assert.notEqual(noTocNext.status, 'passed');
  assert.equal(noTocNext.books.length, 2);
  for (const book of noTocNext.books) {
    assert.equal(book.stages.toc.status, 'fail');
    assert.match(book.stages.toc.message, /没有 nextTocUrl/);
  }
  // 2) 去掉正文下一页规则：目录仍通过，但抽检章节第一页后面还有“下一页”，必须判内容失败。
  const noContentNext = await validateBookSource({ ...good.source, ruleContent: { content: good.source.ruleContent.content } }, { fetcher: new Fetcher(opts), keyword: good.report.keyword });
  assert.notEqual(noContentNext.status, 'passed');
  for (const book of noContentNext.books) {
    assert.equal(book.stages.toc.status, 'pass');
    assert.equal(book.stages.content.status, 'fail');
    assert.ok(book.verifiedChapters.length >= 2);
    assert.equal(book.verifiedChapters.every((x) => x.pages === 1), true);
    assert.ok(book.verifiedChapters.some((x) => /没有 nextContentUrl/.test(x.message || '')));
  }
  // 3) 把 nextContentUrl 指向“下一章”：APP 会在第一页停止，验证器不能假通过。
  const wrongNext = await validateBookSource({ ...good.source, ruleContent: { content: good.source.ruleContent.content, nextContentUrl: '@css:a.next-chapter@href' } }, { fetcher: new Fetcher(opts), keyword: good.report.keyword });
  assert.notEqual(wrongNext.status, 'passed');
  for (const book of wrongNext.books) {
    assert.equal(book.stages.content.status, 'fail');
    assert.ok(book.verifiedChapters.some((x) => /下一章而不是正文下一页|没有命中正文里的下一页/.test(x.message || '')), JSON.stringify(book.verifiedChapters.map((x) => x.message)));
  }
});

test('目录分页探测不被评论“下一页”污染；目录翻页失败时报告目录阶段和真实原因', async () => {
  // paged 目录页的评论部件也有一条 class=next-page 的“下一页”，但真正的目录分页紧跟 chapter-list。
  const good = await run('paged');
  assert.equal(good.report.status, 'passed', good.report.summary);
  assert.match(good.source.ruleToc.nextTocUrl, /^@css:div\.pagination a:contains\(下一页\)/);
  assert.equal(good.report.localValidation.books[0].tocPages, 3);
  assert.equal(good.report.analysis.tocPaginationTraces?.[0]?.trace?.length, 3);
  assert.deepEqual(good.report.analysis.tocPaginationTraces[0].trace.map((x) => x.added), [50, 50, 20]);
  assert.match(good.report.analysis.tocPaginationTraces[0].trace[2].url, /page-3\.html/);
  // badpager 的目录第 2 页把第 1 页的章节原样返回：不能报“正文规则没找到”，而应指出重复页、实际 URL 和规则证据。
  const bad = await run('badpager');
  assert.equal(bad.report.status, 'failed');
  assert.equal(bad.report.error?.code, 'TOC_RULE_NOT_FOUND');
  assert.match(bad.report.error?.message || '', /目录第 2 页没有带来新章节/);
  assert.match(bad.report.error?.message || '', /page-2\.html/);
  assert.match(bad.report.error?.message || '', /全部与已收录章节重复/);
  assert.doesNotMatch(bad.report.error?.message || '', /没有找到能在两个不同章节都抽到足够正文/);
  assert.match(bad.report.analysis.contentDiagnostics?.[0]?.error || '', /目录第 2 页没有带来新章节/);
  const trace = bad.report.analysis.tocPaginationTraces?.[0]?.trace;
  assert.equal(trace?.[0]?.chapterCount, 4);
  assert.equal(trace?.[1]?.chapterCount, 4);
  assert.equal(trace?.[1]?.added, 0);
  assert.match(trace?.[0]?.nextLink?.href || '', /page-2\.html/);
  assert.match(trace?.[0]?.nextRule || '', /a(?:\.next-page)?:contains\(下一页\)/);
});

test('站点级分页探测：抽到的两本书都是单页短篇，仍从同站长篇发现 nextTocUrl 并翻完目录', async () => {
  // mixedpager：前三本短书（4 章）单页目录，最后的长书（9 章）分 3 页；搜索结果短书在前。
  // 旧生成器只探测验证书（两本短书）的目录，生成的书源没有 nextTocUrl，导入后长书只显示第一页。
  const { source, report } = await run('mixedpager');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.error || ''));
  assert.ok(source);
  assert.match(source.ruleToc.nextTocUrl || '', /^@css:a\.index-container-btn:contains\(下一页\)/);
  assert.equal(report.analysis.toc.hasNextTocUrl, true);
  assert.equal(report.analysis.toc.tocPages, 1, '用于抽检的两本短书目录本身只有一页');
  assert.equal(report.analysis.toc.chapterCount, 4);
  const probe = report.analysis.tocPaginationProbe;
  assert.equal(probe?.found, true);
  assert.match(probe.sourceBook?.title || '', /长卷/);
  assert.equal(probe.pages, 3);
  assert.deepEqual(probe.pageSizes, [4, 4, 1]);
  assert.equal(probe.chapterCount, 9);
  assert.equal(probe.nextTocUrl, source.ruleToc.nextTocUrl);
  assert.deepEqual(probe.triedBooks.map((x) => x.outcome), ['single-page', 'single-page', 'paged']);
  // 验证器对两本单页短书的验收仍通过；新规则在它们“没有了”的禁用翻页条上不会误翻。
  assert.deepEqual(report.localValidation.books.map((b) => b.tocPages), [1, 1]);
  for (const book of report.localValidation.books) assert.equal(book.status, 'passed', JSON.stringify(book));
  // 有分页的验证书自己不触发站点探测（保持原有行为）。
  const paged = await run('paged');
  assert.equal(paged.report.analysis.tocPaginationProbe, undefined);
  assert.equal(paged.source.ruleToc.nextTocUrl?.includes('a:contains(下一页)'), true);
  // 全是单页目录的普通站点不会凭空造出 nextTocUrl。
  const plain = await run('qingfeng');
  assert.equal(plain.source.ruleToc.nextTocUrl, undefined);
  assert.equal(plain.report.analysis.tocPaginationProbe?.found, false);
});

test('长目录：21 页 × 每页 10 章 = 210 章全部翻完合并，不再被旧的 12 页上限截断', async () => {
  const { source, report } = await run('longtoc');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.error || ''));
  assert.ok(source);
  assert.equal(report.analysis.toc.chapterCount, 210);
  assert.equal(report.analysis.toc.tocPages, 21);
  assert.deepEqual(report.analysis.toc.tocPageSizes, Array(21).fill(10));
  const trace = report.analysis.tocPaginationTraces?.[0]?.trace || [];
  assert.equal(trace.length, 21);
  assert.equal(trace[0].added, 10);
  assert.equal(trace[20].page, 21);
  assert.equal(trace[20].added, 10);
  assert.match(trace[20].url, /page-21\.html$/);
  assert.match(source.ruleToc.nextTocUrl, /^@css:a\.next-page:contains\(下一页\)/);
  for (const book of report.localValidation.books) {
    assert.equal(book.chapterCount, 210);
    assert.equal(book.tocPages, 21);
    assert.equal(book.stages.toc.status, 'pass');
    assert.equal(book.verifiedChapters.length, 2);
    assert.ok(book.verifiedChapters.every((x) => x.status === 'pass' && x.pages === 1));
  }
});

test('正文规则只取干净的 #article-body：页首图标/书名/重复章节标题与页尾评论、导航不入正文', async () => {
  const { source, report } = await run('noisy');
  assert.equal(report.status, 'passed', report.summary + ' ' + JSON.stringify(report.error || ''));
  assert.ok(source);
  assert.equal(source.ruleContent.content, '@css:#article-body@html');
  for (const sample of report.analysis.content.samples) {
    assert.doesNotMatch(sample.preview, /读完这本书|留下你的感受|读者评论|写评论|分享阅读感受|热门最新|返回目录|返回书页|噪声正文测试站/, '正文预览不能夹带页首/页尾噪声');
    assert.doesNotMatch(sample.preview, /^第.+章\s/, '不应把重复的章节标题作为正文首行');
  }
  for (const book of report.localValidation.books) {
    assert.equal(book.stages.content.status, 'pass');
    assert.ok(book.verifiedChapters.every((x) => x.status === 'pass' && x.noiseRatio <= 0.05), JSON.stringify(book.verifiedChapters));
  }
});

test('独立验收会拒绝把整个阅读卡片当正文的规则（页首/导航/评论区噪声过多）', async () => {
  const good = await run('noisy');
  const opts = { allowPrivate: true, minDelayMs: 0, maxRequests: 200, maxBytes: 5 * 1024 * 1024 };
  const bad = await validateBookSource({ ...good.source, ruleContent: { content: '@css:#reading-shell@html' } }, { fetcher: new Fetcher(opts), keyword: good.report.keyword });
  assert.notEqual(bad.status, 'passed');
  for (const book of bad.books) {
    assert.equal(book.stages.content.status, 'fail');
    assert.ok(book.verifiedChapters.some((x) => /非正文内容/.test(x.message || '')), JSON.stringify(book.verifiedChapters.map((x) => x.message)));
  }
});

test('POST 表单、隐藏字段、GBK 编码、懒加载封面与倒序目录分别被正确处理', async () => {
  const h = await run('hanshan');
  assert.match(h.source.searchUrl, /\/hanshan\/search,\{"method":"POST"/);
  assert.match(h.source.searchUrl, /kw=\{\{key\}\}&from=home&full=1/);
  const hReq = buildSearchRequest(h.source, '松风记', 1);
  assert.equal(hReq.method, 'POST');
  assert.equal(hReq.body, 'kw=%E6%9D%BE%E9%A3%8E%E8%AE%B0&from=home&full=1');
  assert.match(h.source.ruleSearch.bookList, /search-results/);

  const b = await run('bamboo');
  assert.match(b.source.searchUrl, /\{"charset":"gbk"\}$/);
  const bReq = buildSearchRequest(b.source, '松风记', 1);
  assert.match(bReq.url, /searchkey=%CB%C9%B7%E7%BC%C7/);
  assert.equal(b.report.localValidation.books[0].title, '松风记');
  assert.equal(b.report.localValidation.books[0].verifiedChapters[0].title, '第一章 山门初雪');
  assert.equal(b.report.localValidation.stages.content.status, 'pass');

  const p = await run('plum');
  assert.equal(p.report.analysis.toc.reversed, true);
  assert.match(p.source.ruleToc.chapterList, /^-@css:/);
  assert.equal(p.source.ruleSearch.coverUrl, undefined, '安全修复：不输出页面可控的搜索封面规则');
  assert.equal(p.source.ruleBookInfo.coverUrl, undefined, '安全修复：不输出页面可控的详情封面规则');
  assert.equal(p.report.localValidation.books[0].verifiedChapters[0].title, '第一章 山门初雪', '倒序目录翻转后先抽到第一章');
  assert.equal(p.report.localValidation.books[0].verifiedChapters.some((x) => x.title === '第四章 夜行山路' && x.chars > 0), false);
});

test('反例：无搜索、脚本搜索、需登录、脚本正文、单结果和 robots 限制都被明确拒绝', async (t) => {
  const cases = [
    ['nosearch', main.url, 'NO_SEARCH_FORM', 'search'],
    ['jssearch', main.url, 'SEARCH_RULE_NOT_FOUND', 'search'],
    ['login', main.url, 'SEARCH_RULE_NOT_FOUND', 'search'],
    ['single', main.url, 'SEARCH_RULE_NOT_FOUND', 'search'],
    ['jspage', main.url, 'CONTENT_RULE_NOT_FOUND', 'content'],
    ['blocked', blocked.url, 'ROBOTS_DISALLOWED', 'search'],
  ];
  for (const [site, base, code, stage] of cases) {
    await t.test(site, async () => {
      const { source, report } = await run(site, base);
      assert.equal(report.status, 'failed', `${site} 不应通过`);
      assert.equal(report.error?.code, code, `${site}: ${JSON.stringify(report.error)}`);
      assert.equal(report.error?.stage, stage);
      assert.equal(source, null, '早期失败不应产出可导出的书源');
      assert.equal(report.localValidation, null);
      assert.equal(report.stages.find((x) => x.id === stage).status, 'fail');
      assert.ok(report.summary.length > 10);
      assert.ok(report.limitations.length >= 5);
    });
  }
});

test('登录提示和脚本搜索的诊断信息面向用户，不伪造成功', async () => {
  const js = await run('jssearch');
  assert.match(js.report.summary, /至少两本|没有响应|识别出|没法|没能/);
  assert.ok(js.report.analysis.searchAttempts.length >= 1);
  assert.ok(js.report.analysis.searchAttempts.every((x) => x.validBooks === 0));
  const login = await run('login');
  assert.match(login.report.summary, /至少两本/);
  assert.ok(login.report.analysis.searchAttempts.some((x) => x.error === '' && x.validBooks === 0));
});

test('独立验证器会重新联网执行；破坏搜索结果、目录或正文规则都会降级，而不是沿用生成时的缓存', async () => {
  const good = await run('qingfeng');
  const { source, report } = good;
  assert.equal(report.status, 'passed');
  const keyword = report.keyword;
  const validator = new Fetcher({ allowPrivate: true, minDelayMs: 0, maxRequests: 100 });
  const brokenSearch = { ...source, ruleSearch: { ...source.ruleSearch, bookList: '@css:.definitely-not-exist' } };
  const rs = await validateBookSource(brokenSearch, { fetcher: validator, keyword });
  assert.equal(rs.status, 'failed');
  assert.equal(rs.stages.search.status, 'fail');
  assert.equal(rs.books.length, 0);

  const brokenToc = { ...source, ruleToc: { ...source.ruleToc, chapterList: '@css:.not-a-toc' } };
  const rt = await validateBookSource(brokenToc, { fetcher: validator, keyword });
  assert.notEqual(rt.status, 'passed');
  assert.equal(rt.stages.toc.status, 'fail');
  assert.ok(rt.books.every((b) => b.stages.toc.status === 'fail'));

  const brokenContent = { ...source, ruleContent: { ...source.ruleContent, content: '@css:.only-title-does-not-exist@html' } };
  const rc = await validateBookSource(brokenContent, { fetcher: validator, keyword });
  assert.notEqual(rc.status, 'passed');
  assert.equal(rc.stages.content.status, 'fail');
  assert.ok(rc.books.every((b) => b.stages.content.status === 'fail'));
  assert.ok(validator.requestCount > 10, '验证器 действительно重新发了请求');
});

test('本地规则只覆盖声明过的子集：外部脚本、XPath、JSONPath 与不支持的规则不会被执行', async () => {
  const good = (await run('qingfeng')).source;
  const bad = { ...good, ruleContent: { content: '@js:java.ajax("http://example.com")' } };
  const schema = validateSchema(bad);
  assert.equal(schema.ok, false);
  const validator = new Fetcher({ allowPrivate: true, minDelayMs: 0 });
  const report = await validateBookSource(bad, { fetcher: validator, keyword: '松风记' });
  assert.equal(report.status, 'failed');
  assert.equal(report.stages.search.status, 'fail');
  assert.match(report.stages.search.message, /结构校验未通过/);
  assert.equal(validator.requestCount, 0, 'schema 不通过时不应发任何网络请求');
});

test('真实公开地址守卫默认开启：服务端/生成器在未显式 allowPrivate 时拒绝本机测试站', async () => {
  const f = new Fetcher({ minDelayMs: 0 });
  const { source, report } = await generateBookSource(main.url + '/qingfeng/', { fetcher: f });
  assert.equal(source, null);
  assert.equal(report.status, 'failed');
  assert.equal(report.error.code, 'PRIVATE_ADDRESS');
  assert.equal(report.error.stage, 'fetch');
  assert.equal(f.requestCount, 0);
});
