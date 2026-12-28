import test from 'node:test';
import assert from 'node:assert/strict';
import { Fetcher, PilotError } from '../src/core/fetcher.mjs';
import { startFixtureServer } from './fixture-server.mjs';

test('公开地址守卫：默认拒绝本机、内网和伪协议，测试模式才允许显式访问本机 fixture', async () => {
  const f = new Fetcher({ minDelayMs: 0, respectRobots: false });
  for (const url of ['http://127.0.0.1:9/', 'http://localhost:9/', 'http://10.0.0.1/', 'http://[::1]/', 'file:///c:/windows/win.ini']) {
    await assert.rejects(() => f.assertAllowedUrl(url), (e) => e instanceof PilotError && ['PRIVATE_ADDRESS', 'INVALID_URL'].includes(e.code));
  }
  const local = new Fetcher({ allowPrivate: true, respectRobots: false });
  await local.assertAllowedUrl('http://127.0.0.1:9/');
  assert.equal(local.requestCount, 0);
});

test('Fetcher 读取 HTML、遵守 robots、解码 GBK；受限页面不会绕过', async () => {
  const main = await startFixtureServer();
  const blocked = await startFixtureServer({ robotsText: 'User-agent: *\nDisallow: /blocked/search\nAllow: /\n' });
  try {
    const f = new Fetcher({ allowPrivate: true, minDelayMs: 0 });
    const home = await f.getPage(`${main.url}/qingfeng/`);
    assert.match(home.html, /清风书阁/);
    assert.equal(home.charset, 'utf-8');
    const gbk = await f.getPage(`${main.url}/bamboo/`);
    assert.equal(gbk.charset, 'gb18030');
    assert.match(gbk.html, /竹语书斋/);
    assert.ok(f.activity.some((x) => x.url.endsWith('/robots.txt')));

    const fb = new Fetcher({ allowPrivate: true, minDelayMs: 0 });
    const blockedHome = await fb.getPage(`${blocked.url}/blocked/`);
    assert.match(blockedHome.html, /robots 禁止搜索/);
    await assert.rejects(() => fb.submitForm(`${blocked.url}/blocked/search?keyword=松风记`, { method: 'GET' }), (e) => e.code === 'ROBOTS_DISALLOWED');
  } finally {
    await main.close();
    await blocked.close();
  }
});

test('Fetcher 请求预算生效并抛出一致的错误类型', async () => {
  const main = await startFixtureServer();
  try {
    const f = new Fetcher({ allowPrivate: true, minDelayMs: 0, respectRobots: false, maxRequests: 1 });
    await f.getPage(`${main.url}/qingfeng/`);
    await assert.rejects(() => f.getPage(`${main.url}/willow/`), (e) => e instanceof PilotError && e.code === 'REQUEST_BUDGET');
  } finally {
    await main.close();
  }
});
