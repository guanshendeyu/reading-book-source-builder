/**
 * 对“Edge 应用窗口 + 内置 Node 启动器”做真实冒烟：
 * 启动原创 fixture 站和 window-launcher.mjs（仅测试时显式允许本机），通过 CDP 连接实际应用窗口，
 * 在里面输入网址→开始制作→等待本地全链路通过→截图→关闭窗口。
 * 运行：node scripts/window-smoke.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright-core';
import { startFixtureServer } from '../tests/fixture-server.mjs';

const root = process.cwd();
const outDir = path.resolve('artifacts', 'ui');
await fs.mkdir(outDir, { recursive: true });
const fixture = await startFixtureServer();
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});
const packageVersion = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const packageDir = path.join(root, 'dist', `书源小助手-${packageVersion}`);
const cdpPort = await freePort();
const smokeDataDir = path.join(outDir, 'smoke-data');
await fs.rm(smokeDataDir, { recursive: true, force: true });
const env = {
  ...process.env,
  PILOT_LAUNCH_TEST_MODE: '1', PILOT_LAUNCH_ALLOW_LOCAL: '1', PILOT_LAUNCH_CDP_PORT: String(cdpPort), PILOT_LAUNCH_QUIET: '1',
  PILOT_DATA_DIR: smokeDataDir,
};
delete env.PILOT_SOURCE_DIR;
delete env.ELECTRON_RUN_AS_NODE;
const packaged = process.argv.includes('--packaged');
const vbsMode = process.argv.includes('--vbs');
let launcher;
if (vbsMode) {
  // 走实际交付入口：VBS -> PowerShell 宿主 -> 随包 node 服务 + Edge 应用窗口。
  launcher = spawn('cscript.exe', ['//nologo', path.join(packageDir, '书源小助手.vbs')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
} else {
  const launcherNode = packaged ? path.join(packageDir, 'runtime', 'node.exe') : process.execPath;
  const launcherEntry = packaged ? path.join(packageDir, 'resources', 'app', 'src', 'window-launcher.mjs') : path.join(root, 'src', 'window-launcher.mjs');
  launcher = spawn(launcherNode, [launcherEntry], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}
let launcherErr = '';
launcher.stderr.on('data', (c) => { launcherErr += c.toString(); if (process.env.PILOT_LAUNCH_EDGE_DEBUG === '1') process.stderr.write(c); });
let browser;
try {
  // 等 CDP 端口就绪
  let connected = false;
  for (let i = 0; i < 50; i += 1) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
      connected = true;
      break;
    } catch { await new Promise((r) => setTimeout(r, 300)); }
  }
  if (!connected) throw new Error('无法连接应用窗口 CDP：' + launcherErr);
  const contexts = browser.contexts();
  let page;
  for (let i = 0; i < 40 && !page; i += 1) {
    for (const ctx of contexts) for (const p of ctx.pages()) {
      try { if ((await p.title()).includes('书源小助手')) page = p; } catch { /* loading */ }
    }
    if (!page) await new Promise((r) => setTimeout(r, 250));
  }
  if (!page) {
    const pages = contexts.flatMap((ctx) => ctx.pages());
    page = pages.find((p) => p.url().startsWith('http://127.0.0.1')) || pages[0];
  }
  if (!page) throw new Error('没有找到应用窗口页面');
  await page.waitForSelector('#site-url', { timeout: 15000 });
  await page.waitForTimeout(2500);
  const popupPages = browser.contexts().flatMap((ctx) => ctx.pages()).map((p) => p.url()).filter((u) => /sync[-_]?confirmation|edge:\/\/sync|welcome|first[-_]?run/i.test(u));
  if (popupPages.length) throw new Error('Edge 弹出了首次运行/同步提示页面：' + popupPages.join(', '));
  console.log('window title:', await page.title());
  console.log('window url:', page.url());
  const health = await page.evaluate(async () => (await fetch('/api/health')).json());
  console.log('health:', JSON.stringify({ allowPrivate: health.allowPrivate, demoSites: health.demoSites?.length || 0, version: health.version }));
  if (health.allowPrivate !== true) throw new Error('window-smoke 测试环境应显式允许本机 fixture');
  await page.screenshot({ path: path.join(outDir, 'window-home.png'), fullPage: true });
  await page.locator('#site-url').fill(`${fixture.url}/qingfeng/`);
  await page.locator('#start-btn').click();
  await page.waitForSelector('.result-card.passed, .result-card.partial, .result-card.failed', { timeout: 40000 });
  console.log('window result:', await page.locator('.result-title').innerText());
  console.log('window summary:', await page.locator('.result-summary').innerText());
  if (await page.locator('.result-card.passed').count() !== 1) throw new Error('应用窗口中的正例未通过');
  await page.screenshot({ path: path.join(outDir, 'window-result.png'), fullPage: true });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByRole('button', { name: '下载 JSON', exact: true }).click()]);
  const dest = path.join(outDir, 'window-downloaded-source.json');
  await download.saveAs(dest);
  const exported = JSON.parse(await fs.readFile(dest, 'utf8'));
  if (!Array.isArray(exported) || exported.length !== 1) throw new Error('窗口下载的 JSON 根必须是单元素数组');
  const source = exported[0];
  console.log('window download:', download.suggestedFilename(), 'bytes', (await fs.stat(dest)).size, 'type', source.bookSourceType, 'array=true');
  if (source.bookSourceType !== 0 || !source.ruleSearch.bookList.startsWith('@css:')) throw new Error('下载的规则不符合预期');
  // 关闭整个测试窗口（Edge 应用模式进程）
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Browser.close').catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  if (vbsMode) {
    // cscript 立即返回；给它启动的 PowerShell 宿主留出清理时间，不杀用户的其它程序。
    await new Promise((r) => setTimeout(r, 2500));
  } else {
    await new Promise((resolve) => { if (launcher.exitCode !== null) resolve(); else { launcher.once('exit', resolve); setTimeout(() => { try { launcher.kill(); } catch {} resolve(); }, 7000); } });
  }
  await fixture.close();
}
console.log('window smoke complete');
