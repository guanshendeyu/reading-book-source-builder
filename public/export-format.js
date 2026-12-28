/**
 * 原版阅读 3.25 的导入实现（ImportBookSourceViewModel.kt）：
 * - 复制粘贴文本（书源管理 → 从剪贴板导入）既可识别单个对象，也可识别 JSON 数组；
 * - 本地文件导入与网络导入走 GSON.fromJsonArray，JSON 根必须是数组（BEGIN_ARRAY）。
 * 因此对外交付的复制文本、JSON 文件、界面预览统一使用“单元素数组 [书源]”，
 * 内部生成、校验、报告仍然使用单个书源对象。
 */
export function toLegadoImportValue(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('书源必须是一个对象');
  }
  return [source];
}

export function toLegadoImportText(source) {
  return JSON.stringify(toLegadoImportValue(source), null, 2);
}
