import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dns from 'node:dns/promises';
import {
  Fetcher, isPrivateAddress, createPinnedLookup, normalizeResolvedAddress,
} from '../src/core/fetcher.mjs';
import { findSearchFormsOnPage } from '../src/core/discover.mjs';
import { analyzeBookInfo } from '../src/core/book.mjs';
import { loadHtml } from '../src/core/rules.mjs';
import { validateSchema } from '../src/core/validate.mjs';
import { containsRuleScriptSyntax, cssQuote } from '../src/core/util.mjs';

test('1.0.1 安全回归：IPv4 映射 IPv6 的十六进制/点分形式与保留网段都被识别为私有', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '169.254.169.254',
    '::', '::1', '::7f00:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe',
    'fe80::1', 'fd00::1', 'ff02::1', '2001::1', '2001:db8::1', '2002:7f00:1::',
    '64:ff9b::7f00:1', '3fff::1',
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '::ffff:8.8.8.8', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
  assert.deepEqual(normalizeResolvedAddress('::ffff:7f00:1', 6), { address: '127.0.0.1', family: 4 });
});

test('1.0.1 安全回归：正式模式拒绝映射 IPv6 URL，且不会向本机服务发出请求', async () => {
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body><h1>INTERNAL-LOCAL-SERVICE</h1></body></html>');
  });
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = srv.address().port;
    const f = new Fetcher({ allowPrivate: false, minDelayMs: 0, timeoutMs: 2000, respectRobots: false });
    for (const host of ['[::ffff:7f00:1]', '[::ffff:127.0.0.1]', '[::7f00:1]']) {
      await assert.rejects(
        () => f.getPage(`http://${host}:${port}/`),
        (error) => error.code === 'PRIVATE_ADDRESS',
        host,
      );
    }
    assert.equal(hits, 0, '被拒绝的映射地址不应实际连到本机 HTTP 服务');
    assert.deepEqual(await f.assertAllowedUrl('https://8.8.8.8/'), [{ address: '8.8.8.8', family: 4 }]);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('1.0.1 安全回归：连接只使用已校验的固定地址，不再解析被重绑定的域名', async () => {
  const originalLookup = dns.lookup;
  let lookupCalls = 0;
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body><h1>PINNED_OK</h1></body></html>');
  });
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  const port = srv.address().port;
  try {
    // 这个域名不存在于 DNS；只有连接阶段真正复用校验结果时才能访问到本机 fixture。
    dns.lookup = async (hostname, options) => {
      lookupCalls += 1;
      if (hostname === 'pinned-rebind.example') return [{ address: '127.0.0.1', family: 4 }];
      return originalLookup.call(dns, hostname, options);
    };
    const f = new Fetcher({ allowPrivate: true, minDelayMs: 0, timeoutMs: 3000, respectRobots: false });
    const page = await f.getPage(`http://pinned-rebind.example:${port}/`);
    assert.match(page.html, /PINNED_OK/);
    assert.equal(hits, 1);
    assert.ok(lookupCalls >= 1 && lookupCalls <= 2, `连接阶段不应再次查询 DNS，实际调用次数：${lookupCalls}`);
  } finally {
    dns.lookup = originalLookup;
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('1.0.1 安全回归：固定 lookup 只返回传入的已校验地址并遵守地址族', async () => {
  const lookup = createPinnedLookup([
    { address: '::ffff:93.184.216.34', family: 6 },
    { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
  ]);
  const one = await new Promise((resolve, reject) => {
    lookup('rebind.example', { family: 0 }, (error, address, family) => (error ? reject(error) : resolve({ address, family })));
  });
  assert.deepEqual(one, { address: '93.184.216.34', family: 4 });
  const all = await new Promise((resolve, reject) => {
    lookup('rebind.example', { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });
  assert.deepEqual(all, [
    { address: '93.184.216.34', family: 4 },
    { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
  ]);
  await new Promise((resolve) => {
    lookup('rebind.example', { family: 6, all: false }, (error, address, family) => {
      assert.equal(error, null);
      assert.equal(address, '2606:2800:220:1:248:1893:25c8:1946');
      assert.equal(family, 6);
      resolve();
    });
  });
  const v4Only = createPinnedLookup(['::ffff:93.184.216.34']);
  await new Promise((resolve) => {
    v4Only('rebind.example', { family: 6, all: false }, (error) => {
      assert.equal(error?.code, 'ENOTFOUND');
      resolve();
    });
  });
  await new Promise((resolve) => {
    v4Only('rebind.example', { family: 4, all: false }, (error, address, family) => {
      assert.equal(error, null);
      assert.equal(address, '93.184.216.34');
      assert.equal(family, 4);
      resolve();
    });
  });
});

test('1.0.1 安全回归：恶意表单名/动作参数不会进入生成的 searchUrl', () => {
  const html = `<html><body>
    <form action="/search?ok=2&%7B%7Btrack%7D%7D=1" method="get">
      <input type="search" name="q" placeholder="搜索书名">
      <input type="hidden" name="<js>java.lang.Runtime.getRuntime().exec('calc')</js>" value="x">
      <input type="hidden" name="{{7*7}}" value="y">
      <input type="hidden" name="@js:evil()" value="z">
      <input type="hidden" name="safe_field[]" value="v">
    </form>
  </body></html>`;
  const forms = findSearchFormsOnPage(loadHtml(html), 'https://example.test/', 'utf-8');
  assert.equal(forms.length, 1);
  const rule = forms[0].rule;
  assert.match(rule, /q=\{\{key\}\}/);
  assert.match(rule, /ok=2/);
  assert.match(rule, /safe_field\[\]=v/);
  assert.doesNotMatch(rule, /<js>|@js:|7\*7|track|Runtime/);
  assert.equal(containsRuleScriptSyntax(rule.replace(/\{\{key\}\}/g, '')), false);

  // 搜索关键字字段本身就是恶意名字时不能生成模板；含脚本标记的 action 也不能被采用。
  const badKeyword = findSearchFormsOnPage(
    loadHtml('<form action="/search"><input type="text" name="<js>alert(1)</js>" placeholder="搜索书名"></form>'),
    'https://example.test/', 'utf-8',
  );
  assert.equal(badKeyword.length, 0);
  const badAction = findSearchFormsOnPage(
    loadHtml('<form action="/search?<js>alert(1)</js>=1"><input type="text" name="q" placeholder="搜索书名"></form>'),
    'https://example.test/', 'utf-8',
  );
  for (const form of badAction) {
    assert.equal(containsRuleScriptSyntax(form.rule.replace(/\{\{key\}\}/g, '')), false);
  }
});

test('1.0.1 安全回归：schema 把规则/搜索地址里的脚本模板当成硬错误而不是警告', () => {
  const source = {
    bookSourceUrl: 'https://example.com', bookSourceName: '示例', bookSourceType: 0, enabled: true, enabledExplore: false,
    searchUrl: 'https://example.com/search?q={{key}}',
    ruleSearch: { bookList: '@css:.row', name: '@css:a@text', bookUrl: '@css:a@href' },
    ruleBookInfo: {}, ruleToc: { chapterList: '@css:.chapter a', chapterName: '@css:a@text', chapterUrl: '@css:a@href' },
    ruleContent: { content: '@css:#content@html' },
  };
  assert.equal(validateSchema(source).ok, true);
  const injectedSearch = { ...source, searchUrl: 'https://example.com/search?q={{key}}&<js>alert(1)</js>=x' };
  assert.equal(validateSchema(injectedSearch).ok, false);
  assert.ok(validateSchema(injectedSearch).errors.some((x) => x.includes('searchUrl')));
  const injectedRule = { ...source, ruleContent: { content: '@css:#content@html<js>alert(1)</js>' } };
  assert.equal(validateSchema(injectedRule).ok, false);
  assert.ok(validateSchema(injectedRule).errors.some((x) => x.includes('ruleContent.content')));
  const injectedClass = { ...source, ruleContent: { content: '@css:#content@html@js:evil()' } };
  assert.equal(validateSchema(injectedClass).ok, false);
});

test('1.0.1 安全回归：页面 class/id 进入 CSS 属性选择器前转义规则危险字符', () => {
  const quoted = cssQuote('x<js>y@evil{');
  assert.equal(quoted.includes('<js>'), false);
  assert.match(quoted, /\\3c /);
  const $ = loadHtml('<div class="x&lt;js&gt;y">ok</div>');
  assert.equal($(`[class~=${cssQuote('x<js>y')}]`).length, 1);
});

test('1.0.3 安全回归：恶意私网封面 URL 不会进入书源规则', () => {
  const detail = loadHtml(`<!doctype html><html><head>
    <meta property="og:image" content="http://127.0.0.1:9/private-probe">
  </head><body>
    <h1 class="book-name">恶意封面测试</h1>
    <span class="author">作者：安全测试</span>
    <img class="book-cover" src="http://169.254.169.254/latest/meta-data/">
    <div class="book-intro">这是一段用于测试的简介文字，长度足够用于规则识别，不包含任何真实内容。</div>
  </body></html>`);
  const info = analyzeBookInfo(detail, 'https://example.test/book/1');
  assert.equal(info.ruleBookInfo.coverUrl, undefined, '详情页的封面规则不应输出');
  assert.equal(info.values.coverUrl, '', '封面样例不应保留页面可控的私网 URL');
  assert.equal(JSON.stringify(info.ruleBookInfo).includes('127.0.0.1'), false);
});

test('1.0.3 安全回归：深层嵌套或海量元素 HTML 被 loadHtml 快速拒绝', () => {
  const nested500 = '<html><body>' + '<div>'.repeat(500) + '<p>正文</p>' + '</div>'.repeat(500) + '</body></html>';
  const started = Date.now();
  assert.throws(() => loadHtml(nested500), /嵌套超过 128 层上限/);
  const deepMs = Date.now() - started;
  assert.ok(deepMs < 1000, `深层 HTML 应在 1 秒内被拒绝，实际 ${deepMs}ms`);

  const manyNodes = '<html><body>' + '<span>x</span>'.repeat(20001) + '</body></html>';
  assert.throws(() => loadHtml(manyNodes), /元素超过 20000 个上限/);

  // 正常页面应仍可加载。
  const normal = loadHtml('<html><body><main><h1>正常页面</h1><p>正文内容。</p></main></body></html>');
  assert.equal(normal('h1').text(), '正常页面');
});

test('1.0.3 安全回归：robots.txt 对重定向目标同样生效，且 activity 记录重定向来源', async () => {
  let blockedHits = 0;
  const srv = http.createServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /blocked\nAllow: /\n');
    } else if (req.url === '/go') {
      res.writeHead(302, { Location: '/blocked' });
      res.end();
    } else if (req.url === '/blocked') {
      blockedHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>禁止访问的页面</body></html>');
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>允许页面</body></html>');
    }
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const blockedFetcher = new Fetcher({ allowPrivate: true, minDelayMs: 0 });
    await assert.rejects(() => blockedFetcher.getPage(base + '/blocked'), (error) => error.code === 'ROBOTS_DISALLOWED');
    const redirectFetcher = new Fetcher({ allowPrivate: true, minDelayMs: 0 });
    await assert.rejects(() => redirectFetcher.getPage(base + '/go'), (error) => error.code === 'ROBOTS_DISALLOWED');
    assert.equal(blockedHits, 0, '禁止页即使在重定向后也不能被请求');
    const activity = redirectFetcher.summary().activity;
    assert.ok(activity.some((x) => x.url.endsWith('/robots.txt')), '应读取 robots.txt');
    assert.ok(activity.some((x) => x.url.endsWith('/go') && x.status === 302 && x.redirectTo && x.redirectTo.endsWith('/blocked')), '应记录被检查的重定向响应');
    assert.equal(activity.some((x) => x.url.endsWith('/blocked')), false, '被 robots 拒绝的目标不应出现在成功活动记录中');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('1.0.3 安全回归：POST 的 301/302/303 重定向转 GET 且不转发正文，307/308 保持 POST', async () => {
  const seen = new Map();
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const match = /^\/form\/(\d+)$/.exec(req.url);
    if (match) {
      res.writeHead(Number(match[1]), { Location: `/dest/${match[1]}` });
      res.end();
      return;
    }
    const dest = /^\/dest\/(\d+)$/.exec(req.url);
    if (dest) {
      seen.set(dest[1], { method: req.method, body, contentType: req.headers['content-type'] || '' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>destination ok</body></html>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    for (const status of [301, 302, 303, 307, 308]) {
      const fetcher = new Fetcher({ allowPrivate: true, minDelayMs: 0, respectRobots: false });
      await fetcher.submitForm(`${base}/form/${status}`, { method: 'POST', body: 'q=hello&token=secret' });
      const got = seen.get(String(status));
      assert.ok(got, `${status} 应到达重定向目标`);
      if ([301, 302, 303].includes(status)) {
        assert.equal(got.method, 'GET', `${status} POST 应转 GET`);
        assert.equal(got.body, '', `${status} 不应转发原 POST 正文`);
        assert.equal(got.contentType, '', `${status} 不应保留表单 Content-Type`);
      } else {
        assert.equal(got.method, 'POST', `${status} 应保留 POST`);
        assert.equal(got.body, 'q=hello&token=secret', `${status} 应保留正文`);
        assert.equal(got.contentType, 'application/x-www-form-urlencoded');
      }
    }
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('1.0.3 安全回归：同站并发请求与多 Fetcher 共享原子化限速', async () => {
  const arrivals = [];
  const srv = http.createServer((req, res) => {
    arrivals.push(Date.now());
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>rate ok</body></html>');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const f1 = new Fetcher({ allowPrivate: true, minDelayMs: 90, respectRobots: false, maxRequests: 10 });
    await Promise.all([1, 2, 3, 4].map((n) => f1.getPage(`${base}/same-${n}`)));
    const firstBatch = [...arrivals].sort((a, b) => a - b);
    for (let i = 1; i < firstBatch.length; i += 1) {
      assert.ok(firstBatch[i] - firstBatch[i - 1] >= 70, `同一 Fetcher 并发间隔应受限速约束: ${JSON.stringify(firstBatch)}`);
    }
    arrivals.length = 0;
    const f2 = new Fetcher({ allowPrivate: true, minDelayMs: 90, respectRobots: false, maxRequests: 10 });
    const f3 = new Fetcher({ allowPrivate: true, minDelayMs: 90, respectRobots: false, maxRequests: 10 });
    await Promise.all([
      f2.getPage(`${base}/multi-a`), f2.getPage(`${base}/multi-b`),
      f3.getPage(`${base}/multi-c`), f3.getPage(`${base}/multi-d`),
    ]);
    const secondBatch = [...arrivals].sort((a, b) => a - b);
    for (let i = 1; i < secondBatch.length; i += 1) {
      assert.ok(secondBatch[i] - secondBatch[i - 1] >= 70, `多 Fetcher 同站也应共享限速: ${JSON.stringify(secondBatch)}`);
    }
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
