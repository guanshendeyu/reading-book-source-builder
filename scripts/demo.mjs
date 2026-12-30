/**
 * 本地演示：启动一个只绑定 127.0.0.1 的原创测试站，再启动书源小助手（显式 allowPrivate 仅用于这个演示模式）。
 * 正式桌面启动（npm run desktop / 打包后的 exe）不会开启 allowPrivate，也不会带任何演示站点。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFixtureServer } from '../tests/fixture-server.mjs';
import { createPilotServer } from '../src/server.mjs';

const fixture = await startFixtureServer();
const demoDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'book-source-pilot-demo-'));
const demos = [
  { label: '清风书阁', href: '/qingfeng/', description: 'GET 搜索 · 语义化 HTML · 独立目录页' },
  { label: '寒山书社 · POST', href: '/hanshan/', description: 'POST 表单搜索 · 独立目录页' },
  { label: '竹语书斋 · GBK', href: '/bamboo/', description: 'GBK 编码 · GET · dl/dd 目录 · br 分段正文' },
  { label: '莲池文集 · 元数据', href: '/lotus/', description: 'og:novel 元数据详情 · 直接 anchor 搜索结果 · section 正文' },
  { label: '梅溪书院 · 倒序目录', href: '/plum/', description: '懒加载封面 · 页面倒序目录需自动加 - 前缀' },
  { label: '柳岸书屋 · 同页目录', href: '/willow/', description: '搜索项直接是 anchor · 详情页内含目录' },
  { label: '脚本搜索 · 应失败', href: '/jssearch/', description: '反例：只有静态外壳，首版应明确失败而不是伪造结果' },
];
const app = await createPilotServer({
  allowPrivate: true,
  minDelayMs: 0,
  dataDir: demoDataDir,
  demoSites: demos.map((d) => ({ label: d.label, url: fixture.url + d.href, description: d.description })),
});
console.log(`书源小助手演示模式：${app.startUrl}`);
console.log(`自建测试站（仅供演示）：${fixture.url}`);
console.log('演示模式允许访问本机测试站；关闭窗口或按 Ctrl+C 结束。');

if (process.argv.includes('--open')) {
  const command = process.platform === 'win32' ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', app.startUrl] : [app.startUrl];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

async function shutdown() {
  await app.close().catch(() => {});
  await fixture.close().catch(() => {});
  await fs.rm(demoDataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin?.on?.('end', () => {});
