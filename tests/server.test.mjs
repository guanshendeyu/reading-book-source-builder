import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFixtureServer } from './fixture-server.mjs';
import { createPilotServer } from '../src/server.mjs';

const TEST_TOKEN = 'pilot-test-token-1.0.3.123019-auth-0123456789';
const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };

let fixture;
let demoServer;
let strictServer;
let demoDataDir;
let strictDataDir;

before(async () => {
  fixture = await startFixtureServer();
  demoDataDir = await mkdtemp(path.join(os.tmpdir(), 'pilot-server-test-'));
  strictDataDir = await mkdtemp(path.join(os.tmpdir(), 'pilot-server-strict-'));
  demoServer = await createPilotServer({
    allowPrivate: true, minDelayMs: 0, maxConcurrent: 2,
    dataDir: demoDataDir, apiToken: TEST_TOKEN,
    demoSites: [{ label: '清风书阁', url: `${fixture.url}/qingfeng/` }],
  });
  strictServer = await createPilotServer({ allowPrivate: false, minDelayMs: 0, dataDir: strictDataDir, apiToken: TEST_TOKEN });
});
after(async () => {
  await demoServer.close();
  await strictServer.close();
  await fixture.close();
  await rm(demoDataDir, { recursive: true, force: true });
  await rm(strictDataDir, { recursive: true, force: true });
});

async function postJson(base, pathname, body, headers = {}) {
  return fetch(base + pathname, { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

async function waitJob(base, jobId, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await fetch(`${base}/api/jobs/${jobId}`, { headers: authHeaders });
    const job = await res.json();
    if (job.state !== 'running') return job;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('job timeout');
}

test('本机 API：健康检查、任务进度、通过结果与安全响应头', async () => {
  const healthRes = await fetch(demoServer.url + '/api/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.allowPrivate, true);
  assert.equal(health.demoSites.length, 1);
  assert.equal(health.version, '1.0.3.123019');

  const homeRes = await fetch(demoServer.url + '/');
  assert.equal(homeRes.status, 200);
  const home = await homeRes.text();
  assert.match(home, /书源小助手/);
  assert.match(homeRes.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(demoServer.url + '/package.json')).status, 404, '静态服务不能暴露项目文件');
  assert.equal((await fetch(demoServer.url + '/..%2fpackage.json')).status, 404);
  assert.equal((await fetch(demoServer.url + '/api/jobs/00000000-0000-0000-0000-000000000000', { headers: authHeaders })).status, 404);

  const res = await postJson(demoServer.url, '/api/analyze', { url: `${fixture.url}/qingfeng/` });
  assert.equal(res.status, 202);
  const { jobId } = await res.json();
  assert.match(jobId, /^[0-9a-f-]{36}$/);
  const job = await waitJob(demoServer.url, jobId);
  assert.equal(job.state, 'done');
  assert.equal(job.result.report.status, 'passed');
  assert.equal(job.result.source.bookSourceType, 0);
  assert.ok(job.progress.some((x) => x.id === 'validate' && x.status === 'pass'));
  assert.ok(job.progress.some((x) => x.id === 'fetch' && x.status === 'pass'));
  assert.equal(job.result.report.siteName, '清风书阁');
  assert.equal(job.result.report.keyword, '松风记', '未指定关键词时由工具从首页自动挑选');
});

test('API 输入验证与同源检查：非 JSON、坏 JSON、缺网址、跨源请求都拒绝', async () => {
  assert.equal((await fetch(demoServer.url + '/api/analyze', { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'text/plain' }, body: '{"url":"https://example.com"}' })).status, 415);
  assert.equal((await fetch(demoServer.url + '/api/analyze', { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: '{bad json' })).status, 400);
  assert.equal((await postJson(demoServer.url, '/api/analyze', {})).status, 400);
  const long = await postJson(demoServer.url, '/api/analyze', { url: 'https://example.com/' + 'x'.repeat(3000) });
  assert.equal(long.status, 400);
  const longKeyword = await postJson(demoServer.url, '/api/analyze', { url: `${fixture.url}/qingfeng/`, keyword: '书'.repeat(41) });
  assert.equal(longKeyword.status, 400);
  const cross = await postJson(demoServer.url, '/api/analyze', { url: 'https://example.com/' }, { Origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  assert.match((await cross.json()).error, /同源/);
});

test('可选的测试关键词会传给生成器并用于搜索', async () => {
  const res = await postJson(demoServer.url, '/api/analyze', { url: `${fixture.url}/qingfeng/`, keyword: '松风' });
  assert.equal(res.status, 202);
  const job = await waitJob(demoServer.url, (await res.json()).jobId);
  assert.equal(job.state, 'done');
  assert.equal(job.result.report.keyword, '松风');
  assert.equal(job.result.report.status, 'passed');
});

test('正式服务默认不开启本机/内网放行：从 UI 提交本机 fixture 也会被拒绝且不发请求', async () => {
  const health = await (await fetch(strictServer.url + '/api/health')).json();
  assert.equal(health.allowPrivate, false);
  assert.deepEqual(health.demoSites, []);
  const res = await postJson(strictServer.url, '/api/analyze', { url: `${fixture.url}/qingfeng/` });
  assert.equal(res.status, 202);
  const { jobId } = await res.json();
  const job = await waitJob(strictServer.url, jobId);
  assert.equal(job.state, 'done');
  assert.equal(job.result.report.status, 'failed');
  assert.equal(job.result.report.error.code, 'PRIVATE_ADDRESS');
  assert.equal(job.result.source, null);
  assert.equal(job.result.report.requestsByPhase.analysis, 0);
});

test('本机 API 鉴权：无 token 拒绝；仅带正确导航 token 的 index 才设置 HttpOnly 会话 cookie', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pilot-auth-test-'));
  const bootNonce = '0123456789abcdef0123456789abcdef';
  const app = await createPilotServer({ allowPrivate: false, minDelayMs: 0, dataDir, bootNonce });
  try {
    assert.ok(app.apiToken.length >= 32, '每实例应生成高熵随机 token');
    assert.equal(app.startUrl.includes(app.apiToken), true);
    let res = await fetch(app.url + '/api/health');
    assert.equal(res.status, 200, 'health 保持无鉴权供启动器探活');
    assert.equal((await res.json()).nonce, bootNonce, '启动器可用一次性 nonce 确认 health 来自本次服务');
    res = await fetch(app.url + '/api/history');
    assert.equal(res.status, 401);
    res = await fetch(app.url + '/api/history', { headers: { Authorization: 'Bearer wrong-token' } });
    assert.equal(res.status, 401);
    res = await fetch(app.url + '/api/history', { headers: { 'X-Pilot-Token': 'wrong-token' } });
    assert.equal(res.status, 401);
    res = await fetch(app.url + '/', { redirect: 'manual' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null, '无 token 直接访问首页不能领取会话 cookie');
    res = await fetch(app.url + '/api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'not-a-url' }) });
    assert.equal(res.status, 401, '无 token 的分析请求不能启动任务');
    res = await fetch(app.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{"scope":"all"}' });
    assert.equal(res.status, 401, '无 token 不能清空历史');

    res = await fetch(app.startUrl);
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    assert.match(setCookie, /^pilot_session=[^;]+; HttpOnly; SameSite=Strict; Path=\/$/);
    const cookie = setCookie.split(';')[0];
    res = await fetch(app.url + '/api/history', { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    res = await fetch(app.url + '/api/history', { headers: { Authorization: `Bearer ${app.apiToken}` } });
    assert.equal(res.status, 200);
    res = await fetch(app.url + '/api/history', { headers: { 'X-Pilot-Token': app.apiToken } });
    assert.equal(res.status, 200);
  } finally {
    await app.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true });
  }
});
