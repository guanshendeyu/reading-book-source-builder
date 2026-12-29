import http from 'node:http';
import iconv from 'iconv-lite';
import { fixtureBooks, findFixtureBook, fixtureSearch } from './fixtures-data.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const all = fixtureBooks;

function page(title, body, headExtra = '') {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>${headExtra}</head><body>${body}</body></html>`;
}

function fromFormBody(raw) {
  return new URLSearchParams(String(raw || '').replace(/\+/g, ' '));
}

function decodePercentBytes(raw, charset) {
  const bytes = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '%' && /^[0-9a-f]{2}$/i.test(raw.slice(i + 1, i + 3))) {
      bytes.push(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (raw[i] === '+') bytes.push(0x20);
    else {
      for (const b of Buffer.from(raw[i], 'utf8')) bytes.push(b);
    }
  }
  const buf = Buffer.from(bytes);
  return iconv.encodingExists(charset) ? iconv.decode(buf, charset) : buf.toString('utf8');
}

function queryFor(req, charset = 'utf-8') {
  const raw = (req.url.split('?')[1] || '');
  const out = {};
  for (const part of raw.split('&').filter(Boolean)) {
    const [k, v = ''] = part.split('=');
    out[decodeURIComponent(k)] = charset === 'utf-8' ? decodeURIComponent(v.replace(/\+/g, ' ')) : decodePercentBytes(v, charset);
  }
  return out;
}

async function bodyFor(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('ascii');
}

// ---------- 站型 1：清风书阁（语义化 HTML / GET / 常规详情-目录-正文） ----------
function qfCard(b) {
  return `<div class="book-item"><img class="book-cover" src="/assets/cover.svg" alt=""><h3 class="book-title"><a href="/qingfeng/book/${b.slug}/">${esc(b.title)}</a></h3><p class="book-meta">作者：<span class="author">${esc(b.author)}</span> · <span class="kind">${esc(b.kind)}</span></p><p class="intro">${esc(b.intro)}</p></div>`;
}
function qfHome() {
  return page('清风书阁 - 公版小说试读', `<header class="site-header"><div class="brand">清风书阁</div><form class="search-form" action="/qingfeng/search" method="get"><input type="search" name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form><nav class="site-nav"><a href="/qingfeng/">首页</a><a href="/qingfeng/">分类</a><a href="/qingfeng/">排行榜</a></nav></header><main><h1>清风书阁 · 公版小说试读</h1><p>本测试站内容为小试原创示例文字。</p><section class="latest"><h2>最近更新</h2><div class="book-list">${all.map(qfCard).join('')}</div></section></main><footer class="site-footer">本站仅用于书源小助手的离线回归测试。</footer>`);
}
function qfSearch(keyword) {
  const books = fixtureSearch(keyword);
  return page(`搜索：${keyword} - 清风书阁`, `<header class="site-header"><div class="brand">清风书阁</div><form class="search-form" action="/qingfeng/search" method="get"><input type="search" name="keyword" placeholder="搜索书名" value="${esc(keyword)}"><button type="submit">搜索</button></form></header><main><div class="search-summary">搜索“${esc(keyword)}”，找到 ${books.length} 本相关书籍</div>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/qingfeng/book/${b.slug}/">${esc(b.title)}</a></h3><p class="book-meta">作者：<span class="author">${esc(b.author)}</span></p><p class="intro">${esc(b.intro)}</p><img class="book-cover" src="/assets/cover.svg" alt=""></li>`).join('')}</ul>` : '<p class="empty">没有找到相关书籍。</p>'}</main>`);
}
function qfDetail(b) {
  return page(`${b.title} - 清风书阁`, `<header class="site-header"><a class="brand" href="/qingfeng/">清风书阁</a></header><main><nav class="breadcrumb"><a href="/qingfeng/">首页</a> &gt; 书籍详情</nav><h1 class="book-name">${esc(b.title)}</h1><div class="book-info"><img class="book-cover" src="/assets/cover.svg" alt=""><p>作者：<span class="author">${esc(b.author)}</span></p><p>分类：<span class="kind">${esc(b.kind)}</span></p><div class="book-intro">${esc(b.intro)}</div><p><a class="catalog-link" href="/qingfeng/book/${b.slug}/catalog">查看目录</a></p></div></main><footer class="site-footer">原创测试数据 · 非真实站点</footer>`);
}
function qfToc(b) {
  return page(`${b.title}目录 - 清风书阁`, `<header class="site-header"><a class="brand" href="/qingfeng/">清风书阁</a></header><main><h1>${esc(b.title)} · 章节目录</h1><ul class="chapter-list">${b.chapters.map((c, i) => `<li><a href="/qingfeng/book/${b.slug}/chapter-${i + 1}">${esc(c.title)}</a></li>`).join('')}</ul></main>`);
}
function qfChapter(b, n) {
  const c = b.chapters[n - 1];
  return page(`${c.title} - ${b.title}`, `<header class="site-header"><a class="brand" href="/qingfeng/">清风书阁</a></header><main><h2 class="crumb"><a href="/qingfeng/book/${b.slug}/">${esc(b.title)}</a> / ${esc(c.title)}</h2><article id="chapter-content" class="chapter-content"><h1>${esc(c.title)}</h1>${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</article><div class="chapter-nav"><a href="/qingfeng/book/${b.slug}/catalog">目录</a></div></main>`);
}

// ---------- 站型 2：寒山书社（POST 表单 / 独立目录 / result-card） ----------
function hsCard(b) {
  return `<div class="result-card"><img class="book-cover" src="/assets/cover.svg" alt=""><h2><a href="/hanshan/novel/${b.slug}/">${esc(b.title)}</a></h2><div class="meta"><span class="author">${esc(b.author)}</span><span class="category">${esc(b.kind)}</span></div><p class="summary">${esc(b.intro)}</p></div>`;
}
function hsHome() {
  return page('寒山书社 - 在线阅读', `<header class="site-header"><div class="brand">寒山书社</div><form class="book-search" action="/hanshan/search" method="post"><input type="hidden" name="from" value="home"><input type="text" name="kw" placeholder="书名或作者"><label><input type="checkbox" name="full" value="1" checked> 包含简介</label><button type="submit">搜书</button></form><nav class="site-nav"><a href="/hanshan/">首页</a><a href="/hanshan/">全部作品</a></nav></header><main><h1>寒山书社</h1><p>小试自建示例站，所有内容均为原创测试文字。</p><section class="novel-showcase"><h2>编辑推荐</h2><div class="book-list">${all.map((b) => `<div class="book-item"><h3><a href="/hanshan/novel/${b.slug}/">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></section></main><footer class="site-footer">寒山书社 · 测试数据</footer>`);
}
function hsSearch(keyword) {
  const books = fixtureSearch(keyword);
  return page(`搜索结果 - 寒山书社`, `<header class="site-header"><a class="brand" href="/hanshan/">寒山书社</a></header><main><h1>搜索结果</h1><p>关键词：${esc(keyword)}，共 ${books.length} 本。</p>${books.length ? `<div class="search-results">${books.map(hsCard).join('')}</div>` : '<p class="empty">暂无结果</p>'}</main>`);
}
function hsDetail(b) {
  return page(`${b.title} - 寒山书社`, `<header class="site-header"><a class="brand" href="/hanshan/">寒山书社</a></header><main><div class="book-header"><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span> · <span class="category">${esc(b.kind)}</span></p></div><img class="book-cover" src="/assets/cover.svg" alt=""><div class="book-intro"><p>${esc(b.intro)}</p></div><p><a class="toc-link" href="/hanshan/novel/${b.slug}/chapters/">全部章节</a></p></main>`);
}
function hsToc(b) {
  return page(`${b.title}章节目录 - 寒山书社`, `<header class="site-header"><a class="brand" href="/hanshan/">寒山书社</a></header><main><h1>${esc(b.title)}</h1><div class="chapter-box">${b.chapters.map((c, i) => `<div class="chapter-row"><span class="chap-index">${String(i + 1).padStart(2, '0')}</span><a href="/hanshan/novel/${b.slug}/chapter/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div></main><footer class="site-footer">测试数据</footer>`);
}
function hsChapter(b, n) {
  const c = b.chapters[n - 1];
  return page(`${c.title} - 寒山书社`, `<header class="site-header"><a class="brand" href="/hanshan/">寒山书社</a></header><main><h1 class="chap-title">${esc(c.title)}</h1><div id="read-content" class="read-content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div><div class="book-toolbar"><a href="/hanshan/novel/${b.slug}/chapters/">返回目录</a></div></main>`);
}

// ---------- 站型 3：竹语书斋（GBK 编码 / GET / dl-dd 目录 / 正文以 br 分段） ----------
function bwPage(title, body) {
  return `<!doctype html><html><head><meta http-equiv="Content-Type" content="text/html; charset=gbk"><title>${esc(title)}</title></head><body>${body}</body></html>`;
}
function bwHome() {
  return bwPage('竹语书斋 - 古风阅读', `<div class="top"><div class="logo">竹语书斋</div><form action="/bamboo/s.php" method="get" accept-charset="gbk"><input type="text" name="searchkey" value="" placeholder="请输入书名"><input type="hidden" name="type" value="title"><input type="submit" value="搜索"></form></div><div class="main"><h1>竹语书斋</h1><ul class="home-books">${all.map((b) => `<li><a href="/bamboo/book/${b.slug}/">${esc(b.title)}</a><span>${esc(b.author)}</span></li>`).join('')}</ul><p>小试自建 GBK 编码测试站。</p></div><div class="footer">仅供离线回归</div>`);
}
function bwSearch(keyword) {
  const books = fixtureSearch(keyword);
  return bwPage(`搜索结果 - 竹语书斋`, `<div class="top"><a href="/bamboo/">竹语书斋</a></div><div class="main"><h2>搜索“${esc(keyword)}”找到 ${books.length} 条</h2>${books.length ? `<ul class="booklist">${books.map((b) => `<li class="bookitem"><a href="/bamboo/book/${b.slug}/">${esc(b.title)}</a><span class="author">${esc(b.author)}</span><span class="category">${esc(b.kind)}</span></li>`).join('')}</ul>` : '<div class="empty">没有找到相关书籍</div>'}</div>`);
}
function bwDetail(b) {
  return bwPage(`${b.title} - 竹语书斋`, `<div class="top"><a href="/bamboo/">竹语书斋</a></div><div class="detail"><h1>${esc(b.title)}</h1><p class="author-line">作者：<span class="author">${esc(b.author)}</span></p><p>类别：<span class="category">${esc(b.kind)}</span></p><div class="intro">${esc(b.intro)}</div><img class="book-cover" src="/assets/cover.svg" data-original="/assets/cover.svg"><p><a class="mulu-link" href="/bamboo/book/${b.slug}/list/">章节目录</a></p></div>`);
}
function bwToc(b) {
  return bwPage(`${b.title}目录 - 竹语书斋`, `<div class="top"><a href="/bamboo/">竹语书斋</a></div><div class="main"><h1>${esc(b.title)}</h1><dl class="catalog"><dt>正文</dt>${b.chapters.map((c, i) => `<dd><a href="/bamboo/book/${b.slug}/chapter/${i + 1}.html">${esc(c.title)}</a></dd>`).join('')}</dl></div>`);
}
function bwChapter(b, n) {
  const c = b.chapters[n - 1];
  return bwPage(`${c.title} - ${b.title} - 竹语书斋`, `<div class="top"><a href="/bamboo/">竹语书斋</a></div><h1 class="book-title">${esc(c.title)}</h1><div id="content" class="content">${c.paragraphs.map((p) => esc(p)).join('<br><br>')}</div><div class="page-nav"><a href="/bamboo/book/${b.slug}/list/">目录</a></div>`);
}

// ---------- 站型 4：莲池文集（og:novel 元数据详情 / section 正文 / toc-entry） ----------
function loHome() {
  return page('莲池文集 | 公版阅读', `<header class="site-header"><a class="brand" href="/lotus/">莲池文集</a><form action="/lotus/search/" method="get"><input type="text" name="q" placeholder="输入书名开始搜索"><button type="submit">查找</button></form><nav class="navigation"><a href="/lotus/">首页</a><a href="/lotus/">书库</a></nav></header><main><h1>莲池文集</h1><p>一个为测试自动识别而搭建的公版阅读样式示例站。</p><section class="latest-books"><div class="book-card"><div class="title-wrap"><a href="/lotus/books/songfeng/">松风记</a></div><p class="author">林岚</p></div><div class="book-card"><div class="title-wrap"><a href="/lotus/books/songfeng-bielu/">松风别录</a></div><p class="author">苏禾</p></div><div class="book-card"><div class="title-wrap"><a href="/lotus/books/songfeng-yehua/">松风夜话</a></div><p class="author">顾北</p></div></section></main><footer class="site-footer">测试站 · 原创示例</footer>`);
}
function loSearch(keyword) {
  const books = fixtureSearch(keyword);
  return page(`搜索 ${keyword} | 莲池文集`, `<header class="site-header"><a class="brand" href="/lotus/">莲池文集</a></header><main><h1>搜索结果</h1><p>关于“${esc(keyword)}”，共 ${books.length} 条结果。</p>${books.length ? `<div class="result-list">${books.map((b) => `<article class="result-item"><div class="title-wrap"><a href="/lotus/books/${b.slug}/"><span class="title">${esc(b.title)}</span></a></div><p class="meta">作者：<span class="author">${esc(b.author)}</span><span class="genre">${esc(b.kind)}</span></p><p class="desc">${esc(b.intro)}</p><img class="cover-image" src="/assets/cover.svg" alt=""></article>`).join('')}</div>` : '<p>无结果</p>'}</main>`);
}
function loDetail(b) {
  const metas = `<meta property="og:novel:book_name" content="${esc(b.title)}"><meta property="og:novel:author" content="${esc(b.author)}"><meta name="description" content="${esc(b.intro)}"><meta property="og:image" content="/assets/cover.svg">`;
  return page(`${b.title} | 莲池文集`, `<main><div class="page"><p class="back"><a href="/lotus/">返回书库</a></p><p class="meta-line">作者：${esc(b.author)}</p><p class="book-summary">${esc(b.intro)}</p><a rel="contents" class="toc-entry" href="/lotus/books/${b.slug}/toc/">目录</a></div></main>`, metas);
}
function loToc(b) {
  return page(`${b.title}目录 | 莲池文集`, `<main><h1>${esc(b.title)}</h1><div class="toc-list">${b.chapters.map((c, i) => `<div class="toc-entry"><a href="/lotus/books/${b.slug}/read/${i + 1}/">第${i + 1}章 ${esc(c.title.replace(/^第[^\s]+\s/, ''))}</a></div>`).join('')}</div></main>`);
}
function loChapter(b, n) {
  const c = b.chapters[n - 1];
  const cleanTitle = c.title.replace(/^第[^\s]+\s/, '');
  return page(`${c.title} | 莲池文集`, `<main><h1>${esc(c.title)}</h1><section class="reader-body">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</section></main>`);
}

// ---------- 站型 5：梅溪书院（倒序目录 / 懒加载封面 / 搜索 name=wd） ----------
function pmHome() {
  return page('梅溪书院 - 阅读示例站', `<header class="site-header"><div class="logo">梅溪书院</div><form class="search" action="/plum/results" method="get" role="search"><input type="text" name="wd" placeholder="搜书，输入书名"><button type="submit">找书</button></form></header><main><h1>梅溪书院</h1><p>小试自建站，示例内容均为原创。</p><div class="recommend-list">${all.map((b) => `<div class="recommend-item"><a class="title" href="/plum/novel/${b.slug}">${esc(b.title)}</a><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main><footer class="site-footer">梅溪书院 · 测试数据</footer>`);
}
function pmSearch(keyword) {
  const books = fixtureSearch(keyword).map((b) => b);
  return page(`搜索结果 - 梅溪书院`, `<header class="site-header"><a href="/plum/">梅溪书院</a></header><main><h2>“${esc(keyword)}”的搜索结果</h2>${books.length ? `<ul class="result-list">${books.map((b) => `<li class="result-item"><img class="lazy-cover" src="/assets/blank.gif" data-original="/assets/cover.svg" alt=""><a class="title" href="/plum/novel/${b.slug}">${esc(b.title)}</a><span class="author">${esc(b.author)}</span><p class="summary">${esc(b.intro)}</p></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main><footer class="site-footer">共 ${books.length} 条</footer>`);
}
function pmDetail(b) {
  return page(`${b.title} - 梅溪书院`, `<main><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="summary">${esc(b.intro)}</div><p><a class="mulu" href="/plum/novel/${b.slug}/toc">查看全部章节</a></p></main>`, `<meta property="og:title" content="${esc(b.title)}">`);
}
function pmToc(b) {
  // 页面显示顺序：最新章节在前，第一章在最后
  const reversed = [...b.chapters].reverse();
  return page(`${b.title}目录 - 梅溪书院`, `<main><h1>${esc(b.title)}</h1><ul id="catalog" class="catalog-list">${reversed.map((c) => { const n = b.chapters.indexOf(c) + 1; return `<li><a href="/plum/novel/${b.slug}/chapter-${n}">${esc(c.title)}</a></li>`; }).join('')}</ul></main>`);
}
function pmChapter(b, n) {
  const c = b.chapters[n - 1];
  return page(`${c.title} - 梅溪书院`, `<main><p class="book-name">${esc(b.title)}</p><h1>${esc(c.title)}</h1><div class="chapter-body">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></main>`);
}

// ---------- 站型 6：柳岸书屋（搜索结果是直接 anchor 项 / 详情页内含目录） ----------
function wwHome() {
  return page('柳岸书屋 - 原创测试站', `<header class="site-header"><b>柳岸书屋</b><form action="/willow/find" method="get"><input name="key" placeholder="搜索书名"><button type="submit">搜索</button></form></header><main><h1>柳岸书屋</h1><p>自建测试站。以下链接同时也是搜索关键词来源。</p><div class="shelf">${all.map((b) => `<a class="book" href="/willow/show/${b.slug}.html"><span class="book-title">${esc(b.title)}</span><em class="author">${esc(b.author)}</em></a>`).join('')}</div></main>`);
}
function wwSearch(keyword) {
  const books = fixtureSearch(keyword);
  return page(`搜索 - 柳岸书屋`, `<main><h1>搜索结果</h1>${books.length ? `<div class="book-list">${books.map((b) => `<a class="book" href="/willow/show/${b.slug}.html"><span class="book-title">${esc(b.title)}</span><em class="author">${esc(b.author)}</em></a>`).join('')}</div>` : '<p>没有找到书籍</p>'}</main>`);
}
function wwDetail(b) {
  return page(`${b.title} - 柳岸书屋`, `<header class="site-header"><a href="/willow/">柳岸书屋</a></header><main><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><div class="chapter-list">${b.chapters.map((c, i) => `<p class="chapter-row"><a href="/willow/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></p>`).join('')}</div></main>`);
}
function wwChapter(b, n) {
  const c = b.chapters[n - 1];
  return page(`${c.title} - 柳岸书屋`, `<header class="site-header"><a href="/willow/">柳岸书屋</a></header><main><h1>${esc(c.title)}</h1><div class="content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></main>`);
}

// ---------- 反例站型 ----------
function simpleHome(name, formHtml, prefix) {
  return page(`${name}`, `<header class="site-header"><div class="brand">${esc(name)}</div>${formHtml}</header><main><h1>${esc(name)}</h1><p>这是小试的合规反例测试页面。</p><div class="book-list">${all.map((b) => `<div class="book-item"><a href="/${prefix}/show/${b.slug}.html">${esc(b.title)}</a><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`);
}
function simpleDetail(name, b, prefix) {
  return page(`${b.title} - ${name}`, `<main><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><a class="toc-link" href="/${prefix}/toc/${b.slug}/">查看目录</a></main>`);
}
function simpleToc(name, b, prefix) {
  return page(`${b.title}目录 - ${name}`, `<main><h1>${esc(b.title)}</h1><ul class="chapter-list">${b.chapters.map((c, i) => `<li><a href="/${prefix}/read/${b.slug}/${i + 1}">${esc(c.title)}</a></li>`).join('')}</ul></main>`);
}

async function handle(req, res, robotsText) {
  const url = new URL(req.url, 'http://fixture.local');
  const parts = url.pathname.split('/').filter(Boolean);
  const site = parts[0];
  const send = (html, charset = 'utf-8', status = 200) => {
    const buf = charset === 'gbk' ? iconv.encode(html, 'gbk') : Buffer.from(html, 'utf8');
    res.writeHead(status, { 'Content-Type': `text/html; charset=${charset}`, 'Cache-Control': 'no-store' });
    res.end(buf);
  };
  const notFound = () => {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('fixture not found');
  };
  if (url.pathname === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(robotsText);
    return;
  }
  if (url.pathname === '/') {
    send(page('小试离线测试站', `<main><h1>书源小助手 · 离线测试站</h1>${['qingfeng', 'hanshan', 'bamboo', 'lotus', 'plum', 'willow'].map((x) => `<p><a href="/${x}/">${x}</a></p>`).join('')}</main>`));
    return;
  }
  if (parts[1] === 'show' && parts[2] && site === 'nosearch') {
    const slug = parts[2].replace(/\.html$/, '');
    const b = findFixtureBook(slug);
    if (!b) return notFound();
    return send(simpleDetail('无搜索站', b, 'nosearch'));
  }
  if (site === 'qingfeng') {
    if (parts.length === 1) return send(qfHome());
    if (parts[1] === 'search') return send(qfSearch(queryFor(req).keyword || ''));
    if (parts[1] === 'book') {
      const b = findFixtureBook(parts[2]);
      if (!b) return notFound();
      if (parts.length === 3) return send(qfDetail(b));
      if (parts[3] === 'catalog') return send(qfToc(b));
      const m = /^chapter-(\d+)$/.exec(parts[3] || '');
      if (m && b.chapters[Number(m[1]) - 1]) return send(qfChapter(b, Number(m[1])));
    }
  }
  if (site === 'hanshan') {
    if (parts.length === 1) return send(hsHome());
    if (parts[1] === 'search') {
      const body = await bodyFor(req);
      const q = req.method === 'POST' ? fromFormBody(body).get('kw') || '' : queryFor(req).kw || '';
      return send(hsSearch(q));
    }
    if (parts[1] === 'novel') {
      const b = findFixtureBook(parts[2]);
      if (!b) return notFound();
      if (parts.length === 3) return send(hsDetail(b));
      if (parts[3] === 'chapters') return send(hsToc(b));
      const m = /^chapter\/(\d+)\.html$/.exec(parts.slice(3).join('/'));
      if (m && b.chapters[Number(m[1]) - 1]) return send(hsChapter(b, Number(m[1])));
    }
  }
  if (site === 'bamboo') {
    if (parts.length === 1) return send(bwHome(), 'gbk');
    if (parts[1] === 's.php') {
      const q = queryFor(req, 'gbk');
      return send(bwSearch(q.searchkey || ''), 'gbk');
    }
    if (parts[1] === 'book') {
      const b = findFixtureBook(parts[2]);
      if (!b) return notFound();
      if (parts.length === 3) return send(bwDetail(b), 'gbk');
      if (parts[3] === 'list') return send(bwToc(b), 'gbk');
      const m = /^chapter\/(\d+)\.html$/.exec(parts.slice(3).join('/'));
      if (m && b.chapters[Number(m[1]) - 1]) return send(bwChapter(b, Number(m[1])), 'gbk');
    }
  }
  if (site === 'lotus') {
    if (parts.length === 1) return send(loHome());
    if (parts[1] === 'search') return send(loSearch(queryFor(req).q || ''));
    if (parts[1] === 'books') {
      const b = findFixtureBook(parts[2]);
      if (!b) return notFound();
      if (parts.length === 3) return send(loDetail(b));
      if (parts[3] === 'toc') return send(loToc(b));
      if (parts[3] === 'read' && b.chapters[Number(parts[4]) - 1]) return send(loChapter(b, Number(parts[4])));
    }
  }
  if (site === 'plum') {
    if (parts.length === 1) return send(pmHome());
    if (parts[1] === 'results') return send(pmSearch(queryFor(req).wd || ''));
    if (parts[1] === 'novel') {
      const b = findFixtureBook(parts[2]);
      if (!b) return notFound();
      if (parts.length === 3) return send(pmDetail(b));
      if (parts[3] === 'toc') return send(pmToc(b));
      const m = /^chapter-(\d+)$/.exec(parts[3] || '');
      if (m && b.chapters[Number(m[1]) - 1]) return send(pmChapter(b, Number(m[1])));
    }
  }
  if (site === 'willow') {
    if (parts.length === 1) return send(wwHome());
    if (parts[1] === 'find') return send(wwSearch(queryFor(req).key || ''));
    if (parts[1] === 'show') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (b) return send(wwDetail(b));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      if (b && m && b.chapters[Number(m[1]) - 1]) return send(wwChapter(b, Number(m[1])));
    }
  }
  if (site === 'nosearch' && parts.length === 1) {
    return send(page('没有搜索的示例站', `<header class="site-header"><a href="/nosearch/">无搜索站</a></header><main><h1>无搜索站</h1><p>本反例首页故意不放站内搜索框或搜索链接。</p><div class="book-list">${all.map((b) => `<div class="book-item"><a href="/nosearch/show/${b.slug}.html">${esc(b.title)}</a></div>`).join('')}</div></main>`));
  }
  if (site === 'jssearch') {
    if (parts.length === 1) return send(simpleHome('脚本搜索站', '<form action="/jssearch/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form>', 'jssearch'));
    if (parts[1] === 'search') return send(page('搜索 - 脚本搜索站', `<main><h1>搜索结果</h1><div id="app"><p>正在加载搜索结果，请稍候…</p></div><script>/* 客户端脚本站点：首版不执行脚本 */ document.querySelector('#app').textContent = '';</script></main>`));
  }
  if (site === 'login') {
    if (parts.length === 1) return send(simpleHome('需登录站', '<form action="/login/do" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form>', 'login'));
    if (parts[1] === 'do') return send(page('请登录 - 需登录站', `<main><div class="login-tip"><h1>请登录后使用搜索功能</h1><p>本反例模拟需要登录才能看到结果，工具不会自动登录、填表或绕过访问控制。</p></div></main>`));
  }
  if (site === 'jspage') {
    if (parts.length === 1) return send(page('脚本正文站', `<header class="site-header"><form action="/jspage/find" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form></header><main><h1>脚本正文站</h1><div class="book-list">${all.map((b) => `<div class="book-item"><a href="/jspage/show/${b.slug}.html">${esc(b.title)}</a></div>`).join('')}</div></main>`));
    if (parts[1] === 'find') {
      const books = fixtureSearch(queryFor(req).keyword || '');
      return send(page('搜索 - 脚本正文站', `<main><h1>搜索结果</h1><ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><a href="/jspage/show/${b.slug}.html">${esc(b.title)}</a></li>`).join('')}</ul></main>`));
    }
    if (parts[1] === 'show') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (b) return send(simpleDetail('脚本正文站', b, 'jspage'));
    }
    if (parts[1] === 'toc') {
      const b = findFixtureBook(parts[2]);
      if (b) return send(simpleToc('脚本正文站', b, 'jspage'));
    }
    if (parts[1] === 'read') {
      return send(page('正在加载正文 - 脚本正文站', `<main><h1>正在加载正文</h1><div id="app"><p>页面正在加载…</p></div><script>/* 反例：首版不执行脚本来绕过动态渲染 */</script></main>`));
    }
  }
  if (site === 'single') {
    if (parts.length === 1) return send(simpleHome('单结果站', '<form action="/single/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form>', 'single'));
    if (parts[1] === 'search') {
      const b = fixtureBooks[0];
      return send(page('搜索 - 单结果站', `<main><h1>搜索结果</h1><ul class="search-result-list"><li class="search-result-item"><a href="/single/show/${b.slug}.html">${esc(b.title)}</a></li></ul></main>`));
    }
    if (parts[1] === 'show') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (b) return send(simpleDetail('单结果站', b, 'single'));
    }
  }
  if (site === 'blocked') {
    if (parts.length === 1) return send(simpleHome('robots 禁止搜索的测试站', '<form action="/blocked/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form>', 'blocked'));
    if (parts[1] === 'search') return send(qfSearch(queryFor(req).keyword || ''));
    if (parts[1] === 'show') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (b) return send(simpleDetail('robots 禁止搜索的测试站', b, 'blocked'));
    }
  }
  // 站型 7（仅测试）：第一个自动关键词只命中“单篇碎页”，换下一个关键词才命中整本书。
  // 用来防止生成器在第一个能搜出结果的词上停住、不按验证结果重试。
  if (site === 'retry') {
    if (parts.length === 1) {
      return send(page('回退测试站 - 山海小筑', `<header class="site-header"><b>山海小筑</b><form action="/retry/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form></header><main><h1>山海小筑</h1><p>用于验证多关键词回退的原创测试站。</p><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/retry/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      if (keyword === '松风记') {
        return send(page('搜索：松风记 - 山海小筑', `<main><h1>搜索结果</h1><ul class="search-result-list"><li class="search-result-item"><h3><a href="/retry/fragment/songfeng.html">松风记</a></h3></li><li class="search-result-item"><h3><a href="/retry/fragment/songfeng-2.html">松风记 其二</a></h3></li></ul></main>`));
      }
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 山海小筑`, `<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/retry/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'fragment' && parts[2]) {
      const heading = parts[2].startsWith('songfeng-2') ? '松风记 其二' : '松风记';
      return send(page(`${heading} - 山海小筑`, `<main><h1>${heading}</h1><p>这是一篇没有章节列表的单篇碎页，不应该被当作整本书生成成功。</p><div class="article-content"><p>山风吹过松林，远处传来清脆的钟声，旅人停下脚步望了望暮色。</p><p>这一段只是测试用的短篇文字，不属于任何一章。</p></div></main>`));
    }
    if (parts[1] === 'book') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      return send(page(`${b.title} - 山海小筑`, `<main><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><div class="chapter-list">${b.chapters.map((c, i) => `<div class="chapter-row"><a href="/retry/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      if (b && m && b.chapters[Number(m[1]) - 1]) {
        const c = b.chapters[Number(m[1]) - 1];
        return send(page(`${c.title} - 山海小筑`, `<main><h1>${esc(c.title)}</h1><div class="chapter-content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></main>`));
      }
    }
  }
  // 站型 8（仅测试）：详情页把很多“最近更新”的其它小说链接排在真正章节目录前面；
  // 真正的正文目录只有 4 章。旧逻辑会因数量优势误选更新列表；目录规则必须选正文目录。
  if (site === 'tocguard') {
    if (parts.length === 1) {
      return send(page('目录守卫测试站 - 原创示例', `<header class="site-header"><b>目录守卫测试站</b><form action="/tocguard/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form></header><main><h1>目录守卫测试站</h1><p>用来验证不会把全站的“最近更新”当成某本书的章节目录。</p><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/tocguard/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 目录守卫测试站`, `<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/tocguard/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'book') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      const recent = Array.from({ length: 24 }, (_, i) => {
        const other = all[(all.indexOf(b) + i) % all.length];
        return `<li><a href="/tocguard/book/${other.slug}.html?from=recent-${i}">${esc(other.title)}</a><span class="update-time">刚刚更新</span></li>`;
      }).join('');
      return send(page(`${b.title} - 目录守卫测试站`, `<main><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><section class="recent-updates"><h2>最近更新</h2><p>全站最近有更新的小说，不是当前书的章节目录。</p><ul class="update-list">${recent}</ul></section><section class="book-catalog"><h2>正文目录</h2><div class="chapter-list">${b.chapters.map((c, i) => `<div class="chapter-row"><a href="/tocguard/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div></section></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      if (b && m && b.chapters[Number(m[1]) - 1]) {
        const c = b.chapters[Number(m[1]) - 1];
        return send(page(`${c.title} - 目录守卫测试站`, `<main><h1>${esc(c.title)}</h1><div class="chapter-content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></main>`));
      }
    }
  }
  // 站型 9（仅测试）：详情页的全局导航/面包屑里有“全部小说”（指向全站列表页），
  // 真正的章节目录要通过“章节选择”链接进入。旧 findTocLink 会把“全部小说”误当目录入口。
  if (site === 'toclink') {
    const head = `<header class="site-header"><div class="brand">导航误链测试站</div><form action="/toclink/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form><nav class="site-nav"><a href="/toclink/">首页</a><a href="/toclink/list/" class="catalog-link">全部小说</a><a href="/toclink/rank/">排行榜</a></nav></header>`;
    if (parts.length === 1) {
      return send(page('导航误链测试站 - 原创示例', `${head}<main><nav class="breadcrumb"><a href="/toclink/">首页</a> &gt; <a href="/toclink/all/">全部小说</a></nav><h1>导航误链测试站</h1><p>用来验证详情页上的“全部小说”导航不会被误认为章节目录入口。</p><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/toclink/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'all' || parts[1] === 'list') {
      return send(page('全部小说 - 导航误链测试站', `${head}<main><nav class="breadcrumb"><a href="/toclink/">首页</a> &gt; 全部小说</nav><h1>全部小说</h1><ul class="all-books-list">${all.map((b) => `<li><a href="/toclink/book/${b.slug}.html">${esc(b.title)}</a></li>`).join('')}</ul></main>`));
    }
    if (parts[1] === 'rank') {
      return send(page('排行榜 - 导航误链测试站', `${head}<main><h1>排行榜</h1><p>这里没有章节列表。</p></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 导航误链测试站`, `${head}<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/toclink/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'book') {
      const sub = parts.slice(2);
      const slug = (sub[0] || '').replace(/\.html$/, '');
      const b = findFixtureBook(slug);
      if (!b) return notFound();
      if (sub[1] === 'chapters') return send(page(`${b.title} 章节选择 - 导航误链测试站`, `${head}<main><h1>${esc(b.title)} · 章节选择</h1><div class="chapter-list">${b.chapters.map((c, i) => `<div class="chapter-row"><a href="/toclink/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div></main>`));
      return send(page(`${b.title} - 导航误链测试站`, `${head}<main><nav class="breadcrumb"><a href="/toclink/">首页</a> &gt; <a href="/toclink/list/" class="catalog-link">全部小说</a> &gt; ${esc(b.title)}</nav><h1 class="book-name">${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><div class="book-actions"><a class="btn-read" href="/toclink/read/${b.slug}/1.html">开始阅读</a><a class="btn-chapter-select" href="/toclink/book/${b.slug}.html/chapters">章节选择</a></div></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      if (b && m && b.chapters[Number(m[1]) - 1]) {
        const c = b.chapters[Number(m[1]) - 1];
        return send(page(`${c.title} - 导航误链测试站`, `${head}<main><h1>${esc(c.title)}</h1><div class="chapter-content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></main>`));
      }
    }
  }
  // 站型 10（仅测试）：目录 120 章分 3 页（每页 50/50/20），每章正文分 2 页。
  // 用来验证会生成 ruleToc.nextTocUrl / ruleContent.nextContentUrl，且本地验收真的翻到最后一页并合并。
  if (site === 'paged') {
    const pageSize = 50;
    const chapterCount = 120;
    const head = `<header class="site-header"><a class="brand" href="/paged/">分页测试站</a><form action="/paged/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form><nav class="site-nav"><a href="/paged/">首页</a><a href="/paged/list/" class="catalog-link">全部小说</a></nav></header>`;
    const chapterTitle = (b, n) => `第${n}章 ${b.title.slice(0, 2)}旧事之${n}`;
    const chapterParagraphs = (b, n, pageNo) => pageNo === 1
      ? [
        `《${b.title}》第${n}章的第一页。${b.author}在旧纸页上写下一行小字，又轻轻合上了书。屋外的风穿过松林，带来潮湿的泥土气息，石阶上的青苔被雨水洗得发亮。`,
        `远处的钟声敲了三下。${n}这个数字被墨笔圈在页角，像是在提醒来读的人：后面还有一段尚未说完的故事，需要再翻一页才能看见。`,
      ]
      : [
        `翻到《${b.title}》第${n}章的第二页，纸面边角已经微微卷起。书里的人物沿着溪岸慢慢走远，留下一串深浅不一的脚印，脚步声渐渐融进了晚风。`,
        `天色暗了下来，灯火从窗纸后透出来。${n}号页码被灯影照得发黄，但故事到最后一页才舍得合上；这是第二章的结尾，也是下一页故事的开始。`,
      ];
    if (parts.length === 1) {
      return send(page('分页测试站 - 原创示例', `${head}<main><h1>分页测试站</h1><p>本站用 120 章目录和 2 页正文验证分页书源规则；全部为原创测试文字。</p><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/paged/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'list') {
      return send(page('全部小说 - 分页测试站', `${head}<main><h1>全部小说</h1><ul class="all-books-list">${all.map((b) => `<li><a href="/paged/book/${b.slug}.html">${esc(b.title)}</a></li>`).join('')}</ul></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 分页测试站`, `${head}<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/paged/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'book') {
      const rest = parts.slice(2);
      const b = findFixtureBook((rest[0] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      if (rest[1] === 'chapters') {
        let pageNo = 1;
        if (rest[2]) {
          const pm = /^page-(\d+)\.html$/.exec(rest[2]);
          pageNo = pm ? Number(pm[1]) : 0;
        }
        const totalPages = Math.ceil(chapterCount / pageSize);
        if (pageNo < 1 || pageNo > totalPages) return notFound();
        const start = (pageNo - 1) * pageSize + 1;
        const end = Math.min(pageNo * pageSize, chapterCount);
        const items = Array.from({ length: end - start + 1 }, (_, i) => {
          const n = start + i;
          return `<div class="chapter-row"><a href="/paged/read/${b.slug}/${n}.html">${esc(chapterTitle(b, n))}</a></div>`;
        }).join('');
        const prevHref = pageNo === 2 ? `/paged/book/${b.slug}/chapters/` : `/paged/book/${b.slug}/chapters/page-${pageNo - 1}.html`;
        const pager = `<div class="pagination">${pageNo > 1 ? `<a class="prev-page" href="${prevHref}">上一页</a>` : ''}<span class="current-page">${pageNo}</span>${pageNo < totalPages ? `<a class="next-page" href="/paged/book/${b.slug}/chapters/page-${pageNo + 1}.html#chapter-list">下一页</a>` : ''}</div>`;
        // 页面里故意有一个“书友评论”的独立分页器；旧版分页探测把全页/祖先后代里的第一个“下一页”当成目录下一页，
        // 会跟随评论分页并导致整个目录候选被拒。新逻辑必须跳过评论噪声，只跟随紧邻目录的 .pagination。
        const comments = `<section class="comments-widget"><h3>书友评论</h3><div class="comments-pager"><span class="current-page">1</span><a class="next-page" href="/paged/comments/page-2.html">下一页</a></div></section>`;
        return send(page(`${b.title} 章节目录 第${pageNo}页 - 分页测试站`, `${head}<main><h1>${esc(b.title)} · 章节目录</h1><p>全部共 ${chapterCount} 章，每页 ${pageSize} 章。</p>${comments}<h2>正文目录</h2><div class="chapter-list">${items}</div>${pager}</main>`));
      }
      return send(page(`${b.title} - 分页测试站`, `${head}<main><h1 class="book-name">${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><div class="book-actions"><a class="btn-chapter-select" href="/paged/book/${b.slug}/chapters/">章节选择</a></div></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)(?:_(\d+))?\.html$/.exec(parts[3] || '');
      const n = m ? Number(m[1]) : 0;
      const pageNo = m && m[2] ? Number(m[2]) : 1;
      if (!b || n < 1 || n > chapterCount || ![1, 2].includes(pageNo)) return notFound();
      const title = chapterTitle(b, n);
      const paras = chapterParagraphs(b, n, pageNo).map((t) => `<p>${esc(t)}</p>`).join('');
      const pager = `<div class="chapter-pager">${pageNo === 2 ? `<a class="prev-page" href="/paged/read/${b.slug}/${n}.html">上一页</a>` : ''}${pageNo === 1 ? `<a class="next-page" href="/paged/read/${b.slug}/${n}_2.html#reading">下一页</a>` : '<span class="next-page disabled">下一页</span>'}</div>`;
      const nextChapter = n < chapterCount ? `<a class="next-chapter" href="/paged/read/${b.slug}/${n + 1}.html">下一章</a>` : '';
      return send(page(`${title} 第${pageNo}页 - 分页测试站`, `${head}<main><article id="chapter-content" class="chapter-content"><h1>${esc(title)}</h1><div class="chapter-text">${paras}</div>${pager}</article><nav class="chapter-nav"><a href="/paged/book/${b.slug}/chapters/">目录</a> ${nextChapter}</nav></main>`));
    }
  }
  // 站型 11（仅测试）：目录有“下一页”，但第 2 页只是把第 1 页的 4 章原样返回（重复页）；
  // 用于确认错误归属在目录阶段，且错误文案给出真实 URL/原因（不能再误报成“没有找到正文规则/需要登录”）。
  if (site === 'badpager') {
    const head = '<header class="site-header"><a class="brand" href="/badpager/">坏分页测试站</a></header>';
    if (parts.length === 1) {
      return send(page('坏分页测试站 - 原创示例', `${head}<main><h1>坏分页测试站</h1><form action="/badpager/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/badpager/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 坏分页测试站`, `${head}<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/badpager/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'book') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      if (parts[3] === 'chapters') {
        if (parts[4]) return send(page(`${b.title} 目录 第2页（重复页）- 坏分页测试站`, `${head}<main><h1>${esc(b.title)} · 章节目录</h1><div class="chapter-list">${b.chapters.map((c, i) => `<div class="chapter-row"><a href="/badpager/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div></main>`));
        return send(page(`${b.title} 目录 - 坏分页测试站`, `${head}<main><h1>${esc(b.title)} · 章节目录</h1><div class="chapter-list">${b.chapters.map((c, i) => `<div class="chapter-row"><a href="/badpager/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div><div class="pagination"><a class="next-page" href="/badpager/book/${b.slug}/chapters/page-2.html">下一页</a></div></main>`));
      }
      return send(page(`${b.title} - 坏分页测试站`, `${head}<main><h1 class="book-name">${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><a class="btn-chapter-select" href="/badpager/book/${b.slug}/chapters/">章节选择</a></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      if (b && m && b.chapters[Number(m[1]) - 1]) {
        const c = b.chapters[Number(m[1]) - 1];
        return send(page(`${c.title} - 坏分页测试站`, `${head}<main><h1>${esc(c.title)}</h1><div class="chapter-content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></main>`));
      }
    }
  }
  // 站型 12（仅测试）：长目录 21 页 × 每页 10 章 = 210 章，正文单页。
  // 0.1.8 的 12 页上限会在这里误报“目录超过 12 页”；0.1.9 必须翻完 21 页、210 章全部合并并通过验收。
  if (site === 'longtoc') {
    const pageSize = 10;
    const totalPages = 21;
    const chapterCount = totalPages * pageSize;
    const head = '<header class="site-header"><a class="brand" href="/longtoc/">长目录测试站</a></header>';
    const chapterTitle = (b, n) => `第${n}章 ${b.title.slice(0, 2)}长卷之${n}`;
    const chapterParagraphs = (b, n) => [
      `《${b.title}》第${n}章。清晨的雾还没散，${b.author}推开木门，沿着青石小路慢慢走向渡口。风里有松脂和潮水的气味，船桨轻轻碰着岸边，发出一声一声清脆的回响。`,
      `远处的山影一层叠着一层，像没有翻完的书页。第${n}章的故事才刚刚开始，同行的人把旧地图折好收进衣襟，说前面的路要一页一页地走，不能着急，也不能漏掉任何一处风景。`,
    ];
    if (parts.length === 1) {
      return send(page('长目录测试站 - 原创示例', `${head}<main><h1>长目录测试站</h1><form action="/longtoc/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/longtoc/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 长目录测试站`, `${head}<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/longtoc/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'book') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      if (parts[3] === 'chapters') {
        let pageNo = 1;
        if (parts[4]) {
          const pm = /^page-(\d+)\.html$/.exec(parts[4]);
          pageNo = pm ? Number(pm[1]) : 0;
        }
        if (pageNo < 1 || pageNo > totalPages) return notFound();
        const start = (pageNo - 1) * pageSize + 1;
        const items = Array.from({ length: pageSize }, (_, i) => {
          const n = start + i;
          return `<div class="chapter-row"><a href="/longtoc/read/${b.slug}/${n}.html">${esc(chapterTitle(b, n))}</a></div>`;
        }).join('');
        const prevHref = pageNo === 2 ? `/longtoc/book/${b.slug}/chapters/` : `/longtoc/book/${b.slug}/chapters/page-${pageNo - 1}.html`;
        const pager = `<div class="pagination">${pageNo > 1 ? `<a class="prev-page" href="${prevHref}">上一页</a>` : ''}<span class="current-page">${pageNo}</span>${pageNo < totalPages ? `<a class="next-page" href="/longtoc/book/${b.slug}/chapters/page-${pageNo + 1}.html">下一页</a>` : '<span class="next disabled">下一页</span>'}</div>`;
        return send(page(`${b.title} 章节目录 第${pageNo}页 - 长目录测试站`, `${head}<main><h1>${esc(b.title)} · 章节目录</h1><p>共 ${chapterCount} 章，每页 ${pageSize} 章，共 ${totalPages} 页。</p><h2>正文目录</h2><div class="chapter-list">${items}</div>${pager}</main>`));
      }
      return send(page(`${b.title} - 长目录测试站`, `${head}<main><h1 class="book-name">${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><a class="btn-chapter-select" href="/longtoc/book/${b.slug}/chapters/">章节选择</a></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      const n = m ? Number(m[1]) : 0;
      if (!b || n < 1 || n > chapterCount) return notFound();
      const title = chapterTitle(b, n);
      return send(page(`${title} - 长目录测试站`, `${head}<main><article class="chapter-content"><h1>${esc(title)}</h1>${chapterParagraphs(b, n).map((p) => `<p>${esc(p)}</p>`).join('')}</article><nav class="chapter-nav"><a href="/longtoc/book/${b.slug}/chapters/">目录</a></nav></main>`));
    }
  }
  // 站型 13（仅测试）：正文被包在带页首图标/书名/章节标题、导航和整块评论区的阅读卡片里；
  // 真正干净的正文只有内层 #article-body。正文规则必须选内层，不能把 Wrapper 的页首/页尾噪声一起抓进来。
  if (site === 'noisy') {
    const head = '<header class="site-header"><a class="brand" href="/noisy/">噪声正文测试站</a></header>';
    if (parts.length === 1) {
      return send(page('噪声正文测试站 - 原创示例', `${head}<main><h1>噪声正文测试站</h1><form action="/noisy/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form><div class="book-list">${all.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/noisy/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      const books = fixtureSearch(keyword);
      return send(page(`搜索：${keyword} - 噪声正文测试站`, `${head}<main><h1>搜索结果</h1>${books.length ? `<ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/noisy/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul>` : '<p>暂无结果</p>'}</main>`));
    }
    if (parts[1] === 'book') {
      const b = findFixtureBook((parts[2] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      if (parts[3] === 'chapters') {
        return send(page(`${b.title} 章节目录 - 噪声正文测试站`, `${head}<main><h1>${esc(b.title)} · 章节目录</h1><div class="chapter-list">${b.chapters.map((c, i) => `<div class="chapter-row"><a href="/noisy/read/${b.slug}/${i + 1}.html">${esc(c.title)}</a></div>`).join('')}</div></main>`));
      }
      return send(page(`${b.title} - 噪声正文测试站`, `${head}<main><h1 class="book-name">${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><a class="btn-chapter-select" href="/noisy/book/${b.slug}/chapters/">章节选择</a></main>`));
    }
    if (parts[1] === 'read') {
      const b = findFixtureBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      if (!b || !m || !b.chapters[Number(m[1]) - 1]) return notFound();
      const c = b.chapters[Number(m[1]) - 1];
      const body = `<main id="reading-shell" class="main-box chapter-box reader"><header class="chapter-head"><a class="cover-link" href="/noisy/book/${b.slug}.html"><img class="cover-icon" src="/assets/cover.svg" alt="cover"></a><div class="reader-tools"><a href="/noisy/">返回书页</a></div><h1 class="book-title">${esc(b.title)}</h1></header><article class="chapter-content-box"><h1>${esc(c.title)}</h1><div id="article-body" class="reading-content">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div></article><nav class="chapter-nav"><a href="/noisy/book/${b.slug}.html">返回目录</a></nav><section id="comments-block" class="reader-comments"><h2>读完这本书，留下你的感受</h2><p>分享阅读感受，有机会入选首页读者推荐。</p><p>发表评论需要启用浏览器 JavaScript。前往作品信息页查看评论。</p><p>评论将在这里加载，热门最新，写评论 / 推荐。</p></section></main>`;
      return send(page(`${c.title} - 噪声正文测试站`, body));
    }
  }
  // 站型 14（仅测试）：同一站点里既有单页目录的短书，也有多页目录的长书。
  // 搜索结果按“短书在前、长书在后”返回，验证抽到的两本书都只有一页目录；
  // 旧生成器只看验证书的目录，因此不会生成 nextTocUrl，导入后长书只能看到第一页。
  // 新生成器必须到同一站点的其它书里探测分页模板，再把 nextTocUrl 写进站点级书源。
  if (site === 'mixedpager') {
    const longBook = {
      slug: 'songfeng-changjuan',
      title: '松风长卷',
      author: '林岚',
      kind: '古典·长篇',
      intro: '雪后山门的长卷，写一位抄书人沿着旧驿道慢慢走完的九段路。所有文字均为原创测试示例。',
      chapters: Array.from({ length: 9 }, (_, i) => ({
        title: `第${i + 1}章 长卷之${i + 1}`,
        paragraphs: [
          `《松风长卷》第${i + 1}章。清晨的雾还没散，沈砚背着旧书箱沿青石小路走向渡口。风里有松脂和潮水的气味，船桨轻轻碰着岸边，发出一声一声清脆的回响。`,
          `远处的山影一层叠着一层，像没有翻完的书页。第${i + 1}段路还很长，同行的人把旧地图折好收进衣襟，说前面的路要一页一页地走，一处风景也不能漏掉。`,
        ],
      })),
    };
    const books = [...all, longBook];
    const findBook = (slug) => books.find((b) => b.slug === slug) || null;
    const pageSize = 4;
    const head = '<header class="site-header"><a class="brand" href="/mixedpager/">混合分页测试站</a></header>';
    const searchForm = '<form action="/mixedpager/search" method="get"><input name="keyword" placeholder="搜索书名"><button type="submit">搜索</button></form>';
    if (parts.length === 1) {
      return send(page('混合分页测试站 - 原创示例', `${head}<main><h1>混合分页测试站</h1>${searchForm}<p>本站同时收录短篇与长篇原创示例，用来验证“抽到的书是单页目录，站内其它书却分页”的情况。</p><div class="book-list">${books.map((b) => `<div class="book-item"><h3 class="book-title"><a href="/mixedpager/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></div>`).join('')}</div></main>`));
    }
    if (parts[1] === 'search') {
      const keyword = queryFor(req).keyword || '';
      // 任意关键词都按“短书在前”的固定顺序返回，确保自动抽检恰好落在单页目录的书上。
      return send(page(`搜索：${keyword} - 混合分页测试站`, `${head}<main><h1>搜索结果</h1><p>关于“${esc(keyword)}”，共 ${books.length} 本。</p><ul class="search-result-list">${books.map((b) => `<li class="search-result-item"><h3 class="book-title"><a href="/mixedpager/book/${b.slug}.html">${esc(b.title)}</a></h3><span class="author">${esc(b.author)}</span></li>`).join('')}</ul></main>`));
    }
    if (parts[1] === 'book') {
      const b = findBook((parts[2] || '').replace(/\.html$/, ''));
      if (!b) return notFound();
      if (parts[3] === 'chapters') {
        const totalPages = Math.ceil(b.chapters.length / pageSize);
        let pageNo = 1;
        if (parts[4]) {
          const pm = /^page-(\d+)\.html$/.exec(parts[4]);
          pageNo = pm ? Number(pm[1]) : 0;
        }
        if (pageNo < 1 || pageNo > totalPages) return notFound();
        const start = (pageNo - 1) * pageSize;
        const slice = b.chapters.slice(start, start + pageSize);
        const items = slice.map((c, i) => `<a href="/mixedpager/read/${b.slug}/${start + i + 1}.html" title="${esc(c.title)}"><span>${esc(c.title)}</span></a>`).join('');
        const prevHref = pageNo === 2 ? `/mixedpager/book/${b.slug}/chapters/` : `/mixedpager/book/${b.slug}/chapters/page-${pageNo - 1}.html`;
        // 与故障站点一致的布局：翻页条放在目录列表上方的标题区，类是 alice-index-pager；
        // 没有下一页时放一个 href="javascript:void(0);" 的 disabled-btn 占位，而不是真正可点的“下一页”。
        const pager = `<div class="alice-index-pager">${pageNo > 1 ? `<a class="index-container-btn" href="${prevHref}">上一页</a>` : '<a class="index-container-btn disabled-btn" href="javascript:void(0);">没有了</a>'}<span class="index-range">${start + 1} - ${start + slice.length}章</span>${pageNo < totalPages ? `<a class="index-container-btn" href="/mixedpager/book/${b.slug}/chapters/page-${pageNo + 1}.html">下一页</a>` : '<a class="index-container-btn disabled-btn" href="javascript:void(0);">没有了</a>'}</div>`;
        return send(page(`${b.title} 章节目录 第${pageNo}页 - 混合分页测试站`, `${head}<main><h1>${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span> · 共 ${b.chapters.length} 章</p><section class="alice-index-card alice-index-list-card"><div class="alice-index-title"><h2>章节目录</h2>${pager}</div><div class="alice-index-list">${items}</div></section></main>`));
      }
      return send(page(`${b.title} - 混合分页测试站`, `${head}<main><h1 class="book-name">${esc(b.title)}</h1><p>作者：<span class="author">${esc(b.author)}</span></p><div class="book-intro">${esc(b.intro)}</div><div class="book-actions"><a class="btn-chapter-select" href="/mixedpager/book/${b.slug}/chapters/">章节选择</a></div></main>`));
    }
    if (parts[1] === 'read') {
      const b = findBook(parts[2]);
      const m = /^(\d+)\.html$/.exec(parts[3] || '');
      const c = b && m ? b.chapters[Number(m[1]) - 1] : null;
      if (!c) return notFound();
      return send(page(`${c.title} - 混合分页测试站`, `${head}<main><h1>${esc(c.title)}</h1><div id="rtext">${c.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div><nav class="chapter-nav"><a href="/mixedpager/book/${b.slug}/chapters/">目录</a></nav></main>`));
    }
  }
  return notFound();
}

export async function startFixtureServer(options = {}) {
  const robotsText = options.robotsText ?? 'User-agent: *\nAllow: /\n';
  const server = http.createServer((req, res) => {
    handle(req, res, robotsText).catch((error) => {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('fixture error: ' + error.message);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
