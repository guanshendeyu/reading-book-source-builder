# 书源小助手1.0.3

- 发布日期：2026-12-30
- Tag：`v1.0.3`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.0.3-win32-x64.zip`（Windows 10/11 x64；随附同名 `.sha256` 校验文件）

> **界面重做 + 网站/书源历史 + 输入区调整版本（基于 1.0.2），并已移除“书源文件”功能、不再自动保存书源 JSON 副本。** 界面设计使用 [`dickwu/apple-design-skill`](https://github.com/dickwu/apple-design-skill)（`apple-design`，MIT）；本项目与该 skill 作者及 Apple 均无隶属、赞助或背书关系，详见 [NOTICE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/NOTICE.md)。1.0.1 安全修复与 1.0.2 站点级目录分页探测全部保留；书源生成/验证规则未改。

## 1. 界面重做（`apple-design` skill）

页面重构以 **[dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)** 的 `apple-design` skill / web build track 为依据（使用了 `references/web-build.md`、`references/tokens.md`、`references/hig/` 与 `scripts/contrast.mjs`）：

- **自适应导航**：≥900px 为左侧 260px 玻璃侧边栏 + 顶部工具栏；窄屏为底部浮动玻璃标签栏（制作 / 历史 / 设置）。
- **跟随系统外观**：只用 `prefers-color-scheme` 的浅色/深色令牌，不提供 App 内主题开关；响应“减少动态/透明/增强对比”偏好，键盘焦点可见。
- **系统字体与语义色**：不加载外部字体、图标或图片；系统字体栈、语义色令牌、内联描边 SVG 图标；44px 最小点击区。
- **层级与控件**：内容列最大 720px；分组列表 22px 圆角；技术诊断/规则 JSON 折叠；清空操作通过可取消的确认面板（宽屏居中、窄屏底部 sheet，默认焦点在取消）。
- **对比度**：`contrast.mjs` 全部通过（浅/深各 8 对，最低 4.55:1；27 个令牌与 tokens.md 一致）。

## 2. 输入区与清空分离

- 「网站首页网址」输入框独占整行，不再在框内嵌清除图标。
- 输入框下方两个按钮等宽并排：左侧**清空网站链接**（secondary），右侧**开始制作**（primary）；整体与输入框左右对齐。390px 窄屏仍并排、等宽、对齐；≤380px 隐藏按钮图标避免文字溢出。
- 点击「清空网站链接」只清空当前输入并重新聚焦，**不影响网站历史或书源历史**；输入为空或任务进行中时按钮禁用。
- 工具栏右上角没有全局「清空」按钮；清空历史的入口只在历史页。
- 清空历史记录**不再清空当前输入的网址**，确认面板只列出“网站历史 / 书源历史”两项。

## 3. 网站历史、书源历史与本机存储

- **网站历史**：提交分析即记录（运行中/通过/部分通过/失败）；同网址去重置顶；最多 25 条；历史页可查看站点名、网址、状态、关键词、时间，并「填入网址」；首页显示最近 3 个快捷项。
- **书源历史**：生成通过或仅部分通过的书源时，把书源记入 `history.json` 的书源历史，最多 30 条；历史页可「复制」或「填入网址」。只保存历史记录，**不再自动保存任何独立 JSON 文件副本**。结果页的「复制书源 / 复制草稿」「下载 JSON / 下载草稿 JSON」仍需用户手动点击触发，不属于自动保存。
- **本机持久化**：常规环境保存在 `%LOCALAPPDATA%\BookSourcePilot\history.json`；若该位置对当前打包进程不可写，应用自动回退到解压目录的 `data\history.json`。每次写入先写临时文件再替换，损坏文件自动备份并重置。全部只在本机，不上传。
- **清空历史**：历史页提供按分区清空与「清空所有记录…」；确认面板说明只清记录。清空只移除对应历史记录，**不删除任何文件**，也不影响当前输入的网址；被清空的记录无法恢复。

## 4. 已移除“书源文件”功能

- 设置页删除整个「书源文件」区块：不再有保存文件夹、更改…、查看文件夹、使用默认、手动输入路径或文件夹弹窗。
- 后端不再写入任何时间戳书源 `.json`，也不再创建书源文件夹；不再提供文件夹选择/打开/列文件等服务端接口。
- 设置页现在只保留「关于」（版本 1.0.3）与「使用边界」。
- 旧版 `history.json` 中的 `savedPath` / `saveError` / `filename` / `settings` 字段会被忽略并在下次写入时清理；旧版本已经保存的 `.json` 文件不会被删除、移动或改动。
- 页面/安装目录没有“正式版/阅读书源自建小工具”等旧字样；侧边栏显示 `书源小助手 1.0.3`，安装目录 `书源小助手-1.0.3`，Release 标题 `书源小助手1.0.3`。

## 5. 验证

- 自动化回归：**65 项全部通过**（`node --test tests/*.test.mjs`，覆盖原始生成/验证、历史仅写 `history.json` 不写书源副本、旧历史兼容且不删旧文件、清空只清记录、旧设置接口已移除等）。
- 真实 Edge 无头浏览器界面验收：桌面/窄屏布局、双按钮对齐、清空输入与历史分离、清空确认面板、设置页无「书源文件」、生成后无 `.json` 副本、无 console/page error。
- 打包后 `node scripts/window-smoke.mjs --packaged --vbs`：health version `1.0.3`；清风书阁本地全链路通过；手动下载 JSON 1750 字节单元素数组；退出码 0。
- `npm audit --omit=dev`：0 known vulnerabilities（依赖未改）。

## 6. 安装与校验

1. 从本 Release 下载 `booksource-pilot-1.0.3-win32-x64.zip` 及同名 `.sha256`。
2. 在 PowerShell 校验：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.0.3-win32-x64.zip'
   ```

   与 `.sha256` 中的值比对；不一致请不要运行。
3. 关闭旧版窗口，解压到**新的空目录**；目录名为 `书源小助手-1.0.3`，双击其中的 `书源小助手.vbs`（或 `书源小助手（命令行）.cmd`）。
4. 页面/侧边栏/设置关于显示版本 **1.0.3**。

## 7. 已知边界

- 仍只支持公开、无需登录、无需脚本渲染的静态 HTML 页面；本地验证通过 ≠ 真机通过 ≠ 法律授权。
- 1.0.3 **不提供**书源文件夹管理或自动保存 JSON 副本；如需保存书源，请使用结果页的「复制书源」或「下载 JSON」。清空历史只清记录，不删除任何文件。
- 失败任务只进入网站历史，不保存书源。历史最多保留 25 条网站 / 30 条书源。
- 完整说明与边界见 [README](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/README.md)。
