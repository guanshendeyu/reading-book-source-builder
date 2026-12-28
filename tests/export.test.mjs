import test from 'node:test';
import assert from 'node:assert/strict';
import { toLegadoImportValue, toLegadoImportText } from '../public/export-format.js';

test('导出给阅读 3.25 的 JSON 根必须是单元素数组（剪贴板/本地文件/网络导入通用）', () => {
  const source = { bookSourceUrl: 'https://example.com', bookSourceName: '示例书源', bookSourceType: 0, ruleContent: { content: '@css:#content@html' } };
  const value = toLegadoImportValue(source);
  assert.ok(Array.isArray(value));
  assert.equal(value.length, 1);
  assert.equal(value[0], source, '导出数组包含原书源对象，不改写字段');
  const text = toLegadoImportText(source);
  assert.equal(text[0], '[');
  const parsed = JSON.parse(text);
  assert.equal(Array.isArray(parsed), true);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], source);
  // 已确认：单对象不能被直接交给 fromJsonArray 的本地文件/网络导入路径。
  assert.equal(text.trimStart()[0], '[', '首个非空白字符必须是 BEGIN_ARRAY 的 [，而不是 BEGIN_OBJECT 的 {');
});

test('导出格式函数拒绝非对象输入，不把错误数据伪装成合法数组', () => {
  for (const bad of [null, undefined, 'text', 42, []]) {
    assert.throws(() => toLegadoImportValue(bad), TypeError);
  }
});
