import dns from 'node:dns/promises';
import net from 'node:net';
import robotsParser from 'robots-parser';
import iconv from 'iconv-lite';
import { sleep } from './util.mjs';

export const PILOT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 LegadoSourcePilot/0.1';
export const ROBOTS_AGENT = 'LegadoSourcePilot';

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

export function isPrivateAddress(address) {
  const ip = String(address || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(ip)) {
    return V4_BLOCKS.some(([base, bits]) => inCidr4(ip, base, bits));
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(?:fe[89ab]|fc|fd|ff)/.test(ip);
  }
  return false;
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
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.requestCount = 0;
    this.lastRequestAt = new Map();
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
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      if (!this.allowPrivate) throw new PilotError('PRIVATE_ADDRESS', '为避免访问本机或内网资源，不能分析该地址；本工具只访问公网网站');
      return;
    }
    if (net.isIP(host)) {
      if (isPrivateAddress(host) && !this.allowPrivate) throw new PilotError('PRIVATE_ADDRESS', '为避免访问本机或内网资源，不能分析该地址；本工具只访问公网网站');
      return;
    }
    let addresses;
    try {
      addresses = await dns.lookup(host, { all: true, verbatim: true });
    } catch (error) {
      throw new PilotError('DNS_FAILED', `域名无法解析：${describeNetworkError(error)}`);
    }
    if (!addresses.length) throw new PilotError('DNS_FAILED', '域名没有可用的解析地址');
    if (!this.allowPrivate && addresses.some((x) => isPrivateAddress(x.address))) {
      throw new PilotError('PRIVATE_ADDRESS', '该域名解析到了本机或内网地址，出于安全原因不能分析');
    }
  }

  async _beforeRequest(origin) {
    this.requestCount += 1;
    if (this.requestCount > this.maxRequests) {
      throw new PilotError('REQUEST_BUDGET', `为避免给站点造成负担，本次分析最多请求 ${this.maxRequests} 次，已停止`);
    }
    const wait = Math.max(0, (this.lastRequestAt.get(origin) || 0) + this.minDelayMs - Date.now());
    if (wait > 0) await sleep(wait);
    this.lastRequestAt.set(origin, Date.now());
  }

  async _rawFetch(startUrl, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    if (!['GET', 'POST'].includes(method)) throw new PilotError('METHOD_NOT_ALLOWED', '本工具只支持 GET 或 POST 表单搜索');
    let current = startUrl;
    let body = options.body;
    let headers = { ...(options.headers || {}) };
    for (let hop = 0; hop <= this.maxRedirects; hop += 1) {
      await this.assertAllowedUrl(current);
      const origin = new URL(current).origin;
      await this._beforeRequest(origin);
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
        });
      } catch (error) {
        throw new PilotError('NETWORK', `无法打开目标页面：${describeNetworkError(error)}`, String(error?.cause?.code || ''));
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new PilotError('REDIRECT', '网站返回了重定向，但没有给出目标地址');
        if (hop === this.maxRedirects) throw new PilotError('REDIRECT_LOOP', '重定向次数过多，已停止访问');
        await response.body?.cancel().catch(() => {});
        current = new URL(location, current).href;
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
          // 常见表单重定向语义；不自动跨到不属于本站的落脚页之外，下一轮仍会校验域名和 URL 安全。
          if (response.status === 303 || response.status === 302) {
            method = 'GET';
            body = undefined;
            headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'content-type'));
          }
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
    // 先做地址安全校验（公网/协议/本机与内网拦截），再决定是否读取 robots.txt，避免向被拦截地址发请求。
    await this.assertAllowedUrl(url);
    if (!options.skipRobots) await this._assertRobotsAllowed(url);
    const res = await this._rawFetch(url, { method: 'GET' });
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
    await this.assertAllowedUrl(url);
    await this._assertRobotsAllowed(url);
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
    const res = await this._rawFetch(url, { method, body: textBody, headers });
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
