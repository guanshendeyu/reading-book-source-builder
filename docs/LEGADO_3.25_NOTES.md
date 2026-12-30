# 原版阅读 3.25 兼容说明

本项目的目标格式是**原版阅读 3.25 的传统 JSON 书源**，不是社区维护版的 JavaScript 单文件书源，也不是其他阅读器的规则格式。本项目与 Legado/原版阅读项目及其贡献者没有隶属、赞助或背书关系，相关名称只用于格式兼容说明。

## 参考范围与独立性

开发时只对照了 `LegadoTeam/legado` 仓库 `3.25` 标签（commit `bcd6837abb4c33efe1b6b5b2126e7056c24b4199`）的数据类与行为路径，包括 `BookSource`、`SearchRule`、`ExploreRule`、`BookInfoRule`、`TocRule`、`ContentRule`、`BookChapterList`、`BookContent`、`AnalyzeRule`、`AnalyzeByJSoup`、`AnalyzeUrl` 与导入流程。

- 参考仓库为 GPL-3.0；本项目**没有复制或分发该 Android 应用的 Kotlin/Java 源码、资源、图标或书源内容**。本项目为独立编写的 JavaScript 实现，按仓库根目录 `LICENSE`（MIT）发布。
- 参考仅用于字段名、JSON 结构、规则语义、导入格式与已观察到的兼容性边界。
- 参考链接：
  - <https://github.com/LegadoTeam/legado/tree/3.25/app/src/main/java/io/legado/app/data>
  - <https://github.com/LegadoTeam/legado/tree/3.25/app/src/main/java/io/legado/app/model>
  - 原仓库 <https://github.com/gedoor/legado>；社区仓库 <https://github.com/LegadoTeam/legado>

## 生成器输出的顶层字段

```text
bookSourceUrl, bookSourceName, bookSourceGroup, bookSourceType, bookSourceComment,
enabled, enabledExplore, enabledCookieJar, customOrder, header,
searchUrl, ruleSearch, ruleBookInfo, ruleToc, ruleContent
```

- `bookSourceType = 0`（文本）；`enabledExplore = false`（不生成发现页）；`enabledCookieJar = false`（不依赖登录/持久 Cookie）。
- `header` 是 JSON 字符串，只设置明示为 `LegadoSourcePilot/1.0.1` 的 User-Agent；不含 Cookie、Authorization、账号或令牌。
- `searchUrl` 来自公开 HTML 表单：GET 查询串或 POST 模板，`{{key}}` 为关键字占位符；非 UTF-8 可用 `{"charset":"gbk"}`、`{"method":"POST","body":"..."}`。沿用 3.25 `AnalyzeUrl` 的关键字/页码替换和字符集编码顺序，保留页面隐藏字段/已勾选项。自 1.0.1 起，表单字段名（含关键字字段名和动作 URL 中已有的查询参数名）只接受 `[A-Za-z0-9_.\-\[\]]` 且长度不超过 120；不安全的字段/参数会被跳过，关键字字段本身不安全或动作 URL 含脚本模板时整个表单放弃。
- `ruleSearch`：必选 `bookList/name/bookUrl`，按页面语义附加 `author/intro/kind/coverUrl/lastChapter` 中可用的 `@css:` 规则；没有 `@js:`。
- `ruleBookInfo`：只生成从详情页实际找到的 `name/author/intro/kind/coverUrl/tocUrl`；`tocUrl` 仅在存在当前书的明确目录入口时生成，否则让 APP 在详情页读取目录（与 3.25 空 `tocUrl` 回退行为一致）。
- `ruleToc`：`chapterList/chapterName/chapterUrl`，以及存在明确静态“下一页”时的 `nextTocUrl`；倒序目录的 `chapterList` 前缀 `-`（对应 3.25 的倒序处理）。
- `ruleContent`：`content`，以及存在明确静态“下一页”时的 `nextContentUrl`。当前不生成 `payAction/webJs/sourceRegex/preUpdateJs` 等能力字段，也不生成 `loginUrl/loginUi/loginCheckJs/jsLib`。
- 所有规则只使用 `@css:` 选择器/属性与有限 Legado 正则替换后缀；不生成任何 JavaScript 规则。页面 class/id 等进入属性选择器时会转义 `< > @ { }` 等可能被当作规则标记的字符。

## 导出格式必须是 JSON 数组

3.25 的导入实现（`ImportBookSourceViewModel`）中：

- 剪贴板分支的 `mText.isJsonObject()` 可处理单对象或 `{"sourceUrls":[...]}`，`mText.isJsonArray()` 使用 `GSON.fromJsonArray`；
- 本地文件/文档 URI 分支（`mText.isUri()`）与网络 URL 分支（`importSourceUrl`）**直接使用 `fromJsonArray`**；若文件根是单对象，会在第一个 `{` 处报：

```text
Expected BEGIN_ARRAY but was BEGIN_OBJECT at line 1 column 2 path $
```

因此对外复制/下载/预览统一输出**单元素数组** `[ {书源} ]`（`public/export-format.js` 的 `toLegadoImportValue` / `toLegadoImportText`）。内部生成、校验和报告仍使用单个对象。

## 目录与正文分页兼容（1.0.3.123019 当前仍适用，1.0.2 起的行为）

依据 3.25 `BookChapterList` / `BookContent`：

- `nextTocUrl` / `nextContentUrl` 每次返回**恰好一个 URL** 时，APP 逐页请求并把所有页的章节/正文合并；遇到空、下一章 URL 或已见 URL 时停止。若一次返回多个 URL，会进入并发分支而不是继续顺序递归。
- 工具因此只生成“下一页”单锚点规则，并要求在当前页恰好命中 1 个有效链接；命中 >1 个会直接报错，不会静默只取第一个。目录/正文下一页最多分别跟随 200 页 / 12 页，超限或任何一页为空、循环、站外、重复时明确失败，不输出不完整结果。
- 文字定位：`nextPageRuleFromAnchor` 使用 `:contains(<下一页文字>)`（如“下一页/下页/下一頁/下頁/Next”）并排除 `.disabled`、`[disabled]`、`[aria-disabled="true"]`、`href^="#"`、`href^="javascript"`；优先用锚点语义类名/语义父容器限定范围，避免布局翻页后固定的 `nth-of-type` 位置漂移。
- **URL 片段处理**：原版阅读 3.25 的 `AnalyzeUrl` 对 GET URL 会把 `?` 后整段当查询参数解析。若下一页 href 带片段（如 `?chapter_page=2#section`），片段会被并入 `chapter_page` 的值并编码，服务器可能返回 404 或错误页，导致 APP 目录/正文只显示第一页。工具在 `nextTocUrl` / `nextContentUrl` 的字段规则末尾追加 Legado 正则替换后缀 `##[#].*$`（把 `#` 及后内容替换为空），APP 在解析绝对 URL 前先去片段。正则后缀由 Legado `SourceRule` 原生处理，不含 JS。
- **站点级 nextTocUrl（1.0.2）**：`ruleToc` 对整个书源是共享的。若只从抽检到的书推导分页，抽到单页目录的短书时 `nextTocUrl` 缺失，同站长篇目录就会被 APP 停在第一页。1.0.2 在验证书没有发现分页时，继续在同站搜索结果里（最多 16 本）寻找有“下一页”的目录，用同一 `chapterList` 解析并最多试翻 4 页，成功后把推导出的 `nextTocUrl` 写入整站书源；验证书若本来已有分页则保持旧行为。`nextTocUrl` 在无“下一页”的短书上应提取为空，APP 正常停止，不会误翻“没有了/上一页”。该探测是抽样式补强，不等同于对全站所有书、所有分页模板的证明。

## 本地验证器只是兼容子集

3.25 完整规则引擎支持 Default/Jsoup、CSS、XPath、JSONPath、正则替换、`@js:`、内嵌 `<js>`、`java.*`、WebView 等。复刻全部能力既不现实也不安全，本地验证器**故意只执行生成器可能输出的写法**：

1. 列表规则：`@css:<selector>`，可选前缀 `-` 表示倒序；不做 `@js:`。
2. 字段规则：`@css:<selector>@text|@html|@href|@src|其他属性`，多个匹配取首个非空值；字段规则末尾可带 Legado 正则替换 `##regex##replacement`（用于去掉下一页 URL 的 `#fragment`）。
3. 搜索 URL：`{{key}}`、`{{page}}`、`,` 后 JSON option（`method/body/charset`）；不执行 `{{java.*}}` 等脚本模板。
4. 搜索/章节抽取后的相对 URL 按响应最终 URL 解析。

遇到 `@js:`、`<js>`、XPath、JSONPath 等规则，schema 校验与本地验证器会拒绝，不执行。自 1.0.1 起，任何导出的规则字段或搜索地址中出现 `<js>`、`@js:`、`javascript:`、未知的 `{{...}}`（搜索地址仅允许 `{{key}}`/`{{page}}`）或其它可疑脚本模板都会是 **schema 硬错误**，而不再只是警告。本地执行器基于 Cheerio，与 Android 端 Jsoup/OkHttp 在畸形 HTML、URL 片段/编码等方面可能有差异；本项目已针对观察到的差异（导入数组、分页位置、URL 片段、正文噪声）加固，但不能保证覆盖所有站点。**本地通过不等于真机通过或法律授权，真实使用前请在目标 APP 与有权站点复核。**

## 正文内容与噪声

- 正文规则只选择一个 `@css:<容器>@html`；工具通过文本密度、标点、段落、链接占比、正文语义提示与**噪声比例**选干净内层容器，不抓发布者未授权的内容。
- 噪声块包括 `header/nav/aside/footer/form/dialog/noscript/menu/template/h1` 及语义为 comment/review/recommend/related/ad/promo/toolbar/pagination/pager/share/login 等的节点；生成阈值 `noiseRatio ≤ 0.12`，独立验收硬门槛 `≤ 0.25`。找不到干净正文容器时宁可失败，不把评论/导航混进正文。
- 正文/章节名等均是目标页面的内容，工具不保存全文、不提供批量下载或传播功能。请遵守目标站点条款与著作权规定。
