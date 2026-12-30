/**
 * 把正式版应用组装成 Windows 免安装目录：
 *   书源小助手-1.0.3.123019/
 *     书源小助手.vbs            双击隐式启动（推荐，无控制台）
 *     书源小助手（命令行）.cmd  备用启动方式（会保留一个控制台窗口）
 *     runtime/node.exe          随包携带的 Node 运行时，用户无需安装 Node
 *     resources/app/            界面、规则引擎、依赖与本说明
 * 窗口使用 Windows 自带的 Microsoft Edge 应用模式；不随包分发或依赖 Electron。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { versionedDistPaths } from './package-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const original = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const version = original.version;
// 版本化目录与 ZIP：旧版本可能仍在用户窗口中运行并锁定文件，不覆盖正在使用的实例。
// versionedDistPaths 会强制严格 semver 并断言所有输出路径都在 dist 内（版本字符串可能导致路径遍历）。
const { target, zipFile } = versionedDistPaths(root, version);

if (process.platform !== 'win32' || !/node\.exe$/i.test(process.execPath)) throw new Error('打包需要在 Windows 上用 node.exe 运行');
await fs.rm(target, { recursive: true, force: true });
await fs.mkdir(target, { recursive: true });

// 1. 随包携带 Node 运行时（win32-x64 node.exe，单文件）。
await fs.mkdir(path.join(target, 'runtime'), { recursive: true });
await fs.copyFile(process.execPath, path.join(target, 'runtime', 'node.exe'));

// 2. 应用本体（只复制运行所需内容）。
const appDir = path.join(target, 'resources', 'app');
await fs.mkdir(appDir, { recursive: true });
for (const name of ['src', 'public', 'docs']) await fs.cp(path.join(root, name), path.join(appDir, name), { recursive: true });
await fs.mkdir(path.join(appDir, 'scripts'), { recursive: true });
// Windows PowerShell 5.1 对无 BOM 的 UTF-8 会按系统 ANSI 编码读取；脚本含中文错误提示，打包时加 UTF-8 BOM。
const hostScript = await fs.readFile(path.join(root, 'scripts', 'window-host.ps1'));
await fs.writeFile(path.join(appDir, 'scripts', 'window-host.ps1'), Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), hostScript]));
await fs.mkdir(path.join(appDir, 'build'), { recursive: true });
for (const name of ['icon.png', 'icon.ico']) {
  try { await fs.copyFile(path.join(root, 'build', name), path.join(appDir, 'build', name)); } catch { /* 可选 */ }
}
await fs.copyFile(path.join(root, 'README.md'), path.join(appDir, 'README.zh-CN.md'));
// 合规、许可与贡献/安全说明随包提供，离线解压也可直接查看。
for (const name of ['COMPLIANCE.md', 'LICENSE', 'NOTICE.md', 'SECURITY.md', 'CONTRIBUTING.md']) {
  await fs.copyFile(path.join(root, name), path.join(appDir, name));
}
for (const name of ['COMPLIANCE.md', 'LICENSE']) await fs.copyFile(path.join(root, name), path.join(target, name));
// 去掉只用于界面自动化/截图测试的 devDependency，其余生产依赖随包。
// cheerio-select 是 file: 依赖（node_modules 里是 junction）；解压到其他电脑后 junction 会失效，
// 所以这里排除链接，改为把 vendor/cheerio-select 的真实文件复制进包内 node_modules。
await fs.cp(path.join(root, 'node_modules'), path.join(appDir, 'node_modules'), {
  recursive: true,
  filter: (src) => !/[\\/]node_modules[\\/](?:playwright-core|cheerio-select)(?:[\\/]|$)/.test(src),
});
await fs.cp(path.join(root, 'vendor', 'cheerio-select'), path.join(appDir, 'node_modules', 'cheerio-select'), { recursive: true });
const packaged = {
  name: original.name,
  productName: `书源小助手 ${version}`,
  version: original.version,
  private: true,
  description: original.description,
  type: 'module',
  main: 'src/window-launcher.mjs',
  dependencies: original.dependencies,
};
await fs.writeFile(path.join(appDir, 'package.json'), JSON.stringify(packaged, null, 2), 'utf8');

// 3. 双击入口：VBS 隐藏执行（内容只用 ASCII，路径完全由脚本所在目录推导）。
const vbs = [
  'Option Explicit',
  'Dim fso, shell, baseDir, hostScript, runCmd',
  'Set fso = CreateObject("Scripting.FileSystemObject")',
  'Set shell = CreateObject("WScript.Shell")',
  'baseDir = fso.GetParentFolderName(WScript.ScriptFullName)',
  'hostScript = baseDir & "\\resources\\app\\scripts\\window-host.ps1"',
  'runCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & hostScript & """"',
  'shell.Run runCmd, 0, False',
  '',
].join('\r\n');
await fs.writeFile(path.join(target, '书源小助手.vbs'), vbs, 'ascii');
const cmd = [
  '@echo off',
  'setlocal',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0resources\\app\\scripts\\window-host.ps1"',
  'endlocal',
  '',
].join('\r\n');
await fs.writeFile(path.join(target, '书源小助手（命令行）.cmd'), cmd, 'ascii');

const guide = [
  `书源小助手${version} · 原版阅读 3.25 传统 JSON 书源`,
  '',
  '怎么使用',
  '1. 双击「书源小助手.vbs」打开独立本地窗口（Windows 10/11 自带 Microsoft Edge 即可，无需安装 Node 或浏览器插件）。',
  '   如果系统禁止 VBScript，请双击「书源小助手（命令行）.cmd」（会保留一个小黑窗，关闭窗口后它会自动结束）。',
  '2. 在输入框填入网站首页网址，点击「开始制作」。',
  '3. 等制作过程结束：只有显示「本地全链路通过」才适合复制/导出书源。',
  '4. 复制书源或下载 JSON；在阅读 3.25 的「我的 → 书源管理」用菜单导入。',
  '',
  '窗口如何工作',
  '- 窗口由系统自带 Microsoft Edge 的「应用模式」显示，所以没有标签栏和地址栏；它仍然是一个只连接本机 127.0.0.1 的本地工具。',
  '- 不需要联网登录账号；但分析目标网站本身需要网络可达。窗口不会上传你的网址、报告和书源 JSON；它们只保存在本机历史中。',
  '- 关闭窗口后，本机服务和一次性临时浏览器配置会自动结束、清理。不要把自己的 Edge 正常资料目录当成本工具的配置；本工具使用独立的临时配置。',
  '',
  '使用边界（请务必先读）',
  '- 使用前请阅读同目录的 COMPLIANCE.md、LICENSE 与 resources/app/README.zh-CN.md；仅限自建、已授权、公版或明确允许自动访问的站点。',
  '- 仅用于你自建、有授权或明确允许自动访问的公开页面。不要用它抓取盗版内容或规避付费/登录。',
  '- 不内置书源、站点清单或内容；不登录账号、不携带你的 Cookie、不绕过验证码/付费墙/DRM/反爬。',
  '- 只处理无需脚本渲染的公开 HTML 页面；遇到受限或不识别的站会明确失败，不会伪造通过。',
  '- 本地验证只执行生成器使用的兼容规则子集（@css 选择器/属性与有限 URL 清理正则），并抽检两本书各两个章节；不等于 Android 真机实测。网站改版后书源可能失效。',
  '- 界面和规则文件里不包含任何 AI 服务，无账号、无遥测；分析只在本机进行。',
  '',
  '数据与卸载',
  '- 免安装：不写入系统服务、不注册开机启动。删除解压文件夹后，本机历史、日志和可能残留的临时浏览器配置仍在 %LOCALAPPDATA%\\BookSourcePilot\\（仅当前账户可读）；如需清除全部本机数据，请一并删除该目录。若该目录不可写，历史会回退到解压目录 data\\。',
  '- 分析过的网址、关键词与生成的书源会记入本机 history.json（只保存在这台电脑，不上传）；工具不会自动保存独立的书源 JSON 副本。需要导出时，请手动点击结果页的“复制书源”或“下载 JSON”。',
  '- 清空历史会移除本工具的历史记录，并清理本工具自身命名的历史备份/临时文件；不会删除其它文件。被清空的历史记录无法恢复。',
  '- 错误排查日志：%LOCALAPPDATA%\\BookSourcePilot\\launcher.log、server.out.log、server.err.log（可能保留启动时间/端口与错误信息，不含目标页面内容）。',
  '',
  `版本：${original.version} · 导入菜单名称以你手机上的阅读 3.25 实际版本为准。`,
  '',
].join('\r\n');
await fs.writeFile(path.join(target, '使用说明.txt'), guide, 'utf8');

// 4. 压缩为 ZIP（顶层保留中文文件夹名）。
await fs.rm(zipFile, { force: true });
const pythonCode = [
  'import zipfile, pathlib, sys',
  'folder=pathlib.Path(sys.argv[1]); out=pathlib.Path(sys.argv[2])',
  'count=0',
  'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:',
  '    for p in sorted(folder.rglob("*")):',
  '        if p.is_file(): z.write(p, pathlib.Path(folder.name) / p.relative_to(folder)); count+=1',
  'print(count, out.stat().st_size)',
].join('\n');
await new Promise((resolve, reject) => {
  execFile('python', ['-c', pythonCode, target, zipFile], { maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(stderr || error.message));
    else { console.log('zip files/size:', stdout.trim()); resolve(); }
  });
});
// 发布校验文件：与以往 Release 一致，使用“大写 SHA-256 + 两个空格 + 文件名 + 换行”。
// 每次打包后自动重新计算，避免 ZIP 重新生成后 .sha256 仍是旧值。
const zipDigest = createHash('sha256').update(await fs.readFile(zipFile)).digest('hex').toUpperCase();
const shaFile = `${zipFile}.sha256`;
await fs.writeFile(shaFile, `${zipDigest}  ${path.basename(zipFile)}\n`, 'ascii');
console.log('packaged:', target);
console.log('zip:', zipFile);
console.log('sha256:', shaFile, zipDigest);
