/**
 * 仅为本机窗口/浏览器提供本地服务的入口；正式窗口使用，默认不允许本机/内网目标。
 * 参数：--port <端口>（0 表示随机空闲端口）。只有 PILOT_LAUNCH_TEST_MODE=1 且
 * PILOT_LAUNCH_ALLOW_LOCAL=1 才放行本机测试站（仅窗口自动化测试）。
 */
import { createPilotServer } from './server.mjs';
import { PILOT_VERSION } from './core/generate.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--port');
const requested = at >= 0 ? Number(args[at + 1]) : 0;
const port = Number.isInteger(requested) && requested >= 0 && requested < 65536 ? requested : 0;
const allowPrivate = process.env.PILOT_LAUNCH_TEST_MODE === '1' && process.env.PILOT_LAUNCH_ALLOW_LOCAL === '1';
const apiToken = process.env.PILOT_API_TOKEN && /^[A-Za-z0-9_-]{24,}$/.test(process.env.PILOT_API_TOKEN) ? process.env.PILOT_API_TOKEN : undefined;
const bootNonce = process.env.PILOT_BOOT_NONCE && /^[a-f0-9]{32}$/i.test(process.env.PILOT_BOOT_NONCE) ? process.env.PILOT_BOOT_NONCE : undefined;
const server = await createPilotServer({ port, allowPrivate, minDelayMs: 450, apiToken, bootNonce });
console.log(`BOOKSOURCE_WINDOW_READY ${server.url} ${PILOT_VERSION}`);

async function stop() {
  try { await server.close(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.stdin?.on?.('end', stop);
