import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm, access, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFixtureServer } from './fixture-server.mjs';
import { createPilotServer } from '../src/server.mjs';
import { HistoryStore, defaultSourcesDir } from '../src/history-store.mjs';

async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

async function postJson(base, pathname, body, headers = {}) {
  return fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function waitJob(base, jobId, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await fetch(`${base}/api/jobs/${jobId}`);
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

async function setupServer(root, fixtureUrl, extra = {}) {
  const dataDir = path.join(root, 'data');
  const sourceDir = path.join(root, 'sources');
  const server = await createPilotServer({
    allowPrivate: true, minDelayMs: 0, maxConcurrent: 2,
    dataDir, defaultSourceDir: sourceDir, ...extra,
  });
  return { server, dataDir, sourceDir };
}

test('书源历史：生成后自动保存到选定文件夹，并在服务重启后保留', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-history-test-'));
  let instance;
  try {
    instance = await setupServer(root, fixture.url);
    const { server, dataDir, sourceDir } = instance;
    const initial = await (await fetch(server.url + '/api/history')).json();
    assert.deepEqual(initial.websites, []);
    assert.deepEqual(initial.sources, []);
    assert.equal(path.resolve(initial.settings.sourceDir), path.resolve(sourceDir));
    assert.equal(path.resolve(initial.settings.defaultSourceDir), path.resolve(sourceDir));

    const job = await generate(server.url, `${fixture.url}/qingfeng/`);
    const history = await (await fetch(server.url + '/api/history')).json();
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
    assert.match(record.filename, /^清风书阁-\d{8}-\d{6}\.json$/);
    assert.equal(path.dirname(record.savedPath), sourceDir);
    assert.equal(await exists(record.savedPath), true);
    const disk = JSON.parse(await readFile(record.savedPath, 'utf8'));
    assert.equal(Array.isArray(disk), true);
    assert.equal(disk.length, 1);
    assert.equal(disk[0].bookSourceName, '清风书阁');
    assert.equal(disk[0].ruleToc.chapterList, job.result.source.ruleToc.chapterList);
    assert.deepEqual(record.source, job.result.source);
    assert.equal(record.saveError, '');
    const files = (await readdir(sourceDir)).filter((x) => x.endsWith('.json'));
    assert.equal(files.length, 1);
    const rawHistory = JSON.parse(await readFile(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(rawHistory.sources.length, 1);
    assert.equal(rawHistory.websites.length, 1);

    // 关闭后以同一 dataDir 重启，历史与保存目录仍可读取（Edge 临时 profile 被清理也不影响）。
    await server.close();
    instance = await setupServer(root, fixture.url);
    const persisted = await (await fetch(instance.server.url + '/api/history')).json();
    assert.equal(persisted.websites.length, 1);
    assert.equal(persisted.sources.length, 1);
    assert.equal(persisted.sources[0].savedPath, record.savedPath);
    assert.equal(path.resolve(persisted.settings.sourceDir), path.resolve(sourceDir));
  } finally {
    if (instance?.server) await instance.server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('书源文件夹可更改并持久化：新书源进新文件夹，旧文件保留，非法路径被拒绝', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-sourcedir-test-'));
  let server;
  try {
    const instance = await setupServer(root, fixture.url);
    server = instance.server;
    const nextDir = path.join(root, 'my', 'book-sources');
    await generate(server.url, `${fixture.url}/qingfeng/`);
    const first = (await (await fetch(server.url + '/api/history')).json()).sources[0];

    const changed = await postJson(server.url, '/api/settings/source-dir', { dir: nextDir });
    assert.equal(changed.status, 200);
    const changedData = await changed.json();
    assert.equal(path.resolve(changedData.state.settings.sourceDir), path.resolve(nextDir));
    assert.equal(await exists(nextDir), true);

    await generate(server.url, `${fixture.url}/hanshan/`);
    const history = await (await fetch(server.url + '/api/history')).json();
    assert.equal(history.sources.length, 2);
    const newest = history.sources[0];
    assert.equal(newest.siteName, '寒山书社');
    assert.equal(path.dirname(newest.savedPath), nextDir);
    assert.equal(await exists(newest.savedPath), true);
    assert.equal(await exists(first.savedPath), true, '更改文件夹不应移动或删除旧书源');
    assert.equal(path.resolve(history.settings.sourceDir), path.resolve(nextDir));

    const notDir = path.join(root, 'not-a-dir.txt');
    await writeFile(notDir, 'x', 'utf8');
    const bad = await postJson(server.url, '/api/settings/source-dir', { dir: notDir });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /无法使用这个文件夹/);
    const unchanged = await (await fetch(server.url + '/api/history')).json();
    assert.equal(path.resolve(unchanged.settings.sourceDir), path.resolve(nextDir));

    const reset = await postJson(server.url, '/api/settings/source-dir/reset', {});
    assert.equal(reset.status, 200);
    const resetData = await reset.json();
    assert.equal(path.resolve(resetData.state.settings.sourceDir), path.resolve(instance.sourceDir));

    // 跨源、非 JSON 的设置修改都要被拒绝。
    const cross = await postJson(server.url, '/api/settings/source-dir', { dir: nextDir }, { Origin: 'https://evil.example' });
    assert.equal(cross.status, 403);
    const wrongType = await fetch(server.url + '/api/settings/source-dir', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(wrongType.status, 415);
  } finally {
    if (server) await server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('一键清空：网站历史、书源历史可分别清空；只有显式勾选才删除本工具保存的 JSON，其它文件不动', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-clear-test-'));
  let server;
  try {
    const instance = await setupServer(root, fixture.url);
    server = instance.server;
    const { sourceDir } = instance;
    await generate(server.url, `${fixture.url}/qingfeng/`);
    const before = await (await fetch(server.url + '/api/history')).json();
    const saved = before.sources[0].savedPath;
    const sentinel = path.join(sourceDir, 'keep-me.json');
    await writeFile(sentinel, '{"keep":true}', 'utf8');

    // 1) 清网站历史，不删书源记录/文件。
    let res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'websites', deleteFiles: true }) });
    assert.equal(res.status, 200);
    let data = await res.json();
    assert.equal(data.ok, true);
    assert.deepEqual(data.removed, { websites: 1, sources: 0 });
    assert.equal(data.deletedFiles, 0);
    assert.equal(data.state.websites.length, 0);
    assert.equal(data.state.sources.length, 1);
    assert.equal(await exists(saved), true);

    // 2) 清书源历史但 deleteFiles=false，记录清空、文件保留。
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'sources', deleteFiles: false }) });
    data = await res.json();
    assert.equal(data.state.sources.length, 0);
    assert.equal(data.deletedFiles, 0);
    assert.equal(await exists(saved), true);
    assert.equal(await exists(sentinel), true);

    // 3) 再生成一次后，显式 deleteFiles=true 清空全部：删记录中的 JSON，不删用户自己的其它文件。
    await generate(server.url, `${fixture.url}/qingfeng/`);
    const again = await (await fetch(server.url + '/api/history')).json();
    assert.equal(again.sources.length, 1);
    const secondSaved = again.sources[0].savedPath;
    assert.notEqual(secondSaved, saved, '同秒/重复生成也应有唯一文件名');
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'all', deleteFiles: true }) });
    data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.removed.sources, 1);
    assert.equal(data.removed.websites, 1);
    assert.equal(data.deletedFiles, 1);
    assert.deepEqual(data.fileErrors, []);
    assert.equal(data.state.sources.length, 0);
    assert.equal(data.state.websites.length, 0);
    assert.equal(await exists(secondSaved), false);
    assert.equal(await exists(sentinel), true, '用户自己的其它 JSON 文件不应被删除');
    assert.equal(await exists(saved), true, '旧历史文件不在当前记录中，不应被删除');

    // 4) 非法 scope / 跨源 / 非 JSON 拒绝。
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'everything' }) });
    assert.equal(res.status, 400);
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ scope: 'all' }) });
    assert.equal(res.status, 403);
    res = await fetch(server.url + '/api/history', { method: 'DELETE', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(res.status, 415);
  } finally {
    if (server) await server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('失败的分析也会留下网站历史，但不会生成书源历史或书源文件', async () => {
  const fixture = await startFixtureServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-failed-history-test-'));
  let server;
  try {
    const instance = await setupServer(root, fixture.url);
    server = instance.server;
    // 非法网址会让分析快速失败，用来验证失败也进入网站历史，但不会生成书源历史。
    const res = await postJson(server.url, '/api/analyze', { url: 'not-a-url' });
    assert.equal(res.status, 202);
    const job = await waitJob(server.url, (await res.json()).jobId);
    assert.equal(job.state, 'done');
    assert.equal(job.result.report.status, 'failed');
    const history = await (await fetch(server.url + '/api/history')).json();
    assert.equal(history.websites.length, 1);
    assert.equal(history.websites[0].status, 'failed');
    assert.ok(history.websites[0].error, '失败记录应带有错误代码');
    assert.equal(history.sources.length, 0);
    await mkdir(instance.sourceDir, { recursive: true });
    const files = (await readdir(instance.sourceDir)).filter((x) => x.endsWith('.json'));
    assert.equal(files.length, 0);
  } finally {
    if (server) await server.close().catch(() => {});
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('默认书源文件夹位于应用数据目录；旧版 Documents 默认路径自动迁移，自定义路径保持不动', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pilot-default-dir-test-'));
  try {
    const env = { LOCALAPPDATA: path.join(root, 'LocalAppData') };
    const resolvedDefault = defaultSourcesDir(env);
    assert.equal(path.resolve(resolvedDefault), path.resolve(path.join(env.LOCALAPPDATA, 'BookSourcePilot', '书源')));

    const dataDir = path.join(root, 'data');
    const newDefault = path.join(root, 'new-default');
    const legacyDocs = path.join(os.homedir(), 'Documents', '书源小助手', '书源');
    await mkdir(dataDir, { recursive: true });
    const writeHistory = (sourceDir) => writeFile(path.join(dataDir, 'history.json'), JSON.stringify({ version: 1, websites: [], sources: [], settings: { sourceDir } }), 'utf8');

    await writeHistory(legacyDocs);
    const store = new HistoryStore({ dataDir, defaultSourceDir: newDefault });
    const state = await store.getState();
    assert.equal(path.resolve(state.settings.sourceDir), path.resolve(newDefault), '旧默认 Documents 路径应迁移到新默认');
    const persisted = JSON.parse(await readFile(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(path.resolve(persisted.settings.sourceDir), path.resolve(newDefault), '迁移结果应写回 history.json');

    const custom = path.join(root, 'my-custom');
    await writeHistory(custom);
    const store2 = new HistoryStore({ dataDir, defaultSourceDir: newDefault });
    const state2 = await store2.getState();
    assert.equal(path.resolve(state2.settings.sourceDir), path.resolve(custom), '用户自定义文件夹不能自动改掉');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
