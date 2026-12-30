# 书源小助手1.0.4

- 发布日期：2026-12-30
- Tag：`v1.0.4`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.0.4-win32-x64.zip`（Windows 10/11 x64；随附同名 `.sha256` 校验文件）

> **设置页的文件夹交互修复版（基于 1.0.3）。** 修复“更改…”弹出的系统文件夹窗口被主窗口挡在桌面后面、“打开文件夹”没有任何可见反应、手动使用默认路径时 EPERM 三个问题。界面设计、网站/书源历史、书源自动归档、输入区双按钮与清空分离均沿用 1.0.3（基于 [`dickwu/apple-design-skill`](https://github.com/dickwu/apple-design-skill)）；书源生成/验证逻辑未改。

## 修复内容

### 1. 默认书源文件夹不再放在受保护的“文档”下（EPERM）
- **原因**：1.0.3 默认路径是 `C:\Users\<你>\Documents\书源小助手\书源`。在部分 Windows 安全策略/受控文件夹访问或权限环境下，打包后的 `node.exe` 向“文档”写入探针文件会得到 `EPERM`，导致手动点“使用此路径”也失败。
- **修复**：Windows 默认书源文件夹改为 **`%LOCALAPPDATA%\BookSourcePilot\书源`**，即应用自己的本机数据目录（与 `history.json` 同处），普通用户一定有写权限。它不再依赖“文档”目录的权限。
- **旧设置自动迁移**：如果历史设置里保存的仍是旧版默认路径 `...\Documents\书源小助手\书源`，加载设置时会自动迁移到新默认路径并写回 `history.json`；用户自定义的其它路径保持不变。旧文件不会被删除或移动。
- **更清晰的权限错误**：写入探针失败时提示会说明“该位置受系统保护（如‘文档’等），请选择其它文件夹或使用默认位置”。

### 2. 文件夹选择窗口显示在应用窗口之前
- **原因**：服务端通过隐藏的 PowerShell 进程调用 `FolderBrowserDialog`，它没有前台属主窗口，Windows 可能将弹窗放到 Edge 应用窗口之后/桌面；用户看起来像是点击后没有反应。
- **修复**：改用隐藏、置顶（TopMost）、位于屏幕中央的属主窗体，并调用 `FolderBrowserDialog.ShowDialog($owner)`，保证系统文件夹窗口显示在应用窗口之上。
- **界面反馈**：点击“更改…”立即变成“选择中…”并提示“已打开文件夹选择窗口，请在弹出的窗口中选择”；取消或选择完成后恢复。

### 3. “打开文件夹”会把资源管理器窗口切到前台
- **原因**：之前只是异步 `spawn('explorer.exe', [dir])`；窗口实际已经打开，但可能被主窗口挡在后面，看起来“没反应”。
- **修复**：Windows 上通过 PowerShell 枚举 `Shell.Application.Windows()` 找到已打开的同目录资源管理器窗口；若没有则 `Start-Process explorer.exe` 打开并等待窗口出现，然后调用 `ShowWindowAsync(SW_RESTORE)` + `BringWindowToTop` + `SetForegroundWindow`，并在完成后才返回成功。
- **界面反馈**：按钮显示“正在打开…”，成功后提示“已打开书源文件夹”；失败时在设置页显示错误。

## 验证

- 自动化回归：**65 项全部通过**（`node --test tests/*.test.mjs`；新增 1 项“默认书源文件夹在应用数据目录、旧 Documents 默认路径自动迁移、自定义路径保持不动”测试）。
- 原生窗口实测（`Developmentwork\diag-apple\native-check.mjs` + `fg-window.ps1`）：
  - 发起 `/api/settings/source-dir/pick` 后，`GetForegroundWindow()` 标题为 **“浏览文件夹”**（在应用窗口之前）；
  - 发送关闭后接口返回 `{ ok:true, canceled:true }`，正常取消；
  - 调 `/api/settings/source-dir/open` 后，前台窗口为 **“PilotOpenTest - 文件资源管理器”**，接口返回 200；
  - 测试用资源管理器窗口随后关闭，不留在用户桌面。
- 真实 Edge 无头浏览器 UI 验收（`Developmentwork\diag-apple\ui-check.mjs`）：浅色/深色、390px 窄屏、历史页、设置页、清空确认 sheet；输入框下方清空/开始制作双按钮对齐，清空链接与历史互不影响；无 console/page error、无横向溢出。
- 对比度沿用 1.0.3 全部通过结果（令牌未改；浅/深最低 4.55:1）。
- `npm audit --omit=dev`：依赖未变，0 known vulnerabilities。
- 打包后 `window-smoke --packaged --vbs`：health version 1.0.4；清风书阁本地全链路通过；下载 JSON 1750 字节单元素数组；exit 0。

## 安装与校验

1. 从本 Release 下载 `booksource-pilot-1.0.4-win32-x64.zip` 及同名 `.sha256`。
2. 在 PowerShell 校验：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.0.4-win32-x64.zip'
   ```

   与 `.sha256` 中的值比对；不一致请不要运行。
3. 关闭旧版窗口，解压到新目录；安装目录为 `书源小助手-1.0.4`，双击其中的 `书源小助手.vbs`（或 `书源小助手（命令行）.cmd`）。
4. 页面/侧边栏显示版本 **1.0.4**。原先手动设置的“文档”默认路径会自动迁到 `%LOCALAPPDATA%\BookSourcePilot\书源`；自定义路径不变。

## 已知边界

- 本次仅修设置页文件夹交互与默认路径；书源生成/验证规则、历史存储格式、清空 API 与安全边界未改；仍为公开静态 HTML 的本地工具，本地验证通过 ≠ 真机通过 ≠ 法律授权。
- 如果用户**自定义**选择了一个同样受系统保护（如“文档”根目录）的其它位置，系统仍可能返回 EPERM；错误提示会解释原因，可改用默认文件夹或其它可写位置。
- 原生文件夹选择窗口/资源管理器前置仅 Windows；非 Windows 环境请手动填写绝对路径。
- 1.0.3 的页面与历史功能详见 [RELEASE_NOTES_1.0.3.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/docs/RELEASE_NOTES_1.0.3.md)；界面设计来源见 [NOTICE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/NOTICE.md)。
