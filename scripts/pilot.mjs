#!/usr/bin/env node
/**
 * 命令行工具：
 *   node scripts/pilot.mjs --fixtures            跑离线站型/反例回归并输出证据 JSON
 *   node scripts/pilot.mjs <网址> [--keyword 词]  对公网网址运行（默认不允许任何内网地址）
 * 选项：--out <文件>  --delay <毫秒>  --allow-local-test（仅供本地回归，允许 127.0.0.1）
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fetcher } from '../src/core/fetcher.mjs';
import { generateBookSource, PILOT_VERSION } from '../src/core/generate.mjs';
import { startFixtureServer } from '../tests/fixture-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function option(name, fallback = '') {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
}
const allowLocal = args.includes('--allow-local-test') || args.includes('--fixtures');
const delay = Number(option('--delay', args.includes('--fixtures') ? '0' : '800')) || 0;
const keywordOverride = option('--keyword', '');

async function runOne(url, label, extra = {}) {
  const opts = { allowPrivate: allowLocal, minDelayMs: allowLocal ? Math.min(delay, 5) : delay, timeoutMs: 20000, maxRequests: extra.maxRequests ?? 320, maxBytes: 5 * 1024 * 1024 };
  const fetcher = new Fetcher(opts);
  const validatorFetcher = new Fetcher({ ...opts, maxRequests: 500 });
  const started = Date.now();
  const { source, report } = await generateBookSource(url, { fetcher, validatorFetcher, keyword: keywordOverride || '' });
  return { label, url, ms: Date.now() - started, source, report };
}

if (args.includes('--fixtures')) {
  const main = await startFixtureServer();
  const blocked = await startFixtureServer({ robotsText: 'User-agent: *\nDisallow: /blocked/search\nAllow: /\n' });
  const expected = [
    ['qingfeng', 'GET 语义化 HTML', 'passed'],
    ['hanshan', 'POST 搜索 + 隐藏字段', 'passed'],
    ['bamboo', 'GBK + br 正文', 'passed'],
    ['lotus', 'og:novel 元数据 + 独立目录', 'passed'],
    ['plum', '懒加载封面 + 倒序目录', 'passed'],
    ['willow', '同页目录 + anchor 列表', 'passed'],
    ['jssearch', '脚本搜索结果（应拒绝）', 'failed', 'SEARCH_RULE_NOT_FOUND'],
    ['login', '登录限制（应拒绝）', 'failed', 'SEARCH_RULE_NOT_FOUND'],
    ['single', '单个结果不足交叉验证（应拒绝）', 'failed', 'SEARCH_RULE_NOT_FOUND'],
    ['jspage', '脚本正文（应拒绝）', 'failed', 'CONTENT_RULE_NOT_FOUND'],
    ['nosearch', '无搜索入口（应拒绝）', 'failed', 'NO_SEARCH_FORM'],
    ['blocked', 'robots 禁止搜索（应停止）', 'failed', 'ROBOTS_DISALLOWED'],
  ];
  const rows = [];
  let allExpected = true;
  try {
    console.log('离线站型回归（原创自建测试站；不等于真实站点成功率）\n');
    for (const [site, note, want, code] of expected) {
      const base = site === 'blocked' ? blocked.url : main.url;
      const r = await runOne(`${base}/${site}/`, note);
      const got = r.report.error?.code || r.report.status;
      const ok = r.report.status === want && (!code || r.report.error?.code === code);
      if (!ok) allExpected = false;
      const word = r.report.keyword || '—';
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${site.padEnd(9)} 期望=${want.padEnd(6)} 实际=${r.report.status.padEnd(6)} 关键词=${word} 用时=${r.ms}ms 请求=${r.report.requestsByPhase.analysis}/${r.report.requestsByPhase.validation}`);
      if (r.report.error) console.log(`      ${r.report.error.code}: ${r.report.error.message.slice(0, 95)}`);
      rows.push({ site, note, expected: want, expectedError: code || null, actual: r.report.status, actualError: r.report.error?.code || null, ok, ms: r.ms, keyword: r.report.keyword || '', summary: r.report.summary, report: r.report, source: ok && want === 'passed' ? r.source : undefined });
    }
    const report = {
      kind: 'offline-fixtures', tool: '书源小助手（正式版）', version: PILOT_VERSION, at: new Date().toISOString(), node: process.version, platform: process.platform, arch: process.arch,
      policy: '原创自建测试站；只测离线回归。真实 Android 3.25 导入与真实第三方站点成功率不在此结果内。',
      counts: { total: rows.length, matchedExpectation: rows.filter((x) => x.ok).length, passedSources: rows.filter((x) => x.actual === 'passed').length, rejectedAsExpected: rows.filter((x) => x.expected === 'failed' && x.ok).length },
      allMatchedExpectation: allExpected, rows,
    };
    const out = path.resolve(root, option('--out', 'artifacts/pilot-fixture-report.json'));
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, JSON.stringify(report, null, 2), 'utf8');
    console.log(`\n符合预期：${report.counts.matchedExpectation}/${report.counts.total}；正例通过 ${report.counts.passedSources}；反例按预期拒绝 ${report.counts.rejectedAsExpected}`);
    console.log('证据：' + out);
    if (!allExpected) process.exitCode = 1;
  } finally {
    await main.close();
    await blocked.close();
  }
} else {
  const urls = args.filter((x, i) => !x.startsWith('--') && args[i - 1] !== '--out' && args[i - 1] !== '--delay' && args[i - 1] !== '--keyword');
  if (!urls.length) {
    console.log('用法：node scripts/pilot.mjs --fixtures | node scripts/pilot.mjs <网址> [--keyword 关键词] [--delay 900] [--out 文件]');
    process.exit(1);
  }
  const results = [];
  for (const url of urls) {
    console.log(`\n→ ${url}`);
    const r = await runOne(url, url);
    console.log(`${r.report.status.toUpperCase()} | ${r.ms}ms | ${r.report.summary}`);
    for (const s of r.report.stages) if (s.status !== 'skipped') console.log(`  ${s.status.padEnd(6)} ${s.label}：${s.message.slice(0, 160)}`);
    if (r.report.error) console.log(`  错误码：${r.report.error.code}`);
    results.push({ url, ms: r.ms, status: r.report.status, error: r.report.error || null, report: r.report, source: r.source });
  }
  const out = path.resolve(root, option('--out', 'artifacts/pilot-url-report.json'));
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, JSON.stringify({ kind: 'url-run', version: PILOT_VERSION, at: new Date().toISOString(), node: process.version, platform: process.platform, allowLocal, results }, null, 2), 'utf8');
  console.log('\n证据：' + out);
  console.log('提醒：本地通过不是 Android 3.25 真机实测；真实站点只应按其 robots.txt、服务条款与授权范围使用。');
}
