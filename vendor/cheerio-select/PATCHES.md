# 内嵌的 `cheerio-select`：安全修补说明

来源：npm 包 `cheerio-select@2.1.0`（BSD-2-Clause，原始 `LICENSE` 与 `README.md` 一并保留）。

`cheerio@1.2.0`（npm 最新发布版）仍依赖 `cheerio-select@2.1.0`，后者锁定的旧版
`css-select@5` / `css-what@6` / `domutils@3` 存在已知的解析器拒绝服务漏洞
（GHSA-42h4-gpjh-8xhf、GHSA-qx47-vpjg-465w、GHSA-f3vc-4w2g-4762、GHSA-5pwf-qwq7-cwxj、
GHSA-pvqx-4ghw-x6gp、GHSA-67qx-9g9r-35qr、GHSA-4x64-245j-54h4、GHSA-2xp8-p559-r942、
GHSA-9j36-46c5-8qff）。已修复版本是新的主版本（`domutils@4.1.2`、`css-select@7.0.0`、
`css-what@8.1.0`），旧包不能只靠 semver 覆盖直接运行，所以这里内嵌一份最小改动的 ESM 构建。

相对发布版 `lib/esm/index.js` 的改动只有三处（其余 `lib/esm` 文件与发布版一致）：

1. `css-select` 的 `_compileToken` 已不存在，改为调用公开导出的 `_compileUnsafe`
   （两者签名相同：`(已解析的选择器, options, context)`）。
2. `css-select` 不再从入口导出 `filters` / `pseudos` / `aliases`；删除这行未用的转出口。
   `cheerio` 只使用 `select` / `is` / `filter` / `some`，不依赖该出口。
3. `domutils@4` 不再导出 `isTag`；从 `domhandler` 导入 `isTag`，并替换原 `DomUtils.isTag` 引用。

`package.json` 同步改为只发布 ESM 入口，并把依赖范围提升到上述已修复版本。根目录的
`package.json` 用 `file:vendor/cheerio-select` 引用此目录，并用 `overrides` 统一
`parse5@8.1.1`、`domutils@4.1.2`、`css-what@8.1.0` 等传递依赖，使 `npm audit --omit=dev`
不再报告这些公告。升级 `cheerio` 后若上游已发布兼容新依赖的 `cheerio-select`，可移除本目录。
