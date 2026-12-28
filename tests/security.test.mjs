import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dns from 'node:dns/promises';
import {
  Fetcher, isPrivateAddress, createPinnedLookup, normalizeResolvedAddress,
} from '../src/core/fetcher.mjs';
import { findSearchFormsOnPage } from '../src/core/discover.mjs';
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
