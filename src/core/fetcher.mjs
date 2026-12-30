import dns from 'node:dns/promises';
import net from 'node:net';
import robotsParser from 'robots-parser';
import iconv from 'iconv-lite';
import { Agent, fetch as undiciFetch } from 'undici';
import { sleep } from './util.mjs';

export const PILOT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 LegadoSourcePilot/1.0.3.123019';
export const ROBOTS_AGENT = 'LegadoSourcePilot';

// 进程级、按 origin 的限速队列：同一 origin 的所有 Fetcher/任务共享请求节奏。
// 关键是“预约槽位”在等待前就串成 promise 链，不能让多个并发调用同时读到旧时间后一起醒来。
const originRateQueues = new Map();
const originLastRequestAt = new Map();
async function reserveOriginSlot(origin, minDelayMs) {
  const previous = originRateQueues.get(origin) || Promise.resolve();
  const current = previous.then(async () => {
    const wait = Math.max(0, (originLastRequestAt.get(origin) || 0) + minDelayMs - Date.now());
    if (wait > 0) await sleep(wait);
    originLastRequestAt.set(origin, Date.now());
  });
  originRateQueues.set(origin, current.catch(() => {}));
  await current;
}

export class PilotError extends Error {
  constructor(code, message, detail = '') {
    super(message);
    this.name = 'PilotError';
    this.code = code;
    this.detail = detail;
  }
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, x) => ((acc << 8) | Number(x)) >>> 0, 0);
}

function inCidr4(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/**
 * 解析 IPv6 文本为 128 位整数。支持 :: 压缩与末尾点分 IPv4（如 ::ffff:127.0.0.1）；
 * 带 zone 或格式异常时返回 null，由调用方按“不可用地址”保守处理。
 */
function parseIPv6(address) {
  let text = String(address || '').trim().toLowerCase();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  if (text.includes('%')) return null;
  if (!net.isIPv6(text)) return null;
  if (text.includes('.')) {
    const at = text.lastIndexOf(':');
    const v4 = text.slice(at + 1);
    if (at < 0 || !net.isIPv4(v4)) return null;
    const n = ipv4ToInt(v4);
    text = text.slice(0, at + 1) + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2
    ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    : left;
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

// 只有在 2000::/3 全球单播范围内才可能是公网地址；其余（含 ULA、链路本地、组播、
// IPv4-compatible ::/96、NAT64 等）全部拒绝。这里再排除 2000::/3 中的特殊用途网段。
const V6_BLOCKS = [
  ['100::', 64], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['3ffe::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
].map(([base, bits]) => [parseIPv6(base), bits]);

function inCidr6(ip, base, bits) {
  if (base === null) return false;
  if (bits <= 0) return true;
  const shift = BigInt(128 - bits);
  return (ip >> shift) === (base >> shift);
}

export function isPrivateAddress(address) {
  const ip = String(address || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(ip)) {
    return V4_BLOCKS.some(([base, bits]) => inCidr4(ip, base, bits));
  }
  if (net.isIPv6(ip)) {
    const value = parseIPv6(ip);
    if (value === null) return true;
    const top96 = value >> 32n;
    // IPv4-mapped 的十六进制（::ffff:7f00:1）与点分写法等价，必须还原成 IPv4 后判断。
    if (top96 === 0xffffn) {
      const n = Number(value & 0xffffffffn);
      return isPrivateAddress(`${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`);
    }
    // 已废弃的 IPv4-compatible ::/96（包含 ::、::1、::7f00:1）一律拒绝。
    if (top96 === 0n) return true;
    // 只允许全球单播 2000::/3；不在此范围的 ULA/链路本地/组播等全部视为私有。
    if ((value >> 125n) !== 1n) return true;
    return V6_BLOCKS.some(([base, bits]) => inCidr6(value, base, bits));
  }
  return false;
}

/** 将已验证的地址还原为可交给 net.connect 的规范形式（mapped IPv4 转成 IPv4）。 */
export function normalizeResolvedAddress(address, family) {
  const raw = String(address || '').trim();
  if (net.isIPv4(raw)) return { address: raw, family: 4 };
  if (net.isIPv6(raw)) {
    const value = parseIPv6(raw);
    if (value !== null && (value >> 32n) === 0xffffn) {
      const n = Number(value & 0xffffffffn);
      return { address: `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`, family: 4 };
    }
    return { address: raw, family: Number(family) === 4 ? 4 : 6 };
  }
  return null;
}

/**
 * 为单次请求构造一个只返回“已经 DNS 校验过的地址”的 lookup。
 * 连接阶段不会再解析域名，因此攻击者无法通过第一次返回公网、第二次返回内网的 DNS
 * 重绑定把请求带进私网；同时保留全部已验证地址，兼容 A/AAAA 双栈与失败回退。
 */
export function createPinnedLookup(addresses) {
  const pinned = (addresses || [])
    .map((x) => (typeof x === 'string'
      ? normalizeResolvedAddress(x, net.isIP(x))
      : normalizeResolvedAddress(x?.address, x?.family)))
    .filter(Boolean);
  return function pinnedLookup(hostname, options, callback) {
    let family = 0;
    let all = false;
    if (typeof options === 'number') family = options;
    else if (options && typeof options === 'object') {
      family = Number(options.family) || 0;
      all = options.all === true;
    }
    const candidates = family === 4 || family === 6
      ? pinned.filter((x) => x.family === family)
      : pinned;
    if (!candidates.length) {
      const error = new Error(`没有已验证的可用地址：${hostname}`);
      error.code = 'ENOTFOUND';
      process.nextTick(callback, error);
      return;
    }
    if (all) process.nextTick(callback, null, candidates.map((x) => ({ ...x })));
    else process.nextTick(callback, null, candidates[0].address, candidates[0].family);
  };
}

function charsetFromContentType(contentType) {
  const m = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(String(contentType || ''));
  return m ? m[1].trim().toLowerCase() : '';
}

export function normalizeCharset(name) {
  const c = String(name || '').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (!c) return 'utf-8';
  if (['gb2312', 'gbk', 'gb18030', 'x-gbk', 'gb_2312-80'].includes(c)) return 'gb18030';
  if (['utf8', 'utf-8'].includes(c)) return 'utf-8';
  if (['big5', 'big-5', 'big5-hkscs', 'x-x-big5'].includes(c)) return 'big5';
  return c;
}

export function detectCharset(buffer, contentType) {
  const fromHeader = charsetFromContentType(contentType);
  if (fromHeader) return normalizeCharset(fromHeader);
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return 'utf-8';
  const sniff = buffer.subarray(0, 4096).toString('latin1');
  const m = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_\-]+)/i.exec(sniff);
  if (m) return normalizeCharset(m[1]);
  return 'utf-8';
}

export function decodeBody(buffer, contentType) {
  const charset = detectCharset(buffer, contentType);
  if (!iconv.encodingExists(charset)) {
    return { text: buffer.toString('utf8'), charset: 'utf-8', warning: `不支持的页面编码 ${charset}，按 UTF-8 尝试` };
  }
  return { text: iconv.decode(buffer, charset), charset };
}

function describeNetworkError(error) {
  const cause = error?.cause || error;
  const code = cause?.code || '';
  const map = {
    ENOTFOUND: '域名无法解析', ECONNREFUSED: '目标服务器拒绝连接', ECONNRESET: '连接被目标服务器重置',
    ETIMEDOUT: '连接超时', UND_ERR_CONNECT_TIMEOUT: '连接超时', UND_ERR_HEADERS_TIMEOUT: '等待响应超时',
    UND_ERR_BODY_TIMEOUT: '读取页面超时', CERT_HAS_EXPIRED: '网站证书已过期', DEPTH_ZERO_SELF_SIGNED_CERT: '网站证书不受信任',
    ERR_TLS_CERT_ALTNAME_INVALID: '网站证书与域名不匹配',
  };
  return map[code] || cause?.message || error?.message || '网络请求失败';
}

/**
 * 只做公开网页的低频、只读访问：
 * - 仅允许公网 HTTP(S)，每次重定向重新校验（测试站可用 allowPrivate 显式放行）；
 * - 读取并遵守 robots.txt；不自动登录、不携带 Cookie、不处理验证码、不绕过访问控制；
 * - 单一站点串行限速，限制响应体大小、重定向次数和本次分析请求总数。
 */
export class Fetcher {
  constructor(options = {}) {
    this.userAgent = options.userAgent || PILOT_UA;
    this.allowPrivate = options.allowPrivate === true;
    this.minDelayMs = options.minDelayMs ?? 450;
    this.timeoutMs = options.timeoutMs ?? 18000;
    this.maxBytes = options.maxBytes ?? 3 * 1024 * 1024;
    this.maxRedirects = options.maxRedirects ?? 5;
    this.maxRequests = options.maxRequests ?? 320;
    this.respectRobots = options.respectRobots !== false;
    // 使用与 Agent 同一版本的 undici fetch，避免 Node 22/24/26 自带 fetch 的 undici 版本
    // 与本包安装的 undici Agent 不匹配（固定 DNS 地址必须由同一调度器执行）。
    this.fetchImpl = options.fetchImpl || undiciFetch;
    this.requestCount = 0;
    this.robotsCache = new Map();
    this.activity = [];
  }

  async assertAllowedUrl(rawUrl) {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new PilotError('INVALID_URL', '网址格式不正确');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new PilotError('INVALID_URL', '只允许访问 http:// 或 https:// 地址');
    if (url.username || url.password) throw new PilotError('INVALID_URL', '不允许访问包含用户名或密码的网址');
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!this.allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))) {
      throw new PilotError('PRIVATE_ADDRESS', '为避免访问本机或内网资源，不能分析该地址；本工具只访问公网网站');
    }
    let addresses;
    const ipFamily = net.isIP(host);
    if (ipFamily) {
      if (isPrivateAddress(host) && !this.allowPrivate) {
        throw new PilotError('PRIVATE_ADDRESS', '为避免访问本机或内网资源，不能分析该地址；本工具只访问公网网站');
      }
      addresses = [{ address: host, family: ipFamily }];
    } else {
      try {
        addresses = await dns.lookup(host, { all: true, verbatim: true });
      } catch (error) {
        throw new PilotError('DNS_FAILED', `域名无法解析：${describeNetworkError(error)}`);
      }
      if (!addresses.length) throw new PilotError('DNS_FAILED', '域名没有可用的解析地址');
    }
    // 注意：这里校验的是本次解析返回的全部地址。后续连接必须复用这个结果（见 createPinnedLookup），
    // 不能重新解析域名，否则会留下 DNS 重绑定窗口。
    if (!this.allowPrivate && addresses.some((x) => isPrivateAddress(x.address))) {
      throw new PilotError('PRIVATE_ADDRESS', '该域名解析到了本机或内网地址，出于安全原因不能分析');
    }
    const pinned = addresses
      .map((x) => normalizeResolvedAddress(x.address, x.family))
      .filter(Boolean);
    if (!pinned.length) throw new PilotError('DNS_FAILED', '域名没有可用的解析地址');
    return pinned;
  }

  async _beforeRequest(origin) {
    this.requestCount += 1;
    if (this.requestCount > this.maxRequests) {
      throw new PilotError('REQUEST_BUDGET', `为避免给站点造成负担，本次分析最多请求 ${this.maxRequests} 次，已停止`);
    }
    await reserveOriginSlot(origin, this.minDelayMs);
  }

  async _rawFetch(startUrl, options = {}) {
    let method = String(options.method || 'GET').toUpperCase();
    if (!['GET', 'POST'].includes(method)) throw new PilotError('METHOD_NOT_ALLOWED', '本工具只支持 GET 或 POST 表单搜索');
    let current = startUrl;
    let body = options.body;
    let headers = { ...(options.headers || {}) };
    const checkRobots = options.checkRobots === true;
    for (let hop = 0; hop <= this.maxRedirects; hop += 1) {
      const pinnedAddresses = await this.assertAllowedUrl(current);
      const origin = new URL(current).origin;
      // robots 许可按每一跳重新检查：初始允许页 30x 到禁止路径/其它站点时也不能绕过。
      // robots.txt 自身的请求使用 checkRobots=false，避免递归。
      if (checkRobots) await this._assertRobotsAllowed(current);
      await this._beforeRequest(origin);
      // 每次请求（包括每一次重定向）都使用只包含本次已校验地址的连接，禁止重新 DNS 解析。
      // 这样既保留 A/AAAA 多地址回退，也封死“校验时公网、连接时内网”的 DNS rebinding。
      const dispatcher = new Agent({ connect: { lookup: createPinnedLookup(pinnedAddresses) } });
      try {
        let response;
        try {
          response = await this.fetchImpl(current, {
            method,
            redirect: 'manual',
            body,
            headers: {
              'User-Agent': this.userAgent,
              'Accept': 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
              'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.5',
              ...headers,
            },
            signal: AbortSignal.timeout(this.timeoutMs),
            dispatcher,
          });
        } catch (error) {
          throw new PilotError('NETWORK', `无法打开目标页面：${describeNetworkError(error)}`, String(error?.cause?.code || ''));
        }
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          if (!location) throw new PilotError('REDIRECT', '网站返回了重定向，但没有给出目标地址');
          if (hop === this.maxRedirects) throw new PilotError('REDIRECT_LOOP', '重定向次数过多，已停止访问');
          await response.body?.cancel().catch(() => {});
          const redirectTo = new URL(location, current).href;
          this.activity.push({ url: current, method, status: response.status, bytes: 0, redirectTo });
          if (new URL(current).protocol === 'https:' && new URL(redirectTo).protocol === 'http:') {
            throw new PilotError('INSECURE_REDIRECT', '网站要求从 HTTPS 降级到 HTTP，出于安全原因已停止访问');
          }
          current = redirectTo;
          if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
            // 301/302/303 的 POST 重定向按浏览器/规范语义改为 GET，并丢弃表单正文与实体头，
            // 不能把搜索词或页面隐藏字段转发到重定向目标；下一轮仍会做公网/robots 校验。
            method = 'GET';
            body = undefined;
            headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !['content-type', 'content-length'].includes(k.toLowerCase())));
          }
          continue;
        }
        const chunks = [];
        let total = 0;
        try {
          if (response.body) {
            for await (const chunk of response.body) {
              total += chunk.byteLength;
              if (total > this.maxBytes) {
                await response.body.cancel().catch(() => {});
                throw new PilotError('RESPONSE_TOO_LARGE', `页面内容超过 ${Math.round(this.maxBytes / 1024 / 1024)} MB 上限，已停止读取`);
              }
              chunks.push(Buffer.from(chunk));
            }
          }
        } catch (error) {
          if (error instanceof PilotError) throw error;
          throw new PilotError('READ_ERROR', `读取页面内容失败：${describeNetworkError(error)}`);
        }
        const buffer = Buffer.concat(chunks, total);
        this.activity.push({ url: current, method, status: response.status, bytes: total });
        return {
          finalUrl: current,
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          buffer,
          contentType: response.headers.get('content-type') || '',
        };
      } finally {
        await dispatcher.close().catch(() => {});
      }
    }
    throw new PilotError('REDIRECT_LOOP', '重定向次数过多，已停止访问');
  }

  async _robotsFor(url) {
    if (!this.respectRobots) return null;
    const origin = new URL(url).origin;
    if (this.robotsCache.has(origin)) return this.robotsCache.get(origin);
    let parsed = null;
    let unavailable = '';
    try {
      const res = await this._rawFetch(new URL('/robots.txt', origin).href, { headers: { Accept: 'text/plain,*/*;q=0.5' } });
      if (res.status >= 200 && res.status < 300) {
        parsed = robotsParser(new URL('/robots.txt', origin).href, decodeBody(res.buffer, res.contentType || 'text/plain').text);
      } else if ([401, 403, 429].includes(res.status) || res.status >= 500) {
        unavailable = `robots.txt 返回 HTTP ${res.status}，无法确认自动访问许可`;
      }
      // 404/410 等：没有 robots.txt 规则，可以继续。其他 4xx 按无法确认处理为“无规则”。
    } catch (error) {
      if (error instanceof PilotError && ['PRIVATE_ADDRESS', 'INVALID_URL'].includes(error.code)) throw error;
      unavailable = `读取 robots.txt 失败：${error.message}`;
    }
    const entry = { parsed, unavailable };
    this.robotsCache.set(origin, entry);
    return entry;
  }

  async _assertRobotsAllowed(url) {
    const robots = await this._robotsFor(url);
    if (robots?.unavailable) throw new PilotError('ROBOTS_UNAVAILABLE', `出于合规考虑已停止：${robots.unavailable}`);
    if (robots?.parsed && robots.parsed.isAllowed(url, ROBOTS_AGENT) === false) {
      throw new PilotError('ROBOTS_DISALLOWED', '该页面的 robots.txt 不允许自动访问，已停止；不会绕过站点规则');
    }
  }

  async getPage(rawUrl, options = {}) {
    const url = new URL(rawUrl).href;
    // 地址安全校验与 robots 按每一跳在 _rawFetch 内完成（先公网校验，再决定是否读取 robots）。
    const res = await this._rawFetch(url, { method: 'GET', checkRobots: !options.skipRobots });
    if (res.status < 200 || res.status >= 300) {
      throw new PilotError('HTTP_ERROR', `目标页面返回 HTTP ${res.status}，无法分析`, `HTTP ${res.status}`);
    }
    const type = String(res.contentType || '').toLowerCase();
    if (type && !type.includes('html') && !type.includes('xhtml') && !type.includes('text/plain') && !type.includes('xml')) {
      throw new PilotError('NOT_HTML', `目标页面不是网页（Content-Type: ${res.contentType}），本工具只处理公开 HTML 页面`);
    }
    const decoded = decodeBody(res.buffer, res.contentType);
    return { url: res.finalUrl, status: res.status, html: decoded.text, charset: decoded.charset, bytes: res.buffer.length };
  }

  async submitForm(url, { method = 'GET', body, charset } = {}) {
    let textBody = body;
    let headers = {};
    if (String(method).toUpperCase() === 'POST') {
      let bytesBody = Buffer.from(String(body || ''), 'latin1');
      if (charset && !/^utf-?8$/i.test(charset)) {
        bytesBody = Buffer.from(String(body || ''), 'latin1');
      }
      textBody = bytesBody;
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else {
      textBody = undefined;
    }
    const res = await this._rawFetch(url, { method, body: textBody, headers, checkRobots: true });
    if (res.status < 200 || res.status >= 300) throw new PilotError('HTTP_ERROR', `搜索请求返回 HTTP ${res.status}`, `HTTP ${res.status}`);
    const decoded = decodeBody(res.buffer, res.contentType);
    return { url: res.finalUrl, status: res.status, html: decoded.text, charset: decoded.charset };
  }

  summary() {
    return { requests: this.requestCount, activity: this.activity };
  }
}

export function describeError(error) {
  if (error instanceof PilotError) return { code: error.code, message: error.message };
  return { code: 'UNEXPECTED', message: '处理过程中出现异常：' + (error?.message || String(error)) };
}
