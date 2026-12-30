# 第三方声明 / NOTICE

本文件列出本项目直接依赖、开发工具和参考对象。它不改变根目录 [LICENSE](LICENSE)（MIT）对原创代码的许可。

## 直接运行依赖（npm）

| 包 | 本仓库锁定版本 | 许可证 | 用途 |
|---|---|---|---|
| `cheerio` | 1.2.0 | MIT | 本地 HTML 解析与 CSS 选择器兼容子集 |
| `cheerio-select` | 2.1.0（`vendor/cheerio-select` 内嵌安全修补版） | BSD-2-Clause | `cheerio` 的 CSS/jQuery 选择器引擎；为适配已修复的 `css-select@7` / `css-what@8` / `domutils@4` 而做最小改动，详见该目录 `PATCHES.md` |
| `iconv-lite` | 0.7.3 | MIT | UTF-8/GBK/Big5 等字符集解码/编码 |
| `robots-parser` | 3.1.2 | MIT | 解析并遵守 robots.txt |
| `undici` | 7.30.5 | MIT | 固定已校验 DNS 地址的连接调度器（Agent/dispatcher）；Node 全局 fetch 的底层实现 |

完整传递依赖与版本由 `package-lock.json` 锁定；`package.json` 的 `overrides` 将存在已知拒绝服务公告的解析依赖
（`parse5@8.1.1`、`domutils@4.1.2`、`domhandler@6.0.1`、`htmlparser2@12.0.0`、`css-select@7.0.0`、`css-what@8.1.0` 等）
固定到已修复版本。它们各自保留其原许可证，版权归各自作者所有；安装依赖时请一并遵守其许可证。
`vendor/cheerio-select` 保留原包的 `LICENSE`、`README.md` 与构建文件，修改说明见 `PATCHES.md`。

## 开发/测试依赖

| 包 | 本仓库锁定版本 | 许可证 | 用途 |
|---|---|---|---|
| `playwright-core` | 1.66.1 | Apache-2.0 | 仅用于本机 UI/Windows 窗口冒烟测试（调用已安装的 Edge），不随应用运行时代码分发 |

## 参考/互操作对象（非本项目代码）

- **Legado / 原版阅读（社区维护仓库 `LegadoTeam/legado`，GPL-3.0）**：查看其 3.25 标签的字段、JSON 格式、规则执行与导入行为，用于兼容性设计。本项目不包含或重新分发其源码、资源、图标或书源数据，与 Legado 项目及其贡献者无隶属、赞助或背书关系。参考链接与字段说明见 [docs/LEGADO_3.25_NOTES.md](docs/LEGADO_3.25_NOTES.md)。
- **Microsoft Edge / Windows**：Windows 独立窗口只调用用户系统已安装的 Edge 应用模式；不随仓库分发 Edge。Edge 与 Windows 属其各自权利人。
- **Node.js**：本仓库不提交 Node 运行时二进制；打包脚本从用户本机复制官方 Node 运行时用于 Windows 免安装包。Node.js 属其各自权利人并适用其许可证。
- **Lit2Go**：只作为早期公开公版教育类测试候选被本地试验记录过一次（未随仓库分发其内容、截图或数据）；与该项目无关联或背书。

## 设计参考：apple-design-skill

- **项目**：[dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)（skill 名 `apple-design`，MIT）。
- **本项目中的用途**：1.0.3 的页面重构（布局、导航、控件、浅/深色语义色、无障碍与交互确认）使用了该仓库的 `references/web-build.md`、`references/tokens.md` 与 `references/hig/` 中的设计参考，并运行其 `scripts/contrast.mjs` 核对对比度。仅作为设计/验证参考使用，本项目不内嵌或重新分发该 skill 的源码、提示词或 Apple HIG 文本。
- **归属说明**：该 skill 的代码、策划指南与跨平台笔记采用 MIT 许可；其 `references/hig/` 中的 guideline 文本来自 Apple Inc. 公开发布的 Human Interface Guidelines，不属于该 MIT 许可范围。该项目与 Apple 无关联，也未获得 Apple 背书；本项目与该 skill 的作者同样无隶属、赞助或背书关系。

## 原创测试数据声明

`tests/fixtures-data.mjs` 与自建夹具中的小说名、作者名、章节名、正文段落均为本项目为离线回归原创的虚构示例文本，不来自任何真实小说或第三方站点；站点名“清风书阁/寒山书社/竹语书斋/莲花书舍/梅岭书屋/柳岸书坊/…”等仅作测试标识。`docs/screenshots/` 与本机界面中的结果截图只展示该原创夹具的本地运行结果，不含真实第三方站点内容。

## 合规提醒

本仓库中的名称、链接与参考仅用于说明技术互操作与来源，不构成对任何第三方项目、站点、内容或服务的认可、授权或推荐。使用本项目及依赖前，请阅读 [COMPLIANCE.md](COMPLIANCE.md) 并确认你有合法权利与授权。

最后更新：2026-12-30（对应版本 `1.0.3.123019`）。如发现第三方权属标注遗漏或不当，请按 [COMPLIANCE.md](COMPLIANCE.md) 第 6 节联系处理。
