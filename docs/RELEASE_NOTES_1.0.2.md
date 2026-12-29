# 阅读书源自建小工具（书源小助手）正式版 1.0.2

- 发布日期：2026-12-29
- Tag：`v1.0.2`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.0.2-win32-x64.zip`（Windows 10/11 x64；随附同名 `.sha256` 校验文件）

> **目录分页修复版，建议 1.0.1 及更早用户升级。** 1.0.1 的全部安全修复保留，本次只修“同一书源下，有些书导入后只显示第一页目录”的通用问题，没有改变合规边界、导出格式或本地验证器的规则子集。

> **合规优先：仅限自建、已获授权、公版内容或明确允许自动化访问的公开 HTML 页面。** 使用前请阅读 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md)。本项目与 Legado/原版阅读项目及任何网站均无隶属、赞助或背书关系。

## 问题

`ruleToc` 是整份书源共用的一套目录规则。1.0.1 只在“本次抽检到的那本书”的目录页上探测分页：

- 如果自动抽检恰好落在目录只有一页的短篇上，该页没有“下一页”，生成的 `ruleToc` 就不会有 `nextTocUrl`；
- 同站另一本分成多页的长篇（例如第一页 50 章、第二页 12 章，共 62 章）导入后只能看到第一页目录；
- 本地验收也只重新执行搜索词返回的前两本书。两本都是单页短篇时，缺少 `nextTocUrl` 不会触发“目录还有下一页但没有规则”的失败，于是显示本地通过，问题被掩盖。

一份实际反馈站点的分析诊断印证了这一点：关键词搜索结果靠前的多本书都是 1–18 章的单页目录（抽检书为 3 章和 12 章），所以当时导出的 `ruleToc` 只有 `chapterList`/`chapterName`/`chapterUrl`，没有 `nextTocUrl`；而截图里那本 62 章的书，第二页目录 `/index/4243/2/` 实际存在且可访问。

## 修复内容（1.0.2）

1. **站点级目录分页探测**（`src/core/generate.mjs` 的 `probeSiteTocPagination`）
   - 生成流程先按原逻辑分析抽检书；只有在抽检书没有发现 `nextTocUrl` 时才启动补探测，已有分页的站点保持原行为。
   - 从同站搜索结果（最多 16 本，跳过已分析的抽检书）继续取书：用生成好的 `ruleBookInfo.tocUrl` 规则找目录入口，用生成好的 `ruleToc` 解析章节。
   - 找到真正带“下一页”的目录后，用原有的 `nextPageRuleFromAnchor`（`:contains(下一页)` + 排除禁用/空链接 + 语义父容器限定）生成 `nextTocUrl`，并按 APP 的逐页链式语义试翻，**最多 4 页**；只接受至少成功合并 2 页的规则。
   - 找到后把 `nextTocUrl` 写入整站 `source.ruleToc`，并记录 `report.analysis.tocPaginationProbe`：来源书、目录 URL、试翻页数/每页章节数、是否因 4 页上限截断、尝试过的书及每本的结果（`single-page`/`paged`/失败原因）。
   - 没有“下一页”的短书上，该规则提取为空，APP 正常停止，不会误翻“上一页/没有了（javascript:void(0)）”。独立验证器仍会验证它实际抽检的两本书：有下一页就必须带规则并翻完，规则没命中则失败。
2. **诊断信息增强**（`public/app.js`）
   - “查看分析诊断（技术）”现在额外包含 `toc`（抽检书目录摘要）与 `tocPaginationProbe`（站点级分页探测结果）。
   - `analysis.toc.hasNextTocUrl` 会反映最终写入书源的 `nextTocUrl`，抽检书自身的 `tocPages` 仍如实显示为 1；`tocPaginationProbe.sourceBook` 说明分页规则是在哪本书上发现的。

## 验证

- 新增原创离线夹具 `mixedpager`：同一站点 3 本 4 章短书（单页目录）+ 1 本 9 章长书（4/4/1 三页），搜索结果短书在前；目录布局刻意模仿问题站型（翻页条位于目录列表上方标题区、末页“没有了”是 `href="javascript:void(0);"` 的禁用 `a`）。
  - 补丁前复现：生成状态 `passed`，`source.ruleToc` 无 `nextTocUrl`，站内长书只解析到第一页 4 章。
  - 补丁后：两本抽检短书仍通过；`source.ruleToc.nextTocUrl` 存在；探测记录 `found: true`、`pages: 3`、`pageSizes: [4,4,1]`、`chapterCount: 9`；对纯单页站 `qingfeng` 不会凭空生成 `nextTocUrl`；对本来就分页的 `paged` 不触发探测。
- 自动化回归：**60 项全部通过**（`npm test`；全部使用仓库内原创离线夹具与 `127.0.0.1` 临时夹具站，不访问外部网站）。
- 真实站点复核（仅本地诊断，未写入仓库）：用 1.0.2 分析反馈的站点，抽检书仍是 3 章单页目录、验证仍通过；探测在同站另一本长篇上找到 32 页目录，按 4 页上限试翻（50+50+50+50 章）后成功生成 `nextTocUrl`。用这份最终书源规则离线重放截图书的两页目录：第一页 50 章、第二页 12 章、无重复合并共 **62 章**，`nextTocUrl` 在两页分别命中 1 个 URL（第二页为空）。
- `npm audit --omit=dev`：依赖版本未变，仍锁定 1.0.1 发布时的修复版本。

## 安装与校验（Windows 10/11）

1. 从本 Release 下载 `booksource-pilot-1.0.2-win32-x64.zip` 及同名 `.sha256` 文件。
2. 在 PowerShell 校验（推荐）：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.0.2-win32-x64.zip'
   ```

   与 `.sha256` 文件里的值比对；不一致请不要运行。
3. 关闭旧版 `书源小助手` 窗口（如果有），解压到新目录，双击 `书源小助手.vbs`。若系统策略禁止 VBScript，可双击 `书源小助手（命令行）.cmd`。
4. 页面底部应显示 **1.0.2**。
5. **已用旧版生成的书源不会自动更新**：请用 1.0.2 对同一站点重新生成并重新导入。刷新目录后生效；导入前先删除旧书源同名条目或确认覆盖。

## 已知边界与限制

- 站点级探测是**抽样式补强**，不是全站所有书、所有模板的全量证明：最多看同站搜索结果 16 本、每本最多试翻 4 页；如果分页书排在更后面、搜索页只返回少量书、分页由脚本加载，或不同书使用不同目录模板，仍可能拿不到完整后续页。报告 `analysis.tocPaginationProbe` 会显示实际探测广度。
- 只修目录分页探测。正文分页仍按抽检章节的证据生成；本次没有改正文分页策略、验证器、搜索/详情规则、安全护栏或依赖。
- 仍需注意：仅支持公开、无需登录、无需脚本渲染的静态 HTML；本地验证器只是 Legado 3.25 规则的兼容子集，不能替代 Android 真机验证；**本地验证通过 ≠ 真机通过 ≠ 法律授权**。旧版 1.0.1 的详细边界见 [RELEASE_NOTES_1.0.1.md](RELEASE_NOTES_1.0.1.md) 与 [README.md](../README.md)。
- 报告与界面可能含目标 URL、书名、章节名和短预览；请勿公开真实站点数据、诊断 JSON 或用户书源。安全漏洞请通过 GitHub Security Advisory 私下报告；详见 [SECURITY.md](../SECURITY.md)。

## 更新、问题与安全

- 源码与问题：<https://github.com/guanshendeyu/reading-book-source-builder>
- 贡献前请读 [CONTRIBUTING.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/CONTRIBUTING.md)：禁止提交真实站点数据/书源、侵权内容、绕过代码或密钥。
- 安全漏洞请通过 GitHub Security Advisory 私下报告，不要公开贴出利用细节、真实站点信息、令牌或个人数据。
- 权利/下架请求见 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md) 第 6 节。

**请在合法授权范围内使用。**
