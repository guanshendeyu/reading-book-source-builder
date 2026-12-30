# 书源小助手1.0.7（本地验证版，暂未发布）

- 日期：2026-12-30
- 状态：本地修改（基于 1.0.6），**未上传 GitHub/Gitee**
- 许可：MIT

## 用户要求

- 去掉“书源文件”这个功能。
- 不再保存 JSON 副本。

## 1.0.7 改动

### 不再自动保存书源 JSON 副本
- `src/history-store.mjs` 重写为纯历史存储：只保存网站历史与书源历史到 `history.json`；不再写任何时间戳书源 `.json` 文件，也不再创建 `书源` 文件夹。
- 生成通过/仅部分通过时，仍在内存与 `history.json` 里保留书源历史记录（含 `source` 对象，供历史页「复制」/「填入网址」）；记录不再包含 `savedPath`、`saveError`、`filename`、`folder` 等文件保存信息。
- 结果页文案从“已保存到书源文件夹”改为“已将书源记录到「历史」，可随时复制或填入网址；不会自动保存 JSON 文件副本。”
- 结果页的「复制书源 / 复制草稿」「下载 JSON / 下载草稿 JSON」仍需用户手动点击；它们是明确的单次用户操作，不是自动保存副本。书源历史中的「复制」同样需手动点击。
- 旧版 `history.json` 可以继续读取：旧的 `savedPath` / `saveError` / `filename` / `settings` 字段会被忽略并在下次写入时清理；旧版本保存的 `.json` 文件不会被删除或改动。

### 去掉“书源文件”功能与设置区块
- 删除设置页整个「书源文件」区块：保存文件夹、更改…、查看文件夹、使用默认、手动输入文件夹路径、受限提示等所有 UI；设置页现在只保留「关于」与「使用边界」。
- 删除前端文件夹弹层、复制路径、在资源管理器中打开、文件列表渲染、所有文件夹操作函数与事件监听。
- 删除服务端接口：`GET /api/settings/source-dir/files`、`POST /api/settings/source-dir`、`/open`、`/pick`、`/reset`；`GET /api/history` 不再返回 `settings` / `restrictedStorage`。
- 删除服务端文件夹选择/打开辅助函数及相关子进程导入。
- 清空历史确认弹层移除“同时删除本工具保存的书源文件”勾选项及文件计数；`DELETE /api/history` 只清记录，忽略旧客户端传入的 `deleteFiles`；不再返回 `deletedFiles` / `fileErrors`。
- 历史页清空说明改为只清记录不删文件；历史页空状态改为“生成…会记录在这里，可随时复制或填入网址；不会自动保存 JSON 文件”；页脚改为“历史记录只保存在本机”。
- 清理不再使用的文件夹弹层/受限提示 CSS。

### 保留
- 应用数据目录的可写性回退：常规 `%LOCALAPPDATA%\BookSourcePilot\history.json`；若打包进程在受限环境不可写则自动用解压目录 `data\history.json`（仍只存历史，不存书源副本）。
- 界面重做、输入区双按钮、清空网址与历史分离、网站历史、书源历史复制/填入网址、1.0.1 安全 / 1.0.2 分页修复全部保留。

## 验证

- 重写 `tests/history.test.mjs` 覆盖：
  1. 生成后只有 `data\history.json`，不产生任何书源 JSON 副本或 sources 文件夹；记录无 `savedPath`/`saveError`/`filename`；重启后历史保留。
  2. 旧版 `history.json` 兼容：忽略/清理 savedPath/settings，不触碰旧文件。
  3. 一键清空：清空记录但不删除任何文件（即使旧客户端传 deleteFiles:true）；scope/同源/JSON 校验。
  4. 失败分析只留网站历史，无书源历史、无 JSON 副本。
  5. 旧书源文件/文件夹接口已移除（GET 404、POST 405），调用不创建文件夹。
- `node --test tests/*.test.mjs`：预计 65/65（实际见提交后测试输出）。
- `ui-check.mjs` 更新：结果状态等待“已将书源记录到”；断言 dataDir 只有 history.json；设置页 `#source-files-title`/`#source-dir-*`/`#folder-dialog` 数量 0、`#about-version` 1.0.7；清空弹层无 `#clear-files-row`/`#clear-delete-files`；清空前后无 JSON 副本。
- 打包后 `window-smoke --packaged --vbs` 另测；本地 zip 生成后记录 hash。
- 仍未 push / 未 tag / 未上传；远端 Releases 仍只有 v1.0.0–v1.0.2。
