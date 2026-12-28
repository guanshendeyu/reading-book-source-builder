# 阅读书源自建小工具（书源小助手）正式版 1.0.1

- 发布日期：2026-12-28
- Tag：`v1.0.1`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.0.1-win32-x64.zip`（Windows 10/11 x64；随附同名 `.sha256` 校验文件）

> **安全修复版本，建议所有 1.0.0 用户升级。** 本版本修复了 1.0.0 中可被恶意网站利用的三类问题：私网访问守卫的 IPv4 映射 IPv6 绕过与 DNS 重绑定、恶意表单内容污染导出书源规则的模板注入，以及 HTML 解析依赖的已知拒绝服务漏洞。功能范围、导出格式、合规边界与 1.0.0 相同；没有新增采集能力，也没有引入账号、遥测或云端依赖。

> **合规优先：仅限自建、已获授权、公版内容或明确允许自动化访问的公开 HTML 页面。** 不用于盗版/未授权内容站点生成、采集或传播书源；不绕过登录、验证码、付费墙、DRM 或反爬。使用前请阅读 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md)。本项目与 Legado/原版阅读项目及任何网站均无隶属、赞助或背书关系。

## 1.0.1 安全修复

### 1. 私网守卫：完整的 IPv6 判定与连接地址固定（SSRF / DNS 重绑定）

- **问题**：1.0.0 的 `isPrivateAddress()` 只识别点分写法的 IPv4 映射地址（`::ffff:127.0.0.1`），把等价的十六进制写法（如 `::ffff:7f00:1`、`::ffff:a9fe:a9fe`）当成公网地址；并且校验用一次 DNS 解析、连接时又解析一次，存在 DNS 重绑定窗口。
- **修复**：把 IPv6 文本解析为 128 位整数后按 CIDR 判定；明确拒绝 ULA、链路本地、组播、文档/基准/过渡等特殊网段，只允许 `2000::/3` 全球单播范围内的普通公网地址；IPv4-mapped 的十六进制/点分写法统一还原成 IPv4 判断。
- **连接阶段固定地址**：每次请求（初始 URL 与每一跳重定向）都使用本次校验解析出的地址列表创建独立的 `undici` Agent 与固定 lookup；连接阶段不再重新解析域名。保留全部已验证地址，以支持 A/AAAA 双栈回退。
- **测试**：新增了映射地址与保留网段识别、真实拒绝本机 HTTP 服务请求（服务端收到 0 次请求）、固定 lookup 以及“不存在于 DNS 的域名仍能通过已校验地址访问”的回归用例。

### 2. 规则输出注入：恶意表单字段名不再进入 Legado 模板

- **问题**：1.0.0 会把 HTML 表单字段名原样拼进 `searchUrl` / POST `body`。恶意页面可在字段名里放入 `<js>...</js>` 等 Legado 会执行的模板语法；本地验证器会把这些片段百分号编码后请求，因此仍可能显示“本地通过”，但导出的 JSON 保留原始脚本片段，导入阅读 App 后存在被当作脚本执行的条件。
- **修复**：
  - 表单字段名只允许 `[A-Za-z0-9_.\-\[\]]`、长度不超过 120 的安全 ASCII 命名；隐藏字段、动作 URL 中已有查询参数的名称同样处理；不安全参数会被跳过，关键字字段本身不安全或动作 URL 含脚本模板时整个表单放弃。
  - 生成给 Legado 的 CSS 属性选择器会对页面可控的 `class`/`id` 值转义 `< > @ { }` 等规则危险字符。
  - `validateSchema()` 把导出规则字段与 `searchUrl` 中的 `<js>`、`@js:`、`javascript:`、未知 `{{...}}` 等脚本/模板片段从“警告”提升为**硬错误**（`searchUrl` 仅允许 `{{key}}` / `{{page}}` 占位符）。
- **兼容性说明**：正常站点的普通字段名（`q`、`keyword`、`searchkey` 等）输出保持不变；使用特殊字符命名字段或带有脚本模板的异常站点会安全失败/跳过参数，而不会再生成所谓“通过”的规则。
- **测试**：新增了恶意字段名/模板名/恶意 action 参数不会进入 `searchUrl`、schema 必须拒绝注入片段、CSS 转义后仍能正确选择元素等回归用例。

### 3. HTML 解析依赖升级到已修复版本

- 1.0.0 锁定的 `cheerio@1.2.0` 传递依赖存在 9 个已知公告（8 high、1 moderate，见下），主要是恶意/异常复杂的 HTML 触发解析器栈溢出、二次复杂度或资源耗尽，导致本机服务卡死/崩溃。
- **修复**：在 `package.json` 用 `overrides` 将 `parse5` 升到 `8.1.1`、`parse5-htmlparser2-tree-adapter` 升到 `8.0.2`、`parse5-parser-stream` 升到 `8.1.1`、`domutils` 升到 `4.1.2`、`domhandler` 升到 `6.0.1`、`htmlparser2` 升到 `12.0.0`、`css-select` 升到 `7.0.0`、`css-what` 升到 `8.1.0` 等。
- 由于 `cheerio@1.2.0` 仍依赖旧主版本的 `cheerio-select@2.1.0`，本版本在 `vendor/cheerio-select` 内嵌了一份仅做三处接口适配的修补版（保留 BSD-2-Clause 原许可证；细节见该目录 `PATCHES.md`），并在构建打包时用真实文件复制替代本机 junction。
- 受影响的公告：`GHSA-wp8c-jm64-5g84`（parse5）、`GHSA-42h4-gpjh-8xhf`、`GHSA-67qx-9g9r-35qr`、`GHSA-qx47-vpjg-465w`、`GHSA-f3vc-4w2g-4762`、`GHSA-5pwf-qwq7-cwxj`、`GHSA-pvqx-4ghw-x6gp`（domutils）、`GHSA-4x64-245j-54h4`、`GHSA-2xp8-p559-r942`、`GHSA-9j36-46c5-8qff`（css-what）。
- **验证**：`npm audit --omit=dev` 与完整 `npm audit` 均报告 0 个已知漏洞；全部原有测试与新增安全用例通过。

## 验证与发布检查

- 自动化回归：**59 项全部通过**（`npm test`；原创离线夹具与 `127.0.0.1` 临时夹具站，不访问外部网站）。
- `npm ci` 后 `npm audit --omit=dev`：**0 known vulnerabilities**（依赖修复版均已锁定在 `package-lock.json`，且由 `npm ls` 确认实际生效）。
- 预构建包：在 Windows 上用 `npm run build:package` 生成；包内包含同版本源码、修补后的 `cheerio-select` 真实文件（非指向开发机路径的 junction）与随包 Node 运行时；发布前实际启动窗口做冒烟验证并核对下载的 JSON。
- 本次发布不改变 1.0.0 的功能范围、验证口径、真机兼容性边界与合规限制；`本地验证通过 ≠ 真机通过 ≠ 法律授权` 的提醒继续适用。

## 安装与校验（Windows 10/11）

1. 从本 Release 下载 `booksource-pilot-1.0.1-win32-x64.zip` 及同名 `.sha256` 文件。
2. 在 PowerShell 校验（推荐）：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.0.1-win32-x64.zip'
   ```

   与 `.sha256` 文件里的值比对；不一致请不要运行。
3. 关闭旧版 `书源小助手` 窗口（如果有），解压到新目录，双击 `书源小助手.vbs`。若系统策略禁止 VBScript，可双击 `书源小助手（命令行）.cmd`。
4. 页面底部应显示 **1.0.1**。只在你确认有合法授权的站点上使用；先读窗口内“验证说明与使用边界”。
5. 由于是安全修复版本，请直接替换 1.0.0 的文件与快捷方式；不要继续使用旧版生成的 `artifacts/` 报告或缓存。

包内包含：`书源小助手.vbs`、`书源小助手（命令行）.cmd`、`使用说明.txt`、`runtime/node.exe`、`resources/app/`（源码、界面、生产依赖、README/合规文档与截图）。不包含真实站点内容、真实书源、用户书源、诊断 JSON、真实站点截图、Cookie 或密钥。

## 已知边界与限制

与 1.0.0 相同：仅支持公开、无需登录、无需脚本渲染的静态 HTML 页面；本地验证器只是 Legado 3.25 规则的兼容子集（`@css` 字段/列表 + 有限 `##regex##replacement` URL 清理），不是完整规则引擎，也不是 Android 真机测试；不生成发现页、搜索分页，不支持倒序且分页目录等。完整限制见 [README](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/README.md) 与 [1.0.0 发布说明](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/docs/RELEASE_NOTES_1.0.0.md)。

报告与界面可能含目标 URL、书名、章节名和短预览；请勿公开真实站点数据、诊断 JSON 或用户书源。安全漏洞请通过 GitHub Security Advisory 私下报告；详见 [SECURITY.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/SECURITY.md)。

## 更新、问题与安全

- 源码与问题：<https://github.com/guanshendeyu/reading-book-source-builder>
- 贡献前请读 [CONTRIBUTING.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/CONTRIBUTING.md)：禁止提交真实站点数据/书源、侵权内容、绕过代码或密钥。
- 安全漏洞请通过 GitHub Security Advisory 私下报告，不要公开贴出利用细节、真实站点信息、令牌或个人数据。
- 权利/下架请求见 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md) 第 6 节。

**请在合法授权范围内使用。**
