import { toLegadoImportText } from './export-format.js';

const STAGES = [
  { id: 'fetch', label: '打开网站' },
  { id: 'search', label: '寻找搜索并验证结果' },
  { id: 'detail', label: '读取详情' },
  { id: 'toc', label: '识别目录' },
  { id: 'content', label: '抽取并交叉验证正文' },
  { id: 'validate', label: '本地全链路验收' },
];

const PENDING_MESSAGES = {
  fetch: '检查公开页面与 robots.txt',
  search: '找到搜索框，自动选一本样书',
  detail: '核对书名，寻找目录入口',
  toc: '识别章节列表与排序',
  content: '用两个不同章节交叉验证',
  validate: '重新联网，独立再跑一遍',
};

const state = {
  busy: false,
  health: null,
  timer: null,
  currentJobId: null,
  lastProgress: [],
  lastReport: null,
};

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') {
      for (const [k, v] of Object.entries(value)) node.dataset[k] = v;
    } else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const append = (child) => {
    if (child == null || child === false) return;
    if (Array.isArray(child)) child.forEach(append);
    else if (child instanceof Node) node.append(child);
    else node.append(document.createTextNode(String(child)));
  };
  children.forEach(append);
  return node;
}

let toastTimer = null;
function toast(message) {
  let box = document.getElementById('toast');
  if (!box) {
    box = el('div', { id: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(box);
  }
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 2300);
}

function formatNumber(n) {
  return new Intl.NumberFormat('zh-CN').format(Number(n) || 0);
}

function statusLabel(status) {
  return { passed: '本地全链路通过', partial: '仅部分通过', failed: '未通过本地验证' }[status] || '等待验证';
}

function safeFileName(name) {
  return String(name || '书源').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || '书源';
}

function makeError(message) {
  const error = new Error(message);
  error.userMessage = message;
  return error;
}

function showFormError(message) {
  const box = $('form-error');
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    $('site-url').closest('.input-row').classList.remove('has-error');
    return;
  }
  box.textContent = message;
  box.hidden = false;
  $('site-url').closest('.input-row').classList.add('has-error');
}

function setBusy(busy) {
  state.busy = busy;
  const btn = $('start-btn');
  btn.disabled = busy;
  const label = btn.querySelector('.btn-text');
  const arrow = btn.querySelector('svg');
  let spinner = btn.querySelector('.btn-spinner');
  if (busy) {
    label.textContent = '正在制作…';
    if (!spinner) {
      spinner = el('span', { class: 'btn-spinner', 'aria-hidden': 'true' });
      btn.prepend(spinner);
    }
    if (arrow) arrow.style.display = 'none';
  } else {
    label.textContent = '开始制作';
    if (spinner) spinner.remove();
    if (arrow) arrow.style.display = '';
  }
  for (const b of document.querySelectorAll('.demo-btn')) b.disabled = busy;
  $('site-url').readOnly = busy;
  $('keyword-override').readOnly = busy;
}

function setJobBadge(stateName, text) {
  const badge = $('job-badge');
  badge.className = 'job-badge ' + stateName;
  const dot = el('i', { 'aria-hidden': 'true' });
  badge.replaceChildren(dot, document.createTextNode(text));
}

function renderProgressSkeleton() {
  const list = $('progress-list');
  list.replaceChildren(...STAGES.map((stage, i) => el('li', { class: 'step pending', dataset: { stage: stage.id } },
    el('span', { class: 'step-dot', 'aria-hidden': 'true' }, el('span', { text: String(i + 1) })),
    el('div', { class: 'step-copy' },
      el('span', { class: 'step-label', text: stage.label }),
      el('span', { class: 'step-msg', text: PENDING_MESSAGES[stage.id] }),
    ),
  )));
}

function updateProgress(progress, jobState) {
  const map = new Map((progress || []).map((p) => [p.id, p]));
  for (const [index, stage] of STAGES.entries()) {
    const li = document.querySelector(`.step[data-stage="${stage.id}"]`);
    if (!li) continue;
    const p = map.get(stage.id);
    const status = p?.status || 'pending';
    li.className = 'step ' + status;
    const dot = li.querySelector('.step-dot');
    if (dot) dot.firstElementChild.textContent = status === 'pass' ? '✓' : status === 'fail' ? '×' : status === 'partial' ? '!' : status === 'pending' ? String(index + 1) : '';
    li.querySelector('.step-label').textContent = stage.label;
    li.querySelector('.step-msg').textContent = p?.message || (status === 'running' ? '正在处理…' : PENDING_MESSAGES[stage.id]);
  }
  const running = (progress || []).filter((p) => p.status === 'running').pop();
  if (jobState === 'running' || jobState === 'queued') {
    $('progress-title').textContent = running?.label || '正在分析网站';
    setJobBadge('running', '制作中');
  } else if (jobState === 'done') {
    const status = state.lastReport?.status || 'failed';
    $('progress-title').textContent = status === 'passed' ? '验证完成' : status === 'partial' ? '请先看提示' : '这次没有通过';
    setJobBadge(status, { passed: '全链路通过', partial: '部分通过', failed: '未通过' }[status] || '完成');
  } else if (jobState === 'error') {
    $('progress-title').textContent = '本次分析中断';
    setJobBadge('failed', '未完成');
  }
}

function awaitingCard() {
  return el('div', { class: 'awaiting-card' },
    el('div', { class: 'awaiting-art', 'aria-hidden': 'true' },
      el('span', { class: 'page-sheet one' }), el('span', { class: 'page-sheet two' }),
      el('span', { class: 'page-sheet three' }), el('span', { class: 'scan-line' }),
    ),
    el('h3', { text: '正在替你看网站' }),
    el('p', { text: '先别关掉窗口。左侧会一步一步告诉你，它找到了什么、正在验证什么。' }),
  );
}

async function startAnalysis(rawUrl) {
  if (state.busy) return;
  const url = String(rawUrl ?? '').trim();
  if (!url) {
    showFormError('请先输入网站首页网址，例如 https://www.example.com/');
    $('site-url').focus();
    return;
  }
  showFormError('');
  clearTimeout(state.timer);
  state.lastProgress = [];
  state.lastReport = null;
  setBusy(true);
  $('workspace').hidden = false;
  $('result-root').replaceChildren(awaitingCard());
  renderProgressSkeleton();
  updateProgress([], 'running');
  const target = $('workspace');
  if (target.getBoundingClientRect().top > window.innerHeight * 0.72) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  try {
    const response = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, keyword: $('keyword-override').value.trim() }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(data.error || '暂时无法启动分析，请稍后再试');
    state.currentJobId = data.jobId;
    schedulePoll(data.jobId, 160);
  } catch (error) {
    failUi(error);
  }
}

function schedulePoll(jobId, delay = 350) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => pollJob(jobId), delay);
}

async function pollJob(jobId) {
  if (state.currentJobId !== jobId) return;
  try {
    const response = await fetch('/api/jobs/' + encodeURIComponent(jobId), { cache: 'no-store' });
    const job = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(job.error || '无法读取分析进度，请重试');
    if (state.currentJobId !== jobId) return;
    state.lastProgress = job.progress || [];
    if (job.state === 'done') {
      state.currentJobId = null;
      state.lastReport = job.result?.report || null;
      updateProgress(state.lastProgress, 'done');
      setBusy(false);
      renderResult(job.result);
      return;
    }
    if (job.state === 'error' || job.state === 'cancelled') throw makeError(job.error || '分析任务未完成，请重试');
    updateProgress(state.lastProgress, job.state);
    schedulePoll(jobId);
  } catch (error) {
    failUi(error);
  }
}

function failUi(error) {
  state.currentJobId = null;
  clearTimeout(state.timer);
  setBusy(false);
  showFormError(error?.userMessage || error?.message || '出现未知错误，请稍后再试');
  if ($('workspace').hidden === false) {
    updateProgress(state.lastProgress, 'error');
    const root = $('result-root');
    if (root.querySelector('.awaiting-card')) {
      root.replaceChildren(el('div', { class: 'result-card failed' },
        el('div', { class: 'result-hero' },
          el('div', { class: 'result-seal', 'aria-hidden': 'true', text: '×' }),
          el('div', {},
            el('div', { class: 'result-kicker', text: 'SOMETHING WENT WRONG' }),
            el('h2', { class: 'result-title', text: '分析任务中断了' }),
            el('p', { class: 'result-summary', text: error?.userMessage || error?.message || '请稍后再试。' }),
          ),
        ),
      ));
    }
  }
}

function statusIcon(status) {
  return status === 'pass' ? '✓' : status === 'partial' ? '!' : '×';
}

function chainNode(label, status, text) {
  return el('div', { class: 'chain-node ' + (status === 'pass' ? 'ok' : status === 'fail' ? 'bad' : '') },
    el('b', {}, el('i', { 'aria-hidden': 'true', text: statusIcon(status) }), label),
    el('small', { text }),
  );
}

function renderBook(book, index) {
  const d = book.stages?.detail || { status: 'fail', message: '未验证' };
  const t = book.stages?.toc || { status: 'fail', message: '未验证' };
  const c = book.stages?.content || { status: 'fail', message: '未验证' };
  const okAll = d.status === 'pass' && t.status === 'pass' && c.status === 'pass';
  const passCount = [d, t, c].filter((x) => x.status === 'pass').length;
  const statusClass = okAll ? 'pass' : passCount > 0 ? 'partial' : 'fail';
  const statusText = okAll ? '链路全通' : passCount > 0 ? '部分通过' : '未通过';
  const chain = [
    chainNode('搜索', 'pass', book.searchName || '已命中'),
    chainNode('详情', d.status, d.status === 'pass' ? (book.author ? `书名匹配 · ${book.author}` : '书名匹配') : (d.message || '未通过')),
    chainNode('目录', t.status, t.status === 'pass' ? `${book.chapterCount} 个有效章节` : (t.message || '未通过')),
    chainNode('正文', c.status, c.status === 'pass' ? `${(book.verifiedChapters || []).filter((x) => x.status === 'pass').length} 章已抽检` : (c.message || '未通过')),
  ];
  const children = [
    el('div', { class: 'book-head' },
      el('span', { class: 'book-no', text: `抽检本 ${String(index + 1).padStart(2, '0')}` }),
      el('h4', { text: book.title || book.searchName || '未命名书籍' }),
      el('span', { class: 'book-status ' + statusClass, text: statusText }),
    ),
    el('p', { class: 'book-meta', text: `${book.author ? '作者：' + book.author : '作者未识别'} · 已解析 ${book.chapterCount || 0} 个章节 · 抽检 ${(book.verifiedChapters || []).filter((x) => x.status === 'pass').length} 个章节` }),
    el('div', { class: 'chain' }, chain),
  ];
  const sample = (book.verifiedChapters || []).find((x) => x.status === 'pass');
  if (sample) {
    children.push(el('div', { class: 'sample' },
      el('div', { class: 'sample-title' }, el('span', { text: `正文抽样 ·「${sample.title}」` }), el('small', { text: `${formatNumber(sample.chars)} 字符` })),
      el('p', { text: sample.preview || '' }),
    ));
  }
  const firstFailure = [d, t, c].find((x) => x.status !== 'pass');
  if (firstFailure?.message && okAll === false && !sample) children.push(el('p', { class: 'book-note', text: firstFailure.message }));
  return el('div', { class: 'book-card' }, children);
}

function failureHint(code, status) {
  if (code === 'NO_SEARCH_FORM') {
    return {
      title: '没找到能自动填写的搜索框',
      text: '当前版本只识别公开 HTML 的 GET/POST 搜索表单。纯脚本搜索、外部搜索、登录后搜索暂不支持。',
    };
  }
  if (code === 'SEARCH_RULE_NOT_FOUND') {
    return {
      title: '搜索入口找到了，但结果页无法验证',
      text: '可能是结果由脚本加载、页面要求验证码或登录，或者结果列表结构超出当前版本识别范围。工具不会绕过这些限制。',
    };
  }
  if (code === 'DETAIL_RULE_NOT_FOUND') {
    return { title: '详情页没有通过核对', text: '可能打不开详情页，或详情书名与搜索结果对不上。请先确认在普通浏览器中能公开访问这本书。' };
  }
  if (code === 'TOC_RULE_NOT_FOUND') {
    return { title: '目录没有通过识别', text: '目录入口、章节列表或目录分页未能通过检查。若目录由脚本加载，当前版本不支持；若上方给出了“目录第 N 页……”或“倒序目录同时带分页”等原因，请把该原因发我继续判断。这不是账号登录问题。' };
  }
  if (code === 'CONTENT_RULE_NOT_FOUND' || status === 'failed' && /正文/.test(code || '')) {
    return { title: '正文规则没有通过两章交叉验证', text: '可能是正文由脚本加载、需要登录/付费、位于 iframe 或图片中，或同一规则在不同章节失效。' };
  }
  if (code === 'ROBOTS_DISALLOWED' || code === 'ROBOTS_UNAVAILABLE') {
    return { title: '站点规则不允许或无法确认自动访问', text: '工具读取了 robots.txt，并在不能确认许可时主动停止。这是合规限制，不会尝试绕过。' };
  }
  if (code === 'INVALID_INPUT' || code === 'INVALID_URL') {
    return { title: '网址看起来不完整', text: '请填写以 http:// 或 https:// 开头的完整首页地址；只支持公网网站。' };
  }
  if (code === 'PRIVATE_ADDRESS') {
    return { title: '这个地址不像公开网站', text: '为避免访问本机或内网资源，正式模式只分析公网网址。' };
  }
  if (['NETWORK', 'DNS_FAILED', 'HTTP_ERROR', 'READ_ERROR', 'REDIRECT_LOOP', 'REDIRECT', 'NOT_HTML', 'RESPONSE_TOO_LARGE'].includes(code)) {
    return { title: '网站没有正常返回可读的 HTML', text: '可能是地址打不开、网站临时故障、返回了非网页内容，或不支持当前网络环境。请换一个公开页面后再试。' };
  }
  if (code === 'REQUEST_BUDGET') {
    return { title: '为了不给站点添麻烦，本次分析已主动停止', text: '本工具设有请求次数上限。请检查网址是否是站点首页，而不是需要翻很多页的页面。' };
  }
  return {
    title: '这次没有达到本地全链路通过的标准',
    text: '可以先查看左侧失败阶段和下方诊断信息。本工具宁可明确失败，也不会把没有验证好的规则标成可用。',
  };
}

function analysisDiagnostic(report) {
  return {
    error: report.error || null,
    keyword: report.keyword || '',
    triedKeywords: report.analysis?.triedKeywords || [],
    searchAttempts: report.analysis?.searchAttempts || [],
    contentDiagnostics: report.analysis?.contentDiagnostics || [],
    toc: report.analysis?.toc || null,
    tocUrl: report.analysis?.tocUrl || '',
    tocPaginationProbe: report.analysis?.tocPaginationProbe || null,
    tocPaginationTraces: report.analysis?.tocPaginationTraces || [],
    elapsedMs: report.elapsedMs,
    requestsByPhase: report.requestsByPhase,
  };
}

async function copySource(source, button, wasLabel) {
  const text = toLegadoImportText(source);
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch { /* fallback below */ }
  if (!ok) {
    try {
      const area = el('textarea', { style: 'position:fixed;left:-9999px;top:0', readonly: 'readonly' });
      area.value = text;
      document.body.append(area);
      area.select();
      ok = document.execCommand('copy');
      area.remove();
    } catch { ok = false; }
  }
  if (ok) {
    button.textContent = '已复制 ✓';
    toast('书源 JSON 已复制到剪贴板');
    setTimeout(() => { button.textContent = wasLabel; }, 2100);
  } else {
    toast('浏览器不允许自动复制，请展开下方 JSON 手动复制');
  }
}

function downloadSource(source, report) {
  const draft = report.status !== 'passed';
  const filename = `${safeFileName(report.siteName || '书源')}${draft ? '-草稿' : ''}.json`;
  const blob = new Blob([toLegadoImportText(source)], { type: 'application/json;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
  toast(`已开始下载 ${filename}`);
}

function renderResult(result) {
  const report = result?.report;
  const source = result?.source;
  const root = $('result-root');
  if (!report) {
    root.replaceChildren(el('div', { class: 'result-card failed' }, el('div', { class: 'result-body' }, el('p', { text: '没有收到分析报告，请重试。' }))));
    return;
  }
  const status = ['passed', 'partial', 'failed'].includes(report.status) ? report.status : 'failed';
  const visual = {
    passed: { seal: '✓', kicker: 'LOCAL VALIDATION · PASSED', title: '本地全链路通过' },
    partial: { seal: '!', kicker: 'LOCAL VALIDATION · PARTIAL', title: '仅部分通过，先别急着导入' },
    failed: { seal: '×', kicker: 'LOCAL VALIDATION · NOT PASSED', title: '这次没有通过' },
  }[status];
  const validation = report.localValidation;
  const meta = [
    el('span', { class: 'meta-chip' }, '站点 ', el('b', { text: report.siteName || '未命名' })),
    el('span', { class: 'meta-chip' }, '测试关键词 ', el('b', { text: report.keyword || '—' })),
    el('span', { class: 'meta-chip' }, '耗时 ', el('b', { text: `${((report.elapsedMs || 0) / 1000).toFixed(1)} 秒` })),
    el('span', { class: 'meta-chip' }, '本地请求 ', el('b', { text: `${formatNumber((report.requestsByPhase?.analysis || 0) + (report.requestsByPhase?.validation || 0))} 次` })),
  ];
  const body = [];
  const books = validation?.books || [];
  if (books.length) {
    body.push(el('div', { class: 'block-title' }, '抽检证据', el('span', { text: `${books.length} 本候选书 · 重新联网独立执行` })));
    body.push(el('div', { class: 'books' }, books.map((book, i) => renderBook(book, i))));
  }
  if (status === 'failed') {
    const hint = failureHint(report.error?.code, report.localValidation?.status === 'failed' ? 'failed' : '');
    const extras = [hint];
    if (validation && validation.status !== 'passed') {
      const msgs = Object.entries(validation.stages || {}).filter(([, value]) => value.status === 'fail').map(([, value]) => value.message).filter(Boolean);
      if (msgs.length) extras.push({ title: '本地验收给出的具体原因', text: msgs.join('；') });
    }
    body.push(el('div', { class: 'failure-extra' }, extras.map((hintItem, i) => el('div', { class: 'failure-row' },
      el('span', { class: 'num', text: String(i + 1) }),
      el('div', {}, el('h4', { text: hintItem.title }), el('p', { text: hintItem.text })),
    ))));
  }
  if (source && status !== 'failed') {
    const draft = status !== 'passed';
    const copyLabel = draft ? '复制草稿' : '复制书源';
    const downloadLabel = draft ? '下载草稿 JSON' : '下载 JSON';
    const copyBtn = el('button', { class: 'btn btn-primary', type: 'button', onclick: () => copySource(source, copyBtn, copyLabel) }, copyLabel);
    const downloadBtn = el('button', { class: 'btn btn-secondary', type: 'button', onclick: () => downloadSource(source, report) }, downloadLabel);
    body.push(el('div', { class: 'export-box' + (draft ? ' draft' : '') },
      el('div', { class: 'export-head' },
        el('h3', { text: draft ? '规则草稿已生成，但请先处理失败项' : '书源已经准备好了' }),
        el('p', { text: draft ? '这份草稿没有通过完整的本地验收，只适合用来排查问题，不建议作为正式书源使用。' : '复制或下载后，在阅读 3.25 中导入。这份书源只做了本地兼容验证，真机导入仍需你亲手复核。' }),
      ),
      el('div', { class: 'export-actions' }, copyBtn, downloadBtn),
      el('ol', { class: 'import-steps' },
        el('li', {}, el('b', { text: '1 · 打开阅读 3.25' }), '进入「我的 → 书源管理」'),
        el('li', {}, el('b', { text: '2 · 用右上角菜单导入' }), '「从剪贴板导入」或本地选择 JSON'),
        el('li', {}, el('b', { text: '3 · 亲手试一次' }), '开启书源，搜一本书，翻两章看看'),
      ),
      el('p', { class: 'import-foot', text: '导入菜单名称以你手机上的 3.25 版本为准。若导入后搜不到或正文异常，这份书源的本地验证结果不能替代你的真机确认。' }),
    ));
  }
  if (source) {
    body.push(el('details', { class: 'fold' },
      el('summary', {}, '查看可导入的规则 JSON', el('span', { text: '纯 @css · 单元素数组' })),
      el('div', { class: 'fold-inner' }, el('pre', { class: 'json-pre', text: toLegadoImportText(source) })),
    ));
  }
  const limitations = report.limitations || [];
  const boundaryChildren = [];
  if (limitations.length) boundaryChildren.push(el('ul', {}, limitations.map((x) => el('li', { text: x }))));
  boundaryChildren.push(el('p', { text: '真机导入测试：未执行。本地验证器只覆盖本次生成的纯 @css 规则子集；未验证内容合法性或站点长期可用性。' }));
  body.push(el('details', { class: 'fold' },
    el('summary', {}, '验证说明与使用边界'),
    el('div', { class: 'fold-inner' }, boundaryChildren),
  ));
  // 成功时也保留技术诊断：tocPaginationTraces / tocUrl 等字段对定位真机与本地差异很关键。
  body.push(el('details', { class: 'fold' },
    el('summary', {}, '查看分析诊断（技术）'),
    el('div', { class: 'fold-inner' }, el('pre', { class: 'json-pre', text: JSON.stringify(analysisDiagnostic(report), null, 2) })),
  ));
  body.push(el('p', { class: 'tiny-meta', text: `生成时间 ${new Date(report.generatedAt).toLocaleString('zh-CN', { hour12: false })} · 正式版 ${report.version} · 验证器 ${report.validatorVersion || '1.0.2'}。这是一份本地检查结果，不是 Android 真机实测。` }));
  const card = el('div', { class: 'result-card ' + status },
    el('div', { class: 'result-hero' },
      el('div', { class: 'result-seal', 'aria-hidden': 'true', text: visual.seal }),
      el('div', {},
        el('div', { class: 'result-kicker', text: visual.kicker }),
        el('h2', { class: 'result-title', text: visual.title }),
        el('p', { class: 'result-summary', text: report.summary || '' }),
        el('div', { class: 'result-meta' }, meta),
      ),
    ),
    el('div', { class: 'result-body' }, body),
  );
  root.replaceChildren(card);
}

async function init() {
  const form = $('analyze-form');
  const input = $('site-url');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    startAnalysis(input.value);
  });
  input.addEventListener('input', () => { if (!$('form-error').hidden) showFormError(''); });
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) throw new Error('health check failed');
    const health = await response.json();
    state.health = health;
    if (health.version) $('version-foot').textContent = health.version;
    const demos = health.demoSites || [];
    if (health.allowPrivate && demos.length) {
      const box = $('demo-buttons');
      for (const demo of demos) {
        box.append(el('button', {
          type: 'button', class: 'demo-btn', title: demo.description || '', onclick: () => { input.value = demo.url; $('keyword-override').value = ''; startAnalysis(demo.url); },
        }, demo.label));
      }
      $('demo-strip').hidden = false;
    }
  } catch {
    // 本机服务可能刚启动；不阻塞页面使用，提交时会给出错误提示。
  }
}

init();
