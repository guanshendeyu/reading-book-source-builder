/**
 * Windows 本地窗口启动器：
 * - 启动仅绑定 127.0.0.1 的本地服务；
 * - 用 Windows 自带的 Microsoft Edge「应用模式」( --app ) 打开一个没有标签栏/地址栏的独立本地窗口；
 * - Edge 窗口关闭后自动关闭本机服务、清理本次临时浏览器配置。
 * 正式运行默认 allowPrivate=false；仅自动化测试脚本显式设置 PILOT_LAUNCH_ALLOW_LOCAL=1 才放行本机测试站。
 * 采用系统 Edge 承载窗口，不依赖 Electron；免安装包自带本启动器所需的 Node 运行时。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createPilotServer } from './server.mjs';

const testMode = process.env.PILOT_LAUNCH_TEST_MODE === '1';
const allowPrivate = testMode && process.env.PILOT_LAUNCH_ALLOW_LOCAL === '1';
const logDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'BookSourcePilot');
const logFile = path.join(logDir, 'launcher.log');
function log(message) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\r\n`, 'utf8');
  } catch { /* 日志不是关键功能 */ }
}

function findEdge() {
  const candidates = [];
  for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    if (base) candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch { /* next */ }
  }
  return '';
}

function showErrorBox(message) {
  try {
    // 通过 base64 传递消息，避免安装路径等文本进入 PowerShell 的字符串/子表达式解析。
    const encoded = Buffer.from(String(message), 'utf8').toString('base64');
    const ps = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName PresentationFramework; $m=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')); [System.Windows.MessageBox]::Show($m, '书源小助手')`], { stdio: 'ignore', windowsHide: true });
    ps.unref();
  } catch { /* 只能写日志 */ }
}

let server;
let edgeProcess;
let profileDir = '';
let shuttingDown = false;

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { if (server) await server.close(); } catch { /* ignore */ }
  if (profileDir) {
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 }); } catch { /* Edge 可能还持有锁，留待系统清理临时目录 */ }
  }
  process.exit(code);
}

process.on('SIGINT', () => { try { edgeProcess?.kill(); } catch { /* ignore */ } shutdown(0); });
process.on('SIGTERM', () => { try { edgeProcess?.kill(); } catch { /* ignore */ } shutdown(0); });

try {
  const edge = findEdge();
  if (!edge) {
    const message = '没有找到 Microsoft Edge。正式版使用 Windows 自带的 Edge 应用模式显示窗口，请先安装 Edge，或在装有 Edge 的 Windows 10/11 电脑上运行。';
    log(message);
    if (!process.env.PILOT_LAUNCH_QUIET) console.error(message);
    showErrorBox(message);
    await shutdown(1);
  } else {
    server = await createPilotServer({ allowPrivate, minDelayMs: 450 });
    // 独立的一次性浏览器配置目录放在本工具自己的 LocalAppData 目录下；
    // 不依赖 TEMP 权限（某些受管电脑的 TEMP 对带包运行的程序只读），关闭窗口后会主动清理。
    const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const profileBases = [
      path.join(logDir, 'profiles'),
      path.join(os.tmpdir(), 'BookSourcePilot', 'profiles'),
      path.resolve(appRoot, '..', '..', '..', '..', '.pilot-data', 'profiles'),
      path.join(appRoot, '.pilot-data', 'profiles'),
    ];
    let profileError = null;
    for (const base of profileBases) {
      try {
        fs.mkdirSync(base, { recursive: true });
        profileDir = fs.mkdtempSync(path.join(base, 'run-'));
        break;
      } catch (error) {
        profileError = error;
      }
    }
    if (!profileDir) throw profileError || new Error('无法创建临时浏览器配置目录');
    const args = [
      `--app=${server.startUrl}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--no-service-autorun',
      '--disable-features=msEdgeSidebarV2,msSyncPromo,EdgeSync,msPersonalityDesktopNudge,FirstRunExperience',
      '--window-size=1320,940',
      '--disable-background-mode',
    ];
    if (testMode && process.env.PILOT_LAUNCH_CDP_PORT) {
      args.push(`--remote-debugging-port=${Number(process.env.PILOT_LAUNCH_CDP_PORT) || 0}`, '--remote-allow-origins=*');
    }
    const edgeDebug = process.env.PILOT_LAUNCH_EDGE_DEBUG === '1';
    if (edgeDebug) args.push('--enable-logging=stderr', '--v=1');
    log(`launch ${edge} ${server.url} allowPrivate=${allowPrivate}`);
    if (!process.env.PILOT_LAUNCH_QUIET) console.log(`书源小助手已启动：${server.url}`);
    edgeProcess = spawn(edge, args, { stdio: edgeDebug ? ['ignore', 'ignore', 'pipe'] : 'ignore', windowsHide: false });
    if (edgeDebug && edgeProcess.stderr) edgeProcess.stderr.on('data', (chunk) => {
      const text = chunk.toString().slice(0, 4000);
      log('EDGE ' + text);
      console.error('EDGE ' + text);
    });
    edgeProcess.once('error', (error) => {
      log('Edge spawn error: ' + error.message);
      showErrorBox('无法启动 Microsoft Edge：' + error.message);
      shutdown(1);
    });
    edgeProcess.once('exit', () => shutdown(0));
  }
} catch (error) {
  console.error('书源小助手启动失败：', error);
  log('launcher fatal: ' + (error?.stack || error));
  showErrorBox('书源小助手启动失败：' + (error?.message || String(error)));
  await shutdown(1);
}
