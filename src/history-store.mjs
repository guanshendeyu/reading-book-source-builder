/**
 * 本机网站历史与书源历史存储。
 *
 * - 历史记录保存在 dataDir/history.json（Node 进程持有，页面刷新/临时 Edge profile 被清理后仍保留）。
 * - 不再自动把书源保存为独立 JSON 副本，也不再管理书源文件夹。
 * - 结果页的“复制书源”“下载 JSON”由用户明确点击触发；书源历史里的“复制”同样由用户触发。
 * - 旧版 history.json 中的 savedPath / saveError / filename / settings 字段会被忽略并清理。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const MAX_WEBSITE_HISTORY = 25;
export const MAX_SOURCE_HISTORY = 30;

export function defaultDataDir(env = process.env) {
  if (env.PILOT_DATA_DIR) return path.resolve(env.PILOT_DATA_DIR);
  if (process.platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'BookSourcePilot');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'BookSourcePilot');
  return path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'BookSourcePilot');
}

function canonicalKey(url) {
  try {
    const u = new URL(String(url));
    u.hash = '';
    return u.href;
  } catch {
    return String(url || '').trim();
  }
}

function hostOf(url) {
  try { return new URL(String(url)).hostname.replace(/^www\./i, ''); } catch { return ''; }
}

function cleanString(value, max = 500) {
  return String(value ?? '').replace(/\u0000/g, '').slice(0, max);
}

export class HistoryStore {
  constructor({ dataDir, maxWebsites = MAX_WEBSITE_HISTORY, maxSources = MAX_SOURCE_HISTORY } = {}) {
    if (!dataDir) throw new Error('HistoryStore 需要 dataDir');
    this.dataDir = path.resolve(dataDir);
    this.file = path.join(this.dataDir, 'history.json');
    this.maxWebsites = maxWebsites;
    this.maxSources = maxSources;
    this.state = null;
    this.loadPromise = null;
    this.queue = Promise.resolve();
  }

  async ensureLoaded() {
    if (!this.loadPromise) this.loadPromise = this._load();
    return this.loadPromise;
  }

  async _load() {
    const fresh = () => ({ version: 2, websites: [], sources: [] });
    let raw;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') { this.state = fresh(); return; }
      throw error;
    }
    try {
      const parsed = JSON.parse(raw);
      const state = fresh();
      if (Array.isArray(parsed.websites)) state.websites = parsed.websites.filter((x) => x && typeof x === 'object' && typeof x.url === 'string').slice(0, this.maxWebsites);
      if (Array.isArray(parsed.sources)) {
        state.sources = parsed.sources
          .filter((x) => x && typeof x === 'object' && x.source && typeof x.source === 'object')
          .slice(0, this.maxSources)
          .map((x) => {
            // 旧版记录可能带有自动保存文件的信息；现在不再保存副本，也不在接口里暴露这些字段。
            const { savedPath, saveError, filename, folder, ...rest } = x;
            return rest;
          });
      }
      this.state = state;
    } catch {
      // 文件损坏时保留一份备份，不影响工具继续使用；不在日志里打印历史内容。
      const backup = `${this.file}.corrupt-${Date.now()}.bak`;
      try { await fs.rename(this.file, backup); } catch { /* ignore */ }
      this.state = fresh();
    }
  }

  async _save() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const text = JSON.stringify(this.state, null, 2);
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, this.file);
  }

  /** 清空历史时一并清理本工具自己产生、可能仍含旧记录的历史备份和临时文件。 */
  async _removeOwnHistoryArtifacts() {
    const base = path.basename(this.file);
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ownArtifact = new RegExp(`^${escaped}\\.(?:corrupt-\\d+\\.bak|\\d+\\.[0-9a-f]+\\.tmp)$`);
    let names = [];
    try { names = await fs.readdir(this.dataDir); } catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
    let removed = 0;
    for (const name of names) {
      if (!ownArtifact.test(name)) continue;
      try { await fs.unlink(path.join(this.dataDir, name)); removed += 1; } catch (error) { if (error.code !== 'ENOENT') console.error('[history] backup cleanup:', error?.message || error); }
    }
    return removed;
  }

  _enqueue(fn) {
    const run = this.queue.then(async () => {
      await this.ensureLoaded();
      return fn();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async getState() {
    await this.ensureLoaded();
    return structuredClone({
      websites: this.state.websites,
      sources: this.state.sources,
      limits: { websites: this.maxWebsites, sources: this.maxSources },
    });
  }

  /** 分析任务刚创建时：记录网站（同网址去重并置顶），失败/中断的结果也算历史。 */
  async noteAnalyzeStart(job) {
    return this._enqueue(async () => {
      const now = new Date().toISOString();
      const key = canonicalKey(job.url);
      const existing = this.state.websites.find((x) => x.key === key || x.url === job.url);
      const record = existing || { id: crypto.randomUUID(), key, url: cleanString(job.url, 2048) };
      Object.assign(record, {
        url: cleanString(job.url, 2048),
        key,
        host: hostOf(job.url),
        jobId: job.id,
        status: 'running',
        keyword: cleanString(job.keyword || '', 40),
        error: '',
        errorMessage: '',
        updatedAt: now,
      });
      record.startedAt = now;
      if (!record.siteName) record.siteName = record.host || record.url;
      this.state.websites = [record, ...this.state.websites.filter((x) => x !== record)].slice(0, this.maxWebsites);
      await this._save();
      return structuredClone(record);
    });
  }

  /**
   * 任务结束后更新网站记录，并在生成通过/仅部分通过时写入书源历史（只保存到 history.json，不写独立 JSON 副本）。
   * 如果历史在任务进行期间被清空，不把已经删除的网站记录重新加回来；
   * 但任务在此之后才生成的新书源仍会进入书源历史（它是一次新的产出）。
   */
  async noteAnalyzeDone({ job, result = null, error = null } = {}) {
    return this._enqueue(async () => {
      const now = new Date().toISOString();
      const report = result?.report || null;
      const rec = this.state.websites.find((x) => x.jobId === job.id);
      if (rec) {
        if (report) {
          rec.status = ['passed', 'partial', 'failed'].includes(report.status) ? report.status : 'failed';
          rec.siteName = cleanString(report.siteName || rec.siteName || rec.host || rec.url, 120);
          rec.keyword = cleanString(report.keyword || rec.keyword || '', 40);
          rec.error = report.error?.code || '';
          rec.errorMessage = cleanString(report.error?.message || '', 240);
        } else {
          rec.status = 'failed';
          rec.error = error?.code || 'ERROR';
          rec.errorMessage = cleanString(error?.message || '分析任务未完成', 240);
        }
        rec.updatedAt = now;
      }
      let recorded = null;
      if (report && result?.source && report.status !== 'failed') {
        recorded = this._pushSourceRecord({ job, result, now });
      }
      await this._save();
      return recorded ? structuredClone(recorded) : null;
    });
  }

  _pushSourceRecord({ job, result, now }) {
    const report = result.report;
    const source = result.source;
    const record = {
      id: crypto.randomUUID(),
      jobId: job.id,
      siteName: cleanString(report.siteName || source.bookSourceName || '书源', 120),
      status: report.status,
      keyword: cleanString(report.keyword || '', 40),
      url: cleanString(report.finalEntryUrl || report.baseUrl || job.url, 2048),
      version: cleanString(report.version || '', 20),
      generatedAt: report.generatedAt || now,
      savedAt: now,
      source,
    };
    this.state.sources = [record, ...this.state.sources].slice(0, this.maxSources);
    return record;
  }

  /** 清空历史记录；不触碰任何文件。 */
  async clear({ scope = 'all' } = {}) {
    return this._enqueue(async () => {
      if (!['all', 'websites', 'sources'].includes(scope)) {
        throw Object.assign(new Error('scope 只支持 all、websites 或 sources'), { code: 'INVALID_SCOPE' });
      }
      const includeWebsites = scope === 'all' || scope === 'websites';
      const includeSources = scope === 'all' || scope === 'sources';
      const removed = { websites: 0, sources: 0 };
      if (includeWebsites) { removed.websites = this.state.websites.length; this.state.websites = []; }
      if (includeSources) { removed.sources = this.state.sources.length; this.state.sources = []; }
      await this._save();
      const purgedArtifacts = await this._removeOwnHistoryArtifacts();
      return { removed, purgedArtifacts };
    });
  }
}
