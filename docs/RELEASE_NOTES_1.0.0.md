# 阅读书源自建小工具（书源小助手）正式版 1.0.0

- 发布日期：2026-12-28
- Tag：`v1.0.0`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.0.0-win32-x64.zip`（Windows 10/11 x64；随附 `.sha256` 校验文件）

> **历史版本提示：1.0.0 存在已在 1.0.1 修复的安全问题（IPv4 映射 IPv6 私网守卫绕过、DNS 重绑定、规则输出注入及 HTML 解析依赖漏洞）。请勿继续使用本页旧资产，升级到 [v1.0.1](https://github.com/guanshendeyu/reading-book-source-builder/releases/tag/v1.0.1) 或更新版本。**

> **合规优先：仅限自建、已获授权、公版内容或明确允许自动化访问的公开 HTML 页面。** 不用于为盗版/未授权内容站点生成、采集或传播书源；不绕过登录、验证码、付费墙、DRM 或反爬。使用前请阅读仓库的 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md)。本项目与 Legado/原版阅读项目及任何网站均无隶属、赞助或背书关系。

## 这个版本是什么

`1.0.0` 是基于经过合规脱敏的 `0.1.11` 代码与文档整理的**公开首发正式版**：版本号正式化，功能范围、验证口径、适用边界与合规声明与脱敏后的源码一致。它不表示已覆盖所有网站，也不构成对内容合法性、站点授权、真机兼容性、适销性或持续可用性的担保。

项目是本地、确定性的书源规则小助手：输入你有权使用的公开 HTML 网站首页，发现搜索、详情、目录与正文，生成面向原版阅读 3.25 传统 JSON 格式的规则并独立重跑本地验收。不需要 AI、API Key 或注册账号；无遥测、无内置站点清单/书源合集。

## 主要能力与 1.0.0 包含的修复

- **导入与导出兼容**：输出单元素 JSON 数组 `[source]`，兼容 3.25 本地文件/网络 `fromJsonArray` 导入；支持复制、下载 JSON。
- **自动识别**：GET/POST 搜索表单、隐藏字段、UTF-8/GBK/Big5、独立或同页目录、倒序目录、静态 GET/POST；多关键词回退。
- **目录语义与归属**：排除全站导航（如“全部小说”）、最近更新/推荐/排行/评论等噪声模块；章节 URL 必须多数属于当前书（公共路径前缀、书名 slug 或数字书籍 ID）。
- **目录分页与正文分页**：识别明确静态“下一页/下页/下一頁/下頁/Next”链接，生成 `ruleToc.nextTocUrl` / `ruleContent.nextContentUrl`；实际翻页、合并、去重并验收。目录最多 200 页，单章正文最多 12 页；超限、空页、循环、外站、重复或无新章节时明确失败，不截断输出。
- **下一页规则稳定性**：用 `:contains(...)` 文字过滤与稳定语义/父容器范围，不依赖会随页面变化的固定 `nth-of-type` 末尾路径；下一页规则在同一页命中多个链接时直接报错（3.25 多链接分支不会逐页递归）。
- **URL `#fragment` 处理**：生成的下一页规则末尾添加 Legado 正则替换后缀 `##[#].*$`，避免 APP 的 `AnalyzeUrl` 将 fragment 并入查询参数值导致取不到后续页；本地执行器实现同一替换语义用于验收。
- **干净正文**：正文容器评分识别页眉/导航/页脚/评论/推荐/广告/弹窗/重复章节标题等噪声，优先选择干净内层容器；独立验收拒绝噪声文本占比超过 25% 的正文。
- **本地安全护栏**：仅 `127.0.0.1` 随机端口；Host/Origin/Content-Type 校验；公网地址守卫、每一次重定向再校验；遵守 robots.txt（读取失败保守停止）；默认 450ms 请求间隔、超时、响应大小与请求预算；不自动登录、不保持 Cookie、不处理验证码、不绕过付费墙/DRM/反爬、不执行网页 JS。
- **诊断**：成功/草稿/失败结果页都可展开“查看分析诊断（技术）”；含 `tocUrl`、`tocPaginationTraces`、`contentDiagnostics` 等，便于定位兼容差异。诊断可能包含 URL 与短文本预览，请勿公开真实站点数据。
- **Windows 预构建包**：解压即用，随包携带 `runtime/node.exe`；通过系统 Microsoft Edge 应用模式打开独立本地窗口（非 Electron）。启动参数禁用 Edge 同步提示/后台联网等，不修改系统 Edge 全局策略或用户个人配置。

## 验证

- 自动化回归：**52 项全部通过**（`npm test`；原创离线夹具与 `127.0.0.1` 测试站，不访问外部网站）。
- 自建站型：6 个正例本地全链路通过；6 个反例按预期拒绝；另有目录归属/分页/长目录/URL fragment/正文噪声等专项夹具。
- 本发布在打包后重新运行：VBS 实际窗口入口端到端冒烟（健康检查、生成、通过、下载数组 JSON）、浏览器 UI 冒烟、压缩包完整性/脱敏检查。
- 早期小试阶段曾用 11 个真实公开候选站点测试，仅 1 个公版教育类站点通过本地全链路；该历史门槛（15–20 个授权站点、≥60%）未达到，1.0.0 正式版号不改变样本和覆盖率限制。详见 [PILOT_REPORT.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/docs/PILOT_REPORT.md)。

## 安装与校验（Windows 10/11）

1. 从本 Release 下载 `booksource-pilot-1.0.0-win32-x64.zip` 及同名 `.sha256` 文件。
2. 在 PowerShell 校验（可选但推荐）：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.0.0-win32-x64.zip'
   ```

   与 `.sha256` 文件里的值比对；不一致请不要运行。
3. 解压到任意英文/中文路径，双击 `书源小助手.vbs`。若系统策略禁止 VBScript，可双击 `书源小助手（命令行）.cmd`。
4. 页面底部/关于处应显示 **1.0.0**。只在你确认合法授权的站点上使用；先读窗口内“验证说明与使用边界”。
5. 更新/重装前请先关闭正在运行的旧窗口（避免旧进程占用文件或继续使用旧缓存）。

包内包含：`书源小助手.vbs`、`书源小助手（命令行）.cmd`、`使用说明.txt`、`runtime/node.exe`、`resources/app/`（源码、界面、生产依赖、README/合规文档与截图）。不包含真实站点内容、真实书源、用户书源、诊断 JSON、真实站点截图、Cookie 或密钥。

## 已知边界与限制

- 仅支持公开、无需登录、无需脚本渲染的静态 HTML 页面；需要登录、验证码、付费/会员、DRM、反爬或前端渲染的站点会失败/停止，本工具不绕过。
- 不生成发现页、搜索分页；不支持倒序且分页的目录、脚本动态插入/无限滚动的下一页、图片/音频/文件/漫画/视频类书源。
- 本地验证器只是 Legado 3.25 规则的兼容子集（`@css` 字段/列表 + 有限 `##regex##replacement` URL 清理），不是完整规则引擎；Cheerio 与 Android 端实现细节可能有差异，不能保证每站、每本书、每章都正确。站点改版后规则可能失效。
- 报告与界面只保留验证所需的短预览；分析报告可能含站点 URL、书名、章节名，请勿公开真实站点数据、诊断 JSON 或用户书源。
- **本地验证通过 ≠ 真机通过 ≠ 法律授权。** 是否可以使用某站点、是否遵守其条款/robots/著作权/隐私/计算机使用法律，由使用者自行判断并承担责任；本项目不提供法律意见，也不对滥用或由此产生的损失负责。
- 当前预构建包仅 Windows x64；其他平台可从源码运行/自行打包。仓库源码树不提交二进制与 Node 运行时。

## 更新、问题与安全

- 源码与问题：<https://github.com/guanshendeyu/reading-book-source-builder>
- 贡献前请读 [CONTRIBUTING.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/CONTRIBUTING.md)：禁止提交真实站点数据/书源、侵权内容、绕过代码或密钥。
- 安全漏洞请通过 GitHub Security Advisory 私下报告，不要公开贴利用细节或真实站点信息；见 [SECURITY.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/SECURITY.md)。
- 权利/下架请求见 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md) 第 6 节。

**请在合法授权范围内使用。**
