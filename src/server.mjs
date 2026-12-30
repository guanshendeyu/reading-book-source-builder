import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Fetcher, PilotError } from './core/fetcher.mjs';
import { generateBookSource, PILOT_VERSION, PILOT_LIMITATIONS } from './core/generate.mjs';
import { HistoryStore, defaultDataDir } from './history-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png',
};

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

async function readBody(req, limit = 16 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new PilotError('BODY_TOO_LARGE', '请求内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

function requireSameOriginJson(req, res, origin) {
  const reqOrigin = req.headers.origin;
  if (reqOrigin && reqOrigin !== origin) {
    json(res, 403, { error: '拒绝非同源请求' });
    return false;
  }
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    json(res, 415, { error: '请使用 application/json 请求' });
    return false;
  }
  return true;
}

async function readJson(req, res, limit = 16 * 1024) {
  try {
    const raw = await readBody(req, limit);
    return raw ? JSON.parse(raw) : {};
  } catch (error) {
    if (error?.code === 'BODY_TOO_LARGE') json(res, 413, { error: error.message });
    else json(res, 400, { error: '请求 JSON 无法解析' });
    return null;
  }
}

/** 以真实创建目录 + 写探针文件判断该目录是否可写（打包后的程序在受限环境下可能无权写入某些位置）。 */
async function canUseDirectory(dir) {
  try {
    await fs.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.pilot-write-test-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
    await fs.writeFile(probe, 'ok', 'utf8');
    await fs.unlink(probe);
    return true;
  } catch {
    return false;
  }
}

function publicJob(job) {
  return {
    id: job.id,
    state: job.state,
    url: job.url,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    progress: job.progress,
    error: job.error || null,
    result: job.state === 'done' ? job.result : null,
  };
}

export async function createPilotServer(options = {}) {
  const publicDir = options.publicDir || DEFAULT_PUBLIC_DIR;
  const allowPrivate = options.allowPrivate === true;
  const minDelayMs = options.minDelayMs ?? 350;
  const explicitDataDir = Boolean(options.dataDir || process.env.PILOT_DATA_DIR);
  const appRoot = path.resolve(__dirname, '..');
  let dataDir = '';
  if (explicitDataDir) {
    dataDir = path.resolve(options.dataDir || process.env.PILOT_DATA_DIR);
  } else {
    // 常规环境优先用 %LOCALAPPDATA%\BookSourcePilot；若打包后的程序在受限环境（例如某些
    // 沙箱/安全策略）下无法写入该位置，则退回到解压目录内的 data/，保证历史与归档仍可用。
    for (const candidate of [defaultDataDir(), path.join(appRoot, 'data')]) {
      if (await canUseDirectory(candidate)) { dataDir = path.resolve(candidate); break; }
    }
    if (!dataDir) dataDir = path.join(appRoot, 'data');
  }
  const historyStore = new HistoryStore({
    dataDir,
    maxWebsites: options.maxWebsiteHistory,
    maxSources: options.maxSourceHistory,
  });
  const jobs = new Map();
  let active = 0;
  const maxConcurrent = options.maxConcurrent ?? 2;
  let port = 0;
  let origin = '';

  const server = http.createServer(async (req, res) => {
    try {
      const expectedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      if (!expectedHosts.has(String(req.headers.host || '').toLowerCase())) {
        return json(res, 403, { error: '只接受通过本机地址访问的请求' });
      }
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname.startsWith('/api/')) {
        if (url.pathname === '/api/health') return json(res, 200, { ok: true, version: PILOT_VERSION, mode: 'local-pilot', allowPrivate, demoSites: options.demoSites || [], limitations: PILOT_LIMITATIONS });
        if (url.pathname === '/api/history') return json(res, 200, await historyStore.getState());
        const match = /^\/api\/jobs\/([a-f0-9-]+)$/.exec(url.pathname);
        if (match) {
          const job = jobs.get(match[1]);
          if (!job) return json(res, 404, { error: '任务不存在或已清理' });
          return json(res, 200, publicJob(job));
        }
        return json(res, 404, { error: '接口不存在' });
      }
      if (req.method === 'DELETE' && url.pathname === '/api/history') {
        if (!requireSameOriginJson(req, res, origin)) return;
        const body = await readJson(req, res);
        if (!body) return;
        const scope = body.scope ?? 'all';
        try {
          const summary = await historyStore.clear({ scope });
          return json(res, 200, { ok: true, ...summary, state: await historyStore.getState() });
        } catch (error) {
          if (error.code === 'INVALID_SCOPE') return json(res, 400, { error: error.message });
          throw error;
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        if (!requireSameOriginJson(req, res, origin)) return;
        const body = await readJson(req, res);
        if (!body) return;
        const target = String(body?.url ?? '').trim();
        if (!target || target.length > 2048) return json(res, 400, { error: '请输入 1 到 2048 个字符的网站网址' });
        const keyword = String(body?.keyword ?? '').trim();
        if (keyword.length > 40) return json(res, 400, { error: '测试关键词最多 40 个字符；也可以留空让工具自动挑选' });
        if (active >= maxConcurrent) return json(res, 429, { error: '当前已有分析任务正在进行，请等待完成后再试' });
        const job = {
          id: crypto.randomUUID(),
          state: 'running',
          url: target,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          keyword,
          progress: [],
          error: null,
          result: null,
        };
        jobs.set(job.id, job);
        active += 1;
        try { await historyStore.noteAnalyzeStart(job); } catch (historyError) { console.error('[history] start:', historyError?.message || historyError); }
        // 后台执行；前端轮询 /api/jobs/:id 获取进度与结果。
        (async () => {
          try {
            const analysisFetcher = new Fetcher({ allowPrivate, minDelayMs, maxRequests: options.analysisMaxRequests ?? 320 });
            const validatorFetcher = new Fetcher({ allowPrivate, minDelayMs, maxRequests: options.validationMaxRequests ?? 500 });
            const result = await generateBookSource(target, {
              fetcher: analysisFetcher,
              validatorFetcher,
              keyword,
              onProgress: (p) => {
                if (job.state !== 'running') return;
                const existingIndex = job.progress.findIndex((x) => x.id === p.id);
                const item = { ...p, at: new Date().toISOString() };
                if (existingIndex >= 0) job.progress[existingIndex] = item;
                else job.progress.push(item);
                job.progress = job.progress.slice(-12);
                job.updatedAt = new Date().toISOString();
              },
            });
            job.result = result;
            // 在对外显示“done”之前把历史/自动保存写完，避免前端刷新历史时出现竞态。
            try { await historyStore.noteAnalyzeDone({ job, result }); } catch (historyError) { console.error('[history] done:', historyError?.message || historyError); }
            job.state = 'done';
            job.updatedAt = new Date().toISOString();
          } catch (error) {
            try { await historyStore.noteAnalyzeDone({ job, result: null, error }); } catch (historyError) { console.error('[history] error:', historyError?.message || historyError); }
            job.state = 'error';
            job.error = error?.message || String(error);
            job.updatedAt = new Date().toISOString();
          } finally {
            active -= 1;
            // 仅保留最近的 15 个内存任务，不写盘。
            while (jobs.size > 15) {
              const first = jobs.keys().next().value;
              jobs.delete(first);
            }
          }
        })();
        return json(res, 202, { jobId: job.id });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method Not Allowed' });
      // 静态文件只提供 public 目录内白名单文件，不暴露文件系统。
      const relative = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const safe = path.posix.normalize(relative).replace(/^\/+/, '');
      if (!/^[A-Za-z0-9._/-]+$/.test(safe) || safe.includes('..')) return json(res, 404, { error: 'Not Found' });
      const target = path.join(publicDir, safe);
      if (!target.startsWith(publicDir + path.sep) && target !== publicDir) return json(res, 404, { error: 'Not Found' });
      let data;
      try {
        data = await fs.readFile(target);
      } catch {
        return json(res, 404, { error: 'Not Found' });
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      console.error('[server]', error);
      if (!res.headersSent) json(res, 500, { error: '本机服务出现异常' });
      else res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  origin = `http://127.0.0.1:${port}`;
  return {
    server, port, url: origin, allowPrivate, dataDir,
    close: async () => {
      for (const job of jobs.values()) if (job.state === 'running') job.state = 'cancelled';
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function isDirectRun() {
  return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isDirectRun()) {
  const args = process.argv.slice(2);
  const allowPrivate = args.includes('--allow-local-fixtures') || process.env.PILOT_ALLOW_LOCAL === '1';
  const portIndex = args.indexOf('--port');
  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : Number(process.env.PORT || 0);
  const instance = await createPilotServer({ port: Number.isFinite(port) ? port : 0, allowPrivate });
  console.log(`书源小助手（正式版 ${PILOT_VERSION}）已启动：${instance.url}`);
  if (allowPrivate) console.log('提示：当前为本地测试站演示模式（只应在本机测试使用）。');
  console.log('仅监听 127.0.0.1。按 Ctrl+C 结束。');
}
