# 书源小助手1.0.5（本地验证版，暂未发布）

- 日期：2026-12-30
- 状态：**本地修复，尚未上传 GitHub/Gitee；先按用户要求撤回 1.0.3 与 1.0.4 Release/tag**
- 基于：1.0.4（含 1.0.3 的界面重做与历史功能）
- 许可证：MIT

## 本次针对的问题

用户运行 1.0.4 后，设置页默认路径变成 `%LOCALAPPDATA%\BookSourcePilot\书源`，但：

- 点“打开文件夹”报 `EPERM: operation not permitted, mkdir ...BookSourcePilot\书源`；
- 手动输入默认路径点“使用此路径”同样 `EPERM`；
- 实际原因是**打包后的 runtime/node.exe 在受限运行环境（DSH 沙箱/Windows 安全策略）中不能向 `%LOCALAPPDATA%`、`%TEMP%`、`Documents` 等应用目录之外的位置创建目录**（开发用的系统 Node 不受该限制，所以之前测试没暴露）。限制并不针对某个路径，而是当前进程的可写范围；应用解压目录（本次在 `...\deepseek-harness\...` 之内）是可写的。
- 1.0.4 的 PowerShell `Add-Type` 打开文件夹辅助脚本还会在 `%TEMP%` 编译临时程序集，遇到同一限制后失败，导致界面看似无反应。

## 1.0.5 修复

### 1. 启动时选择可写数据目录（自动回退）
- `src/server.mjs` 新增 `canUseDirectory(dir)`：实际 `mkdir + 写探针文件 + 删除`；启动时若未显式 `PILOT_DATA_DIR`：
  1. 先试 `defaultDataDir()`（常规 `%LOCALAPPDATA%\BookSourcePilot`）；
  2. 不可写则回退到 `<应用解压目录>\data\`（`path.resolve(__dirname, '..')/data`，即 `resources\app\data`）；
  3. 两者都不可写时才使用应用目录 data（避免崩溃）。
- 默认书源文件夹为 `dataDir\书源`：因此受限环境自动变成 `<解压目录>\data\书源`，普通环境仍是 `%LOCALAPPDATA%\BookSourcePilot\书源`。`history.json` 也随 dataDir 回退；分析历史与自动归档仍可写入。
- HistoryStore `_load`：若保存的 `settings.sourceDir` 是旧默认 `Documents\书源小助手\书源` 或旧默认 `%LOCALAPPDATA%\BookSourcePilot\书源`，且与当前默认不同，自动迁到当前默认并写回；其它自定义路径不动。
- `setSourceDir` 写探针失败错误更明确（提示该位置可能受系统保护，可选其它文件夹或使用默认位置）。
- `.gitignore` 加入 `data/`（本地回退目录不提交）。

### 2. “查看文件夹”：应用内文件列表兜底（替代无法弹出的资源管理器）
- 设置页按钮从“打开文件夹”改为 **「查看文件夹」**（`#source-dir-open-btn`）。
- 新增 `GET /api/settings/source-dir/files`：只读列出当前书源文件夹中的 `.json` 普通文件（名称、大小、修改时间，最多 200 条，按修改时间倒序）；目录不存在返回空列表；不接收任意路径参数。
- 新增 `<dialog id="folder-dialog">`：显示当前路径、文件列表（空状态/读取中/错误态）、「复制路径」「在资源管理器中打开」「关闭」。窄屏沿用底部 sheet 样式。点击“查看文件夹”立即弹出并读取，不再依赖系统资源管理器能否被拉起。
- 「在资源管理器中打开」（`#explorer-open-btn`）调用原 `/api/settings/source-dir/open`：在正常桌面环境会打开并置前；在受限环境/沙箱中会返回明确错误（UI 显示在弹层内），提示改用应用内列表或复制路径，不再假装成功。
- `openLocalFolder` 去掉 `Add-Type`（C# 临时编译）依赖，改用内置 COM `Shell.Application` 枚举窗口 + `WScript.Shell.AppActivate`；PowerShell 辅助失败时记录日志并抛出带说明的错误，由服务端转为 400 返回。

### 3. 之前的修复保留
- 文件夹选择窗口有置顶属主 `Form` + 选择中提示（1.0.4 已实测前台为“浏览文件夹”）。
- 界面重做（apple-design skill）、网站/书源历史、书源自动归档、输入区下方等宽双按钮与清空分离（1.0.3）全部保留；生成/验证规则未改。

## 本地验证

- 自动化：`node --test tests/*.test.mjs` **65/65 通过**（含默认目录迁移测试；`defaultSourcesDir` 仍返回常规 LOCALAPPDATA 路径的单元测试）。
- 打包运行时受限验证（`Developmentwork\diag-apple\fallback-check.mjs`，用 1.0.4 的 runtime/node.exe 执行）：
  - `chosen dataDir: ...\Repairwork\repo\data`（LOCALAPPDATA 探测失败后回退应用目录）；
  - `chosen defaultSourceDir: ...\repo\data\书源`；
  - `POST /api/settings/source-dir` 使用默认路径返回 200、目录存在；
  - `GET /api/settings/source-dir/files` 返回 200，能列出文件；
  - 受限沙箱下 `/open` 返回 400 明确错误（不再假装成功），但应用内列表已可用。
- 开发环境 `native-check.mjs`（未受限）：选择窗口前台“浏览文件夹”、open 后前台“PilotOpenTest - 文件资源管理器”，仍通过。
- `ui-check.mjs`（Edge 无头）：新增点击「查看文件夹」→ `#folder-dialog` 打开 → 至少 2 条 `.folder-file` → 路径匹配 → 关闭，全程无 console/page error；原有布局/清空测试继续通过。
- 打包后（1.0.5）计划再做实际 `window-smoke --packaged --vbs`；由于本版本**暂不上传**，不创建 GitHub/Gitee Release/tag。

## 远端状态（按用户要求）

- GitHub 与 Gitee 的 **v1.0.3、v1.0.4 Release 已删除**；两端对应 tag 已删除；仓库最新 Release 回到 v1.0.2。
- 没有上传 1.0.5 的代码/tag/Release；远端 `main` 仍停留在之前的提交（未另行改写）。
- 1.0.4 的发布说明保留在仓库历史，仅供追溯；实际修复以本 1.0.5 文档为准。
