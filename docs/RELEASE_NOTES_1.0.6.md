# 书源小助手1.0.6（本地验证版，暂未发布）

- 日期：2026-12-30
- 状态：本地修复（基于 1.0.5），未上传 GitHub/Gitee
- 许可：MIT

## 为什么还要 1.0.6

1.0.5 已经能在受限环境把数据目录自动回退到解压目录 `data\`，但设置页仍保留了在受限环境中**必然失败**的入口（「更改…」「使用默认」「手动输入路径」的更改、以及「在资源管理器中打开」）。用户看到 EPERM /“资源管理器无法在当前环境打开”后误以为还需要管理员权限或其它磁盘。1.0.6 让界面与实际可写能力一致。

## 1.0.6 的改动

- `GET /api/history` 增加 `restrictedStorage: boolean`：当 `LOCALAPPDATA\BookSourcePilot` 不可写、应用数据回退到解压目录 `data` 时为 `true`（开发/测试显式 `PILOT_DATA_DIR` 时为 `false`）。
- 设置页新增 `#settings-restricted-note` 提示：
  > 当前应用由受限会话启动：系统沙箱只允许写入应用解压目录，因此书源已自动保存在应用自己的 data\书源 文件夹。这不是管理员权限或磁盘问题，也无需更改文件夹；点「查看文件夹」即可查看文件与复制路径。
- 受限模式下（仅当 `restrictedStorage === true`）：
  - 隐藏「更改…」（`#source-dir-pick-btn`）、「使用默认」（`#source-dir-reset-btn`）、整个「手动输入文件夹路径」（`#source-dir-manual`）；
  - 保留「查看文件夹」（`#source-dir-open-btn`）→ 应用内 `#folder-dialog` 文件列表；
  - 弹层内隐藏 `#explorer-open-btn`，并说明只提供应用内列表与复制路径。
- 正常桌面环境（非受限）界面保持原样：可更改文件夹、可手动输入、可尝试打开资源管理器。
- 1.0.5 的可写目录自动回退、HistoryStore 旧默认迁移、应用内文件列表 API (`GET /api/settings/source-dir/files`)、复制路径、选择窗口置顶属主等全部保留。

## 实测（本轮）

- 用户运行的是解压到 `repo\dist\booksource-pilot-1.0.5-win32-x64\书源小助手-1.0.5` 的 1.0.5；服务实际返回 `sourceDir = ...\resources\app\data\书源`（回退成功）。
- 用独立浏览器自动化（`inspect-running.mjs`，非人工点击）打开该运行中页面验证：
  - 设置页路径/输入框均显示 `...\resources\app\data\书源`；
  - 展开手动输入后点「使用此路径」→ toast “书源保存文件夹已更新”；POST 返回 200，并生成 `data\history.json`；
  - 点「查看文件夹」→ `#folder-dialog` 打开，路径正确，显示空状态文案（尚无生成的书源文件）；无页面错误。
  - 结论：1.0.5 的默认路径和查看文件夹实际可用；截图中的两个错误来自其它动作（选择/输入了应用目录之外的路径，或点“在资源管理器中打开”）；受限环境无法调起资源管理器是 DSH 沙箱限制，不是单盘或管理员权限问题。
- 1.0.6 回归：`node --test tests/*.test.mjs`（65/65）、`ui-check.mjs`（Edge 无头，含查看文件夹弹层）、受限 runtime `fallback-check.mjs`、打包后 `window-smoke --packaged --vbs`。
- 本地 zip：`booksource-pilot-1.0.6-win32-x64.zip`（生成后记录 hash）；未上传。

## 远端状态

按用户要求，GitHub/Gitee 的 v1.0.3、v1.0.4 Release 与 tag 已撤回；未上传 1.0.5/1.0.6，未 push 本地提交。
