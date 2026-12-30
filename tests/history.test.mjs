import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm, access, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFixtureServer } from './fixture-server.mjs';
import { createPilotServer } from '../src/server.mjs';
import { HistoryStore } from '../src/history-store.mjs';

const TEST_TOKEN = 'pilot-history-test-token-0123456789abcdef';
const AUTH = { Authorization: `Bearer ${TEST_TOKEN}` };

async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

async function postJson(base, pathname, body, headers = {}) {
  return fetch(base + pathname, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function waitJob(base, jobId, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await fetch(`${base}/api/jobs/${jobId}`, { headers: AUTH });
    const job = await res.json();
    if (job.state !== 'running') return job;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('job timeout');
}

async function generate(base, url, keyword = '') {
  const res = await postJson(base, '/api/analyze', { url, keyword });
  assert.equal(res.status, 202);
  const { jobId } = await res.json();
  const job = await waitJob(base, jobId);
  assert.equal(job.state, 'done', job.error || '');
  assert.equal(job.result.report.status, 'passed', job.result.report.summary);
  return job;
}

async function setupServer(root, extra = {}) {
  const dataDir = path.join(root, 'data');
  const server = await createPilotServer({
    allowPrivate: true, minDelayMs: 0, maxConcurrent: 2,
    dataDir, apiToken: TEST_TOKEN, ...extra,
  });
  return { server, dataDir };
}

test('书源历史：生成后只记录到 history.json，不再自动保存独立 JSON 副本，服务重启后保留', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-history-test-'));
  let instance;
  try {
    instance = await setupServer(root);
    const { server, dataDir } = instance;
    const initial = await (await fetch(server.url + '/api/history', { headers: AUTH })).json();
    assert.deepEqual(initial.websites, []);
    assert.deepEqual(initial.sources, []);
    assert.equal(Object.hasOwn(initial, 'settings'), false, '书源文件夹设置应已移除');
    assert.equal(Object.hasOwn(initial, 'restrictedStorage'), false);

    const job = await generate(server.url, `${fixture.url}/qingfeng/`);
    const history = await (await fetch(server.url + '/api/history', { headers: AUTH })).json();
    assert.equal(history.websites.length, 1);
    assert.equal(history.websites[0].url, `${fixture.url}/qingfeng/`);
    assert.equal(history.websites[0].status, 'passed');
    assert.equal(history.websites[0].siteName, '清风书阁');
    assert.equal(history.websites[0].keyword, '松风记');
    assert.equal(history.websites[0].jobId, job.id);
    assert.equal(history.sources.length, 1);
    const record = history.sources[0];
    assert.equal(record.status, 'passed');
    assert.equal(record.siteName, '清风书阁');
    assert.equal(record.jobId, job.id);
    assert.deepEqual(record.source, job.result.source);
    assert.equal(record.savedPath, undefined, '书源记录不应再包含自动保存文件路径');
    assert.equal(record.saveError, undefined);
    assert.equal(record.filename, undefined);
    assert.equal(Object.hasOwn(history, 'settings'), false);

    // 除历史文件本身外，不应生成任何书源 JSON 副本或 sources 文件夹。
    const topLevel = await readdir(root);
    assert.deepEqual(topLevel.sort(), ['data']);
    const dataFiles = await readdir(dataDir);
    assert.deepEqual(dataFiles.filter((name) => name.toLowerCase().endsWith('.json')).sort(), ['history.json']);
    const rawHistory = JSON.parse(await readFile(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(rawHistory.sources.length, 1);
    assert.equal(rawHistory.websites.length, 1);
    assert.equal(Object.hasOwn(rawHistory, 'settings'), false);

    // 关闭后以同一 dataDir 重启，历史仍可读取（Edge 临时 profile 被清理也不影响）。
    await server.close();
    instance = await setupServer(root);
    const persisted = await (await fetch(instance.server.url + '/api/history', { headers: AUTH })).json();
    assert.equal(persisted.websites.length, 1);
    assert.equal(persisted.sources.length, 1);
    assert.deepEqual(persisted.sources[0].source, job.result.source);
    assert.equal(persisted.sources[0].savedPath, undefined);
    assert.equal(Object.hasOwn(persisted, 'settings'), false);
  } finally {
    if (instance?.server) await instance.server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('旧版 history.json 兼容：忽略并清理 savedPath/settings 字段，不删除旧文件', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-history-legacy-test-'));
  const oldDir = path.join(root, 'old-sources');
  const oldFile = path.join(oldDir, '旧书源.json');
  try {
    await mkdir(oldDir, { recursive: true });
    await writeFile(oldFile, '[{"bookSourceName":"旧书源"}]', 'utf8');
    const dataDir = path.join(root, 'data');
    await mkdir(dataDir, { recursive: true });
    const now = new Date().toISOString();
    await writeFile(path.join(dataDir, 'history.json'), JSON.stringify({
      version: 1,
      websites: [{ id: 'w1', url: 'https://example.test/', status: 'passed' }],
      sources: [{
        id: 's1', jobId: 'old-job', siteName: '旧书源', status: 'passed', keyword: '', url: 'https://example.test/',
        version: '1.0.2', generatedAt: now, savedAt: now, filename: '旧书源.json', savedPath: oldFile, saveError: '',
        source: { bookSourceName: '旧书源' },
      }],
      settings: { sourceDir: oldDir, defaultSourceDir: oldDir },
    }), 'utf8');

    const store = new HistoryStore({ dataDir });
    const state = await store.getState();
    assert.equal(state.sources.length, 1);
    assert.equal(state.sources[0].source.bookSourceName, '旧书源');
    assert.equal(state.sources[0].savedPath, undefined);
    assert.equal(state.sources[0].saveError, undefined);
    assert.equal(state.sources[0].filename, undefined);
    assert.equal(Object.hasOwn(state, 'settings'), false);

    // 任意写入后旧字段被清理；历史文件之外的旧书源文件不能被触碰。
    await store.clear({ scope: 'websites', deleteFiles: true });
    const rawHistory = JSON.parse(await readFile(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(Object.hasOwn(rawHistory, 'settings'), false);
    assert.equal(Object.hasOwn(rawHistory.sources[0], 'savedPath'), false);
    assert.equal(Object.hasOwn(rawHistory.sources[0], 'saveError'), false);
    assert.equal(await exists(oldFile), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('一键清空：只清记录与本工具自身历史备份/临时文件，不删除其它文件；scope/同源/JSON 校验保留', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-clear-test-'));
  let server;
  try {
    const instance = await setupServer(root);
    server = instance.server;
    const sentinel = path.join(root, 'keep-me.json');
    await writeFile(sentinel, '{"keep":true}', 'utf8');
    await generate(server.url, `${fixture.url}/qingfeng/`);
    const ownBackup = path.join(instance.dataDir, 'history.json.corrupt-123456.bak');
    const ownTmp = path.join(instance.dataDir, 'history.json.123.abcdef.tmp');
    const otherTmp = path.join(instance.dataDir, 'keep-me.tmp');
    await writeFile(ownBackup, 'old private history backup', 'utf8');
    await writeFile(ownTmp, 'old private history temp', 'utf8');
    await writeFile(otherTmp, 'not ours', 'utf8');
    const before = await (await fetch(server.url + '/api/history', { headers: AUTH })).json();
    assert.equal(before.websites.length, 1);
    assert.equal(before.sources.length, 1);

    // 1) 清网站历史（即使旧客户端带 deleteFiles:true 也只清记录）。
    let res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { ...AUTH, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'websites', deleteFiles: true }) });
    assert.equal(res.status, 200);
    let data = await res.json();
    assert.deepEqual(data.removed, { websites: 1, sources: 0 });
    assert.equal(data.deletedFiles, undefined);
    assert.equal(data.fileErrors, undefined);
    assert.equal(data.state.websites.length, 0);
    assert.equal(data.state.sources.length, 1);
    assert.equal(await exists(sentinel), true);
    assert.equal(await exists(ownBackup), false, '清空时应清理本工具自己的历史备份');
    assert.equal(await exists(ownTmp), false, '清空时应清理本工具自己的历史临时文件');
    assert.equal(await exists(otherTmp), true, '其它文件不应被清理');
    assert.equal(data.purgedArtifacts, 2);

    // 2) 清书源历史，只清记录。
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { ...AUTH, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'sources', deleteFiles: true }) });
    data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.state.sources.length, 0);
    assert.equal(data.state.websites.length, 0);
    assert.equal(data.deletedFiles, undefined);
    assert.equal(await exists(sentinel), true);

    // 3) 再生成一次后清空全部，仍只清记录；历史文件本身与其它文件保留。
    await generate(server.url, `${fixture.url}/hanshan/`);
    const again = await (await fetch(server.url + '/api/history', { headers: AUTH })).json();
    assert.equal(again.sources.length, 1);
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { ...AUTH, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'all', deleteFiles: true }) });
    data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.removed.sources, 1);
    assert.equal(data.removed.websites, 1);
    assert.equal(data.state.sources.length, 0);
    assert.equal(data.state.websites.length, 0);
    assert.equal(await exists(sentinel), true, '任何用户文件都不应被删除');
    assert.equal(await exists(path.join(instance.dataDir, 'history.json')), true);

    // 4) 非法 scope / 跨源 / 非 JSON 拒绝。
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { ...AUTH, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'everything' }) });
    assert.equal(res.status, 400);
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { ...AUTH, 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ scope: 'all' }) });
    assert.equal(res.status, 403);
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { ...AUTH, 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(res.status, 415);
  } finally {
    if (server) await server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('失败的分析也会留下网站历史，但不会生成书源历史或任何 JSON 副本', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-failed-history-test-'));
  let server;
  try {
    const instance = await setupServer(root);
    server = instance.server;
    // 非法网址会让分析快速失败，用来验证失败也进入网站历史，但不会生成书源历史。
    const res = await postJson(server.url, '/api/analyze', { url: 'not-a-url' });
    assert.equal(res.status, 202);
    const job = await waitJob(server.url, (await res.json()).jobId);
    assert.equal(job.state, 'done');
    assert.equal(job.result.report.status, 'failed');
    const history = await (await fetch(server.url + '/api/history', { headers: AUTH })).json();
    assert.equal(history.websites.length, 1);
    assert.equal(history.websites[0].status, 'failed');
    assert.ok(history.websites[0].error, '失败记录应带有错误代码');
    assert.equal(history.sources.length, 0);
    const topLevel = await readdir(root);
    assert.deepEqual(topLevel.sort(), ['data']);
    assert.deepEqual((await readdir(instance.dataDir)).filter((x) => x !== 'history.json'), []);
  } finally {
    if (server) await server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('书源文件/文件夹接口已移除：历史不返回 settings，旧设置接口不可用', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-removed-sourcedir-test-'));
  let server;
  try {
    const instance = await setupServer(root);
    server = instance.server;
    const history = await (await fetch(server.url + '/api/history', { headers: AUTH })).json();
    assert.equal(Object.hasOwn(history, 'settings'), false);
    assert.equal(Object.hasOwn(history, 'restrictedStorage'), false);
    for (const [method, pathname, body] of [
      ['GET', '/api/settings/source-dir/files', null],
      ['POST', '/api/settings/source-dir', { dir: path.join(root, 'somewhere') }],
      ['POST', '/api/settings/source-dir/open', {}],
      ['POST', '/api/settings/source-dir/pick', {}],
      ['POST', '/api/settings/source-dir/reset', {}],
    ]) {
      const res = await fetch(server.url + pathname, {
        method,
        headers: { ...AUTH, ...(body ? { 'Content-Type': 'application/json', Origin: server.url } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.ok([404, 405].includes(res.status), `${method} ${pathname} should be removed, got ${res.status}`);
    }
    // 旧接口的调用不应创建任何文件夹或 JSON 副本。
    assert.equal(await exists(path.join(root, 'somewhere')), false);
    assert.deepEqual(await readdir(root), []);
    assert.equal(await exists(instance.dataDir), false);
  } finally {
    if (server) await server.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
