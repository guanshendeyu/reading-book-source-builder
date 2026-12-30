/**
 * 本机历史与书源归档存储。
 *
 * - 历史记录保存在 dataDir/history.json（由 Node 进程持有，页面刷新/临时 Edge profile 被清理后仍保留）。
 * - 生成成功的书源会另存一份单元素数组 JSON 到用户可配置的“书源文件夹”；
 *   旧记录超出上限时只裁剪记录，不删除文件夹里的历史文件。
 * - 清空记录默认不删文件；只有显式 deleteFiles=true 才删除本工具记录过、仍是 .json 的普通文件。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { toLegadoImportText } from '../public/export-format.js';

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

export function defaultSourcesDir(env = process.env) {
  if (env.PILOT_SOURCE_DIR) return path.resolve(env.PILOT_SOURCE_DIR);
  // 放在应用自己的本机数据目录下，避免 Documents 受系统保护（受控文件夹访问等）时 EPERM。
  return path.join(defaultDataDir(env), '书源');
}

function legacyDocumentsSourcesDir(env = process.env) {
  return path.join(env.USERPROFILE || os.homedir(), 'Documents', '书源小助手', '书源');
}

function legacyLocalAppDataSourcesDir(env = process.env) {
  if (process.platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'BookSourcePilot', '书源');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'BookSourcePilot', '书源');
  return path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'BookSourcePilot', '书源');
}

export function safeFileName(name) {
  return String(name || '书源')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 60) || '书源';
}

function localStamp(date) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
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
  constructor({ dataDir, defaultSourceDir, maxWebsites = MAX_WEBSITE_HISTORY, maxSources = MAX_SOURCE_HISTORY } = {}) {
    if (!dataDir) throw new Error('HistoryStore 需要 dataDir');
    this.dataDir = path.resolve(dataDir);
    this.file = path.join(this.dataDir, 'history.json');
    this.defaultSourceDir = path.resolve(defaultSourceDir || path.join(this.dataDir, '书源'));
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
    const fresh = () => ({
      version: 1,
      websites: [],
      sources: [],
      settings: { sourceDir: this.defaultSourceDir },
    });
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
      if (Array.isArray(parsed.sources)) state.sources = parsed.sources.filter((x) => x && typeof x === 'object' && x.source && typeof x.source === 'object').slice(0, this.maxSources);
      let migrated = false;
      if (parsed.settings && typeof parsed.settings.sourceDir === 'string' && parsed.settings.sourceDir.trim()) {
        state.settings.sourceDir = path.resolve(parsed.settings.sourceDir);
        // 旧版本的默认位置在 Documents 下。有些 Windows 安全策略会阻止本工具写入该位置；
        // 若用户没有改过（保存的仍是旧默认路径），自动迁移到新的默认位置；其它自定义路径保持不动。
        // 两个旧默认位置：1.0.2 的 Documents 路径与 1.0.4 的 LOCALAPPDATA 路径。
        const legacyDirs = [legacyDocumentsSourcesDir(), legacyLocalAppDataSourcesDir()].map((p) => path.resolve(p));
        const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
        const isOldDefault = legacyDirs.some((legacy) => samePath(state.settings.sourceDir, legacy));
        if (isOldDefault && !samePath(state.settings.sourceDir, this.defaultSourceDir)) {
          state.settings.sourceDir = this.defaultSourceDir;
          migrated = true;
        }
      }
      this.state = state;
      if (migrated) {
        try { await this._save(); } catch { /* 下次保存时重试 */ }
      }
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
      settings: {
        sourceDir: this.state.settings.sourceDir || this.defaultSourceDir,
        defaultSourceDir: this.defaultSourceDir,
      },
      limits: { websites: this.maxWebsites, sources: this.maxSources },
    });
  }

  async getSourceDir() {
    await this.ensureLoaded();
    return this.state.settings.sourceDir || this.defaultSourceDir;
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
   * 任务结束后更新网站记录并保存书源副本。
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
      let saved = null;
      if (report && result?.source && report.status !== 'failed') {
        try {
          saved = await this._saveSourceRecord({ job, result, now });
        } catch (saveError) {
          console.error('[history] source archive error:', saveError?.message || saveError);
        }
      }
      await this._save();
      return saved ? structuredClone(saved) : null;
    });
  }

  async _saveSourceRecord({ job, result, now }) {
    const report = result.report;
    const source = result.source;
    const siteName = cleanString(report.siteName || source.bookSourceName || '书源', 120);
    const base = safeFileName(siteName);
    const draft = report.status !== 'passed';
    const suffix = draft ? '-草稿' : '';
    const stamp = localStamp(report.generatedAt || now);
    const folder = this.state.settings.sourceDir || this.defaultSourceDir;
    let text;
    try { text = toLegadoImportText(source); } catch (error) {
      text = '';
      return this._pushSourceRecord({
        job, report, source, now, siteName, folder, filename: `${base}-${stamp}${suffix}.json`, savedPath: '',
        saveError: `导出的书源无法序列化：${error.message}`,
      });
    }
    let filename = '';
    let savedPath = '';
    let saveError = '';
    try {
      await fs.mkdir(folder, { recursive: true });
      for (let n = 0; n < 100; n += 1) {
        const candidate = `${base}-${stamp}${suffix}${n === 0 ? '' : `-${n + 1}`}.json`;
        try {
          await fs.writeFile(path.join(folder, candidate), text, { encoding: 'utf8', flag: 'wx' });
          filename = candidate;
          savedPath = path.join(folder, candidate);
          break;
        } catch (error) {
          if (error.code === 'EEXIST') continue;
          throw error;
        }
      }
      if (!savedPath) throw new Error('同名书源文件过多');
    } catch (error) {
      filename = `${base}-${stamp}${suffix}.json`;
      savedPath = '';
      saveError = cleanString(error?.message || String(error), 240);
    }
    return this._pushSourceRecord({ job, report, source, now, siteName, folder, filename, savedPath, saveError });
  }

  _pushSourceRecord({ job, report, source, now, siteName, folder, filename, savedPath, saveError }) {
    const record = {
      id: crypto.randomUUID(),
      jobId: job.id,
      siteName,
      status: report.status,
      keyword: cleanString(report.keyword || '', 40),
      url: cleanString(report.finalEntryUrl || report.baseUrl || job.url, 2048),
      version: cleanString(report.version || '', 20),
      generatedAt: report.generatedAt || now,
      savedAt: now,
      filename,
      savedPath,
      saveError: saveError || '',
      source,
    };
    this.state.sources = [record, ...this.state.sources].slice(0, this.maxSources);
    return record;
  }

  async setSourceDir(dir) {
    return this._enqueue(async () => {
      const raw = String(dir ?? '').trim();
      if (!raw || raw.length > 1000 || raw.includes('\u0000')) {
        throw Object.assign(new Error('请选择一个有效的本机文件夹路径'), { code: 'SOURCE_DIR_INVALID' });
      }
      const resolved = path.resolve(raw);
      try {
        const st = await fs.stat(resolved);
        if (!st.isDirectory()) throw new Error('这不是一个文件夹');
      } catch (error) {
        if (error.code === 'ENOENT') await fs.mkdir(resolved, { recursive: true });
        else throw error;
      }
      const probe = path.join(resolved, `.pilot-write-test-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
      try {
        await fs.writeFile(probe, 'ok', 'utf8');
      } catch (error) {
        throw Object.assign(new Error(`无法写入这个文件夹（${error.code || error.message}）。如果该位置受系统保护（如“文档”等），请选择其它文件夹或使用默认位置`), { code: 'SOURCE_DIR_INVALID' });
      } finally {
        try { await fs.unlink(probe); } catch { /* ignore */ }
      }
      this.state.settings.sourceDir = resolved;
      await this._save();
      return this.getState();
    });
  }

  async resetSourceDir() {
    return this.setSourceDir(this.defaultSourceDir);
  }

  /** 清空记录。deleteFiles=true 时仅删除本工具记录过、后缀为 .json 的普通文件。 */
  async clear({ scope = 'all', deleteFiles = false } = {}) {
    return this._enqueue(async () => {
      if (!['all', 'websites', 'sources'].includes(scope)) {
        throw Object.assign(new Error('scope 只支持 all、websites 或 sources'), { code: 'INVALID_SCOPE' });
      }
      const includeWebsites = scope === 'all' || scope === 'websites';
      const includeSources = scope === 'all' || scope === 'sources';
      const removed = { websites: 0, sources: 0 };
      let paths = [];
      if (includeWebsites) { removed.websites = this.state.websites.length; this.state.websites = []; }
      if (includeSources) {
        removed.sources = this.state.sources.length;
        if (deleteFiles) paths = this.state.sources.map((s) => s.savedPath).filter(Boolean);
        this.state.sources = [];
      }
      await this._save();
      let deletedFiles = 0;
      const fileErrors = [];
      for (const p of [...new Set(paths)]) {
        try {
          const st = await fs.lstat(p);
          if (!st.isFile() || path.extname(p).toLowerCase() !== '.json') {
            fileErrors.push(`${path.basename(p)}：不是可删除的 JSON 文件`);
            continue;
          }
          await fs.unlink(p);
          deletedFiles += 1;
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          fileErrors.push(`${path.basename(p)}：${error.message}`);
        }
      }
      return { removed, deletedFiles, fileErrors: fileErrors.slice(0, 10) };
    });
  }
}
