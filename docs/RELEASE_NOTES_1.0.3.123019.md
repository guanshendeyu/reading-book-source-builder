# 书源小助手1.0.3.123019

- 发布日期：2026-12-30
- Tag：`v1.0.3.123019`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.0.3.123019-win32-x64.zip`（Windows 10/11 x64；随附同名 `.sha256` 校验文件）
- 基于：**1.0.3**（界面重做、网站/书源历史、输入区调整与 1.0.2 的生成/验证能力全部保留；本版为安全补丁）

## 安全补丁内容

### 1. 不再生成封面 URL 规则，降低阅读 App 侧私网访问风险
- 生成器不再输出 `ruleBookInfo.coverUrl` 与 `ruleSearch.coverUrl`。封面是可选展示字段，不影响搜索→详情→目录→正文链路。
- 背景：封面 URL 原本完全由目标页面控制，在阅读 App 运行期被加载；恶意页面可借生成的规则让阅读 App 请求本机/内网地址。去除该字段后从源头避免该问题。

### 2. 防止深层嵌套/超大 HTML 造成本地 CPU 阻塞
- HTML 解析后限制 DOM 深度 **128**、元素数 **20,000**，超限快速失败。
- 避免深层嵌套小页面导致正文发现长时间同步阻塞 Node 事件循环。

### 3. 本机 API 增加每实例随机 token 鉴权
- 每次启动生成高熵随机 token；除仅用于探活的 `/api/health` 外，所有 `/api/*` 都需要 token。
- 启动器通过带一次性 token 的首次导航让页面获得 `HttpOnly; SameSite=Strict` 会话 cookie；无 token 访问首页不会领取 cookie；本机其他进程直接访问历史/任务接口返回 401。
- 无法利用该机制防止已控制当前用户账户的恶意程序；它用于阻止同机其他进程/账户直接读取历史、清空记录或发起任务。

### 4. robots.txt 按每一跳重定向检查
- 初始 URL 允许、随后 30x 跳到 robots 禁止页或其它站点时的请求会被拒绝；重定向响应同时记入 activity 审计轨迹（含来源、状态、redirectTo）。

### 5. 修正 POST 重定向与降级处理
- 301/302/303 的 POST 重定向转为 GET，不再转发原搜索词/隐藏表单字段及表单 Content-Type/Content-Length。
- 307/308 保持原方法与正文；HTTPS→HTTP 降级重定向被拒绝（`INSECURE_REDIRECT`）。
- 修复 302/303 因方法变量不可重新赋值导致的异常。

### 6. 单站限速原子化并跨 Fetcher 共享
- 同一 origin 的请求时隙通过进程级 promise 队列预约；同一 Fetcher 并发与同一服务的多任务/多 Fetcher 均共享限速，避免并发时同时醒来导致突发请求。

### 7. 隐私清理与使用说明修正
- 清空历史时同时清理本工具自身命名的 `history.json.corrupt-*.bak` 与 `history.json.*.tmp`，不删除其它文件。
- 打包内《使用说明》与 README/合规说明更正：历史保存在本机 `history.json`，不会上传但会本地留存；卸载时需删除 `%LOCALAPPDATA%\BookSourcePilot`（若该位置不可写则回退到解压目录 `data\`）以清除历史、日志及可能残留的临时浏览器配置。
- 使用说明同时明确：本工具不会自动保存独立的书源 JSON 副本；导出需手动点击「复制书源」或「下载 JSON」。

### 8. 启动与构建加固
- `build-package` 的版本号必须通过严格校验并确认所有输出路径位于 `dist` 内；支持安全补丁命名格式 `基础版本.MMDDHH`。
- 窗口宿主生成一次性 `bootNonce` 传给本次 Node 服务，只有 health 返回 `ok:true` 且匹配 nonce 才打开 Edge；降低端口被提前占用时的仿冒风险。
- 仅当 `PILOT_LAUNCH_TEST_MODE=1` 时才接受 `PILOT_LAUNCH_ALLOW_LOCAL=1` / `PILOT_LAUNCH_CDP_PORT` 测试开关；正常启动不会开启内网放行或 CDP 调试。
- 启动器错误对话框改以 base64 向 PowerShell 传递消息，避免动态错误文本进入 PowerShell 字符串解析。

## 版本命名规则

自本安全补丁起，安全补丁版本使用：

`<基础版本>.<月日时>`（月、日、时各两位，24 小时制）

例如 2026-12-30 19 时发布的补丁为 **1.0.3.123019**；后续安全补丁沿用相同格式（如 1.0.3.123120 表示 12 月 31 日 20 时）。

## 验证

- 自动化回归：**72 项全部通过**（`node --test tests/*.test.mjs`）；新增覆盖封面规则移除、DOM 深度/元素数上限、本机 API token 鉴权、robots 逐跳、POST 301/302/303/307/308、并发限速、历史备份/临时文件清理、构建版本路径校验与 bootNonce 健康检查。
- Edge 无头浏览器界面验收：通过（经带 token 的 `startUrl` 获取 cookie 后，历史查询、分析与清空正常；无 console/page error）。
- 打包后 VBS 窗口冒烟（`window-smoke.mjs --packaged --vbs`）：通过；health 显示 `1.0.3.123019`；本地全链路通过。
- 依赖：`npm audit --omit=dev` 与全量 `npm audit` 均 0 known vulnerabilities（本版未新增/变更依赖）。

## 安装与校验

1. 从本 Release 下载 `booksource-pilot-1.0.3.123019-win32-x64.zip` 及同名 `.sha256`。
2. 在 PowerShell 校验：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.0.3.123019-win32-x64.zip'
   ```

   与 `.sha256` 中的值比对；不一致请不要运行。
3. 关闭旧版窗口，解压到新目录（目录名 `书源小助手-1.0.3.123019`），双击其中的 `书源小助手.vbs`（或 `书源小助手（命令行）.cmd`）。
4. 页面/侧边栏/设置「关于」应显示版本 **1.0.3.123019**。旧版 1.0.3 的本机历史仍可读取；历史与日志清理说明见使用说明。

## 已知边界

- 仅支持公开、无需登录、无需脚本渲染的静态 HTML 页面；本地验证通过不等于原版阅读 3.25 真机通过，也不等于已获授权。合规边界与 1.0.2/1.0.3 相同。
- 本版不再生成封面 URL 规则（封面是可选展示字段）；书源导入阅读 App 后，其它运行期由页面动态决定的 URL 仍由阅读 App 请求，建议在阅读器/网络侧也限制访问本机与内网。
- 本机 API token 只保护本机 HTTP 接口，不防护已控制当前用户账户、能读取进程命令行或用户数据目录的恶意程序。
- 完整功能说明见 [README](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/README.md)；1.0.3 界面与历史说明见 [RELEASE_NOTES_1.0.3.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/docs/RELEASE_NOTES_1.0.3.md)。
