# 阅读书源自建小工具（书源小助手）正式版 1.1.0

- 发布日期：2026-12-30
- Tag：`v1.1.0`
- 许可证：MIT
- 发布仓库：<https://github.com/guanshendeyu/reading-book-source-builder>
- 预构建资产：`booksource-pilot-1.1.0-win32-x64.zip`（Windows 10/11 x64；随附同名 `.sha256` 校验文件）

> **界面与历史功能版本，建议升级。** 页面重做使用了 **[dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)**（skill 名 `apple-design`，MIT）的 web build track、设计令牌与 HIG 参考；新增一键清空网站链接、网站历史、书源历史，并可选择书源自动归档到哪个本机文件夹。1.0.1 的安全修复与 1.0.2 的站点级目录分页探测全部保留；书源生成/验证逻辑与导出格式未改。该 skill 及 Apple 与本项目均无隶属、赞助或背书关系；详见 [NOTICE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/NOTICE.md)。

> **合规优先：仅限自建、已获授权、公版内容或明确允许自动化访问的公开 HTML 页面。** 使用前请阅读 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md)。

## 界面重做

以 **[dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)** 的 `apple-design` skill / web build track 为依据（使用了 `references/web-build.md`、`references/tokens.md`、`references/hig/` 与 `scripts/contrast.mjs`；macOS-like 侧边栏用于常规宽度，iOS-like 底部标签栏用于窄窗口）：

- **自适应导航**：≥900px 显示左侧 260px 侧边栏（制作 / 历史 / 设置）与顶部工具栏；<900px 改为底部浮动玻璃标签栏。切换时功能不消失，仅呈现方式改变（`layout.md › Adaptability`、`materials.md › Liquid Glass`：玻璃只用于导航功能层，不用在内容卡片）。
- **跟随系统外观**：只用 `prefers-color-scheme` 的浅色/深色令牌，不提供 App 内主题开关（`dark-mode.md › Best practices`）。另响应 `prefers-reduced-motion`、`prefers-reduced-transparency`、`prefers-contrast: more`；键盘焦点可见。
- **系统字体与语义色**：不加载任何外部字体、图标或图片；使用系统字体栈、Apple 风格语义色令牌（`typography.md › Using system fonts`、`color.md › Best practices`）。线性图标为内联 SVG。
- **层级与控件**：内容列最大 720px；标题/正文/脚注按 HIG 级别；按钮 44px 最小点击区，主按钮每个视图不超过一两个；表单用可见标签 + 占位提示（`accessibility.md › Mobility`、`buttons.md › Style`、`text-fields.md › Best practices`）。
- **分组与渐进披露**：历史与设置使用 22px 圆角分组列表；高级关键词、手动填写路径使用 disclosure；技术诊断、规则 JSON 仍折叠在次要区。
- **破坏性操作**：清空一律经过可取消的确认面板；默认焦点在“取消”；确认按钮为红色 destructive 样式，并明确说明将清空什么（`alerts.md › Best practices`、`buttons.md › Role`）。宽屏为居中警告面板，窄屏为底部 sheet。
- **对比度**：`contrast.mjs` 对 `public/styles.css` + `references/tokens.md` 的 27 个令牌、浅/深各 8 对文字组合全部通过（最低 4.55:1）；另核对自定义状态色在浅/深背景的对比度 ≥ 4.9:1。

## 新功能

### 1. 一键清空网站链接
首页网址输入框尾部新增清除按钮（有内容时可点，键盘可达，`aria-label="清空网站链接"`）。点击立即清空输入并聚焦，不影响历史；对应 HIG `text-fields.md › Mobile` 的 Clear button 建议，桌面宽度同样可用。

### 2. 网站历史
- 每次提交分析就记录网站（运行中、通过、部分通过、失败都有状态）；同一网址去重并置顶；最多 25 条。
- 历史页可查看站点名、网址、状态、关键词、时间，并「填入网址」立即回到制作；首页显示最近 3 个「最近使用」快捷项。

### 3. 书源历史与本机自动归档
- 生成通过或仅部分通过的书源时，自动另存一份带时间戳的**单元素数组 JSON** 到书源文件夹，并进入书源历史；最多 30 条。
- 记录包括站点名、状态、关键词、生成/保存时间、完整保存路径、可复制的书源对象；历史页可「复制」或「填入网址」。
- 文件夹写入失败（权限、磁盘等）不会让生成失败：该条历史仍保留，显示失败原因；页面仍可复制/下载。
- 同一秒重复生成会自动为文件追加序号；超出记录上限时只裁剪历史记录，不删除旧文件。

### 4. 可更改书源保存文件夹
「设置 → 书源文件 → 保存文件夹」显示当前路径与默认路径：
- **更改…**：Windows 上由本地服务弹出系统原生文件夹选择窗口（PowerShell + `FolderBrowserDialog`；非 Windows 环境下不可用并会提示手动输入）。
- **打开文件夹**：在资源管理器中打开当前书源文件夹（不存在则先创建）。
- **使用默认**：恢复默认文件夹。
- **手动输入文件夹路径**：填写绝对路径后「使用此路径」，适合选择窗口无法打开或非 Windows 环境。
- 切换文件夹后，新书源进入新文件夹；旧书源文件和记录保持原位。设置写入 `history.json`，重启工具仍生效。
- 默认位置：Windows `%USERPROFILE%\Documents\书源小助手\书源`；测试/演示模式使用隔离的临时目录（不会污染真实 `Documents`）。

### 5. 一键清空记录（默认不删文件）
顶部工具栏「清空」、历史页「清空所有记录…」、设置页「清空所有记录…」都打开同一确认面板；也可按分区清空「网站历史」或「书源历史」。
- 清空全部时同时清空当前输入的网址（即“网站链接 + 网站历史 + 书源历史”一次完成）。
- 默认**只移除记录，不删除已保存的 JSON 文件**。
- 面板提供复选框「同时删除本工具保存的书源文件（N 个）」，默认未勾选；只有显式勾选才会删除历史中记录、保存时由本工具写出且仍是普通 `.json` 的文件。文件夹中的其它文件（包括用户自己的 `keep-me.json`）不会被删除；不会递归删除目录。
- 无法删除的文件（被占用等）会在提示中报告，记录已经清空。

## 本机存储与隐私

- 历史/设置文件：`%LOCALAPPDATA%\BookSourcePilot\history.json`（可用环境变量 `PILOT_DATA_DIR` 重定向；打包窗口的临时 Edge profile 被清理后仍保留历史）。每次写入先写临时文件再替换，文件损坏时保留 `.corrupt-*.bak` 并重置，不让工具无法启动。
- 服务端新增只监听本机、校验同源与 `application/json` 的接口：`GET /api/history`、`DELETE /api/history`、`POST /api/settings/source-dir`（含 `/pick`、`/reset`、`/open`）。
- 全部历史、路径和归档只在本机；没有云同步、遥测或外部请求。真实站点名称/URL 会进入本机历史，请勿把 `history.json` 或写入的书源副本公开上传。

## 验证

- 自动化回归：**64 项全部通过**（`node --test tests/*.test.mjs`；新增 4 项历史/文件夹/清空 API 测试）。
  - 生成后自动保存、服务重启后历史仍在；
  - 更改文件夹后新书源进入新目录、旧文件保留、非法路径 400、跨源/非 JSON 拒绝；
  - 清空网站历史/书源历史/全部，`deleteFiles` 默认 false 保留文件，显式 true 只删记录中的 JSON，保留哨兵文件 `keep-me.json` 与旧历史文件；
  - 失败任务留下网站历史但不生成书源记录/文件。
- 使用真实 Edge 无头浏览器做界面验收：桌面浅色/深色、390px 窄屏、清空确认面板、历史页、设置页手动改路径与恢复默认、一键清空网站链接、清空记录不删文件；无 console/page error，无横向溢出。
- `npm audit --omit=dev`：**0 known vulnerabilities**；依赖版本未改。
- 打包后的窗口冒烟见交接文档；最终 ZIP 的 SHA-256 记录在交接文档与 `.sha256` 文件中。

## 安装与校验（Windows 10/11）

1. 从本 Release 下载 `booksource-pilot-1.1.0-win32-x64.zip` 及同名 `.sha256` 文件。
2. 在 PowerShell 校验（推荐）：

   ```powershell
   Get-FileHash -Algorithm SHA256 'booksource-pilot-1.1.0-win32-x64.zip'
   ```

   与 `.sha256` 里的值比对；不一致请不要运行。
3. 关闭旧版 `书源小助手` 窗口，解压到新目录，双击 `书源小助手.vbs`（或 `书源小助手（命令行）.cmd`）。
4. 页面底部/侧边栏应显示 **1.1.0**。首次升级不会自动导入旧版历史；新版本此后会自动记录。
5. 历史清空不可恢复；若要保留书源文件，清空时不要勾选删除复选框。书源生成/验证规则与 1.0.2 一致，已有书源 JSON 不受升级影响。

## 已知边界与限制

- 界面重做和本机历史功能不改变生成器/验证器的规则子集与合规边界：仍只支持公开、无需登录、无需脚本渲染的静态 HTML；本地通过 ≠ 真机通过 ≠ 法律授权。
- 自动归档发生在**生成任务结束**时（通过或仅部分通过/草稿）；失败任务只进入网站历史，不保存书源。
- 书源文件夹选择窗口仅 Windows 可用；其它系统请用手动路径。文件夹必须是本机绝对路径；权限不足会明确报错。
- 清空文件只针对本工具历史记录中的 `.json`。如果用户之后手动移动/重命名了文件，记录中的旧路径将无法删除（会跳过不存在项）；本工具不会搜索整个文件夹。
- 浏览器/本机服务只绑定 `127.0.0.1`；在同一台电脑上运行不受信任的本地程序仍可能读取这些本机文件，请自行保护 Windows 账户与目录权限。

## 更新、问题与安全

- 源码与问题：<https://github.com/guanshendeyu/reading-book-source-builder>
- 安全漏洞请通过 GitHub Security Advisory 私下报告，不要公开贴出利用细节、真实站点信息、令牌或个人数据。
- 权利/下架请求见 [COMPLIANCE.md](https://github.com/guanshendeyu/reading-book-source-builder/blob/main/COMPLIANCE.md) 第 6 节。

**请在合法授权范围内使用。**
