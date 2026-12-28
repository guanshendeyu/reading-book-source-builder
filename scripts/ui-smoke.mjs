/**
 * 用系统 Edge + Playwright Core 对本地演示页面做一次真实交互冒烟：
 * 打开首页 → 点“清风书阁” → 等本地全链路通过 → 复制/下载 JSON → 跑“脚本搜索”反例。
 * 运行：演示服务已启动后，设置 APP_URL 并执行本文件；截图输出到 artifacts/ui/。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

const appUrl = process.env.APP_URL || 'http://127.0.0.1:51679';
const edgePath = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const outDir = path.resolve('artifacts', 'ui');
await fs.mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: edgePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1020 }, deviceScaleFactor: 1, locale: 'zh-CN', acceptDownloads: true });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: appUrl }).catch(() => {});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(e.message));

const log = (...args) => console.log(...args);
await page.goto(appUrl, { waitUntil: 'networkidle' });
await page.screenshot({ path: path.join(outDir, 'home.png'), fullPage: true });
log('home title:', await page.title());
log('demo buttons:', await page.locator('.demo-btn').count());

// 正例：清风书阁
await page.locator('.demo-btn', { hasText: '清风书阁' }).click();
await page.waitForSelector('.result-card.passed, .result-card.partial, .result-card.failed', { timeout: 30000 });
await page.waitForFunction(() => document.querySelector('#start-btn')?.disabled === false, null, { timeout: 30000 });
  log('passed result title:', await page.locator('.result-title').innerText());
  const passedFolds = await page.locator('.result-card details.fold > summary').allInnerTexts();
  if (!passedFolds.some((t) => t.includes('查看分析诊断（技术）'))) throw new Error('通过结果页缺少“查看分析诊断（技术）”折叠块：' + JSON.stringify(passedFolds));
  log('passed summary:', await page.locator('.result-summary').innerText());
log('steps:', await page.locator('.step').evaluateAll((rows) => rows.map((r) => `${r.dataset.stage}:${r.className.replace('step ', '')}`)));
log('books:', await page.locator('.book-card').count());
log('samples:', await page.locator('.sample').count());
await page.screenshot({ path: path.join(outDir, 'result-passed.png'), fullPage: true });
await page.locator('#workspace').screenshot({ path: path.join(outDir, 'workspace-passed.png') });

// 复制按钮
await page.getByRole('button', { name: '复制书源', exact: true }).click();
await page.waitForFunction(() => document.querySelector('.export-actions .btn-primary')?.textContent.includes('已复制'), null, { timeout: 5000 });
const clip = await page.evaluate(async () => {
  try { return await navigator.clipboard.readText(); } catch { return ''; }
});
let clipboardJson = null;
try { clipboardJson = JSON.parse(clip); } catch { /* 有些环境不开放剪贴板读取 */ }
if (clipboardJson) {
  if (!Array.isArray(clipboardJson) || clipboardJson.length !== 1) throw new Error('剪贴板根必须是单元素 JSON 数组');
  const clipboardSource = clipboardJson[0];
  if (clipboardSource.bookSourceType !== 0 || !clipboardSource.ruleContent?.content?.includes('#chapter-content')) throw new Error('剪贴板书源不符合预期');
  log('clipboard JSON ok:', clipboardSource.bookSourceName, clipboardSource.bookSourceType, 'array=' + Array.isArray(clipboardJson), clipboardSource.ruleContent.content);
} else {
  log('clipboard read unavailable; button feedback still verified');
}

// 下载按钮
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 10000 }),
  page.getByRole('button', { name: '下载 JSON', exact: true }).click(),
]);
const downloadedPath = path.join(outDir, 'downloaded-source.json');
await download.saveAs(downloadedPath);
const downloaded = JSON.parse(await fs.readFile(downloadedPath, 'utf8'));
if (!Array.isArray(downloaded) || downloaded.length !== 1) throw new Error('下载的 JSON 根必须是单元素数组');
const downloadedSource = downloaded[0];
log('download:', download.suggestedFilename(), 'bytes', (await fs.stat(downloadedPath)).size, 'array=' + Array.isArray(downloaded), 'rules', Object.keys(downloadedSource.ruleSearch).join(','));
if (!downloadedSource.ruleSearch.bookList?.startsWith('@css:') || !downloadedSource.searchUrl.includes('{{key}}')) throw new Error('下载的 JSON 不符合预期');

// 反例：脚本搜索
await page.waitForTimeout(2400); // 等上一步下载/复制的提示条消失，截图只保留稳定界面
await page.locator('.demo-btn', { hasText: '脚本搜索' }).click();
await page.waitForSelector('.result-card.failed', { timeout: 30000 });
await page.waitForFunction(() => document.querySelector('#start-btn')?.disabled === false, null, { timeout: 30000 });
log('failed result title:', await page.locator('.result-title').innerText());
log('failed summary:', await page.locator('.result-summary').innerText());
log('export buttons on failure:', await page.locator('.export-actions').count());
await page.screenshot({ path: path.join(outDir, 'result-failed.png'), fullPage: true });
await page.locator('#workspace').screenshot({ path: path.join(outDir, 'workspace-failed.png') });

// 窄屏首页检查
const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, locale: 'zh-CN' });
const mpage = await mobile.newPage();
await mpage.goto(appUrl, { waitUntil: 'networkidle' });
await mpage.screenshot({ path: path.join(outDir, 'mobile-home.png'), fullPage: true });
const overflow = await mpage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
log('mobile horizontal overflow:', overflow);
await mobile.close();

log('console errors:', JSON.stringify(consoleErrors));
log('page errors:', JSON.stringify(pageErrors));
if (consoleErrors.length || pageErrors.length) throw new Error('界面存在控制台错误');
await browser.close();
log('UI smoke complete');
