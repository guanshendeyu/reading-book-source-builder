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

const VIEWS = {
  make: { title: '制作', heading: '制作书源' },
  history: { title: '历史', heading: '历史' },
  settings: { title: '设置', heading: '设置' },
};

const ICONS = {
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.5 12h17M12 3c3.2 2.5 4.8 5.5 4.8 9s-1.6 6.5-4.8 9c-3.2-2.5-4.8-5.5-4.8-9S8.8 5.5 12 3Z"/>',
  book: '<path d="M12 7v14M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  x: '<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6M15 9l-6 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
};

const state = {
  busy: false,
  health: null,
  timer: null,
  currentJobId: null,
  lastProgress: [],
  lastReport: null,
  lastResult: null,
  lastFinishedJobId: null,
  view: 'make',
  history: null,
  pendingClearScope: 'all',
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

function svgIcon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

let toastTimer = null;
function toast(message, duration = 2300) {
  let box = document.getElementById('toast');
  if (!box) {
    box = el('div', { id: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(box);
  }
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), duration);
}

function formatNumber(n) {
  return new Intl.NumberFormat('zh-CN').format(Number(n) || 0);
}

function friendlyTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString('zh-CN', { hour12: false });
  }
}

function sanitizeFileName(name) {
  return String(name || '书源').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || '书源';
}

function makeError(message) {
  const error = new Error(message);
  error.userMessage = message;
  return error;
}

function historyData() {
  return state.history || { websites: [], sources: [], settings: { sourceDir: '', defaultSourceDir: '' }, restrictedStorage: false };
}

function statusMeta(status) {
  return {
    passed: { label: '已通过', cls: 'passed' },
    partial: { label: '部分通过', cls: 'partial' },
    failed: { label: '未通过', cls: 'failed' },
    running: { label: '制作中', cls: 'running' },
  }[status] || { label: '等待验证', cls: 'pending' };
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./i, ''); } catch { return String(url || ''); }
}

function isView(view) {
  return Object.prototype.hasOwnProperty.call(VIEWS, view);
}

/* ---------- Navigation ---------- */

function setView(view, { updateHash = true, refresh = true } = {}) {
  if (!isView(view)) view = 'make';
  state.view = view;
  for (const panel of document.querySelectorAll('[data-view-panel]')) {
    panel.hidden = panel.dataset.viewPanel !== view;
  }
  for (const button of document.querySelectorAll('[data-nav-view]')) {
    if (button.dataset.navView === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('toolbar-title').textContent = VIEWS[view].title;
  document.title = `${VIEWS[view].heading} · 书源小助手`;
  if (updateHash && location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
  window.scrollTo(0, 0);
  if (refresh && (view === 'history' || view === 'settings')) loadHistory();
}

/* ---------- Busy & errors ---------- */

function updateClearUrlState() {
  const input = $('site-url');
  const button = $('clear-url-btn');
  if (input && button) button.disabled = state.busy || !input.value.trim();
}

function showFormError(message) {
  const box = $('form-error');
  if (!box) return;
  const field = $('url-field');
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    field?.classList.remove('has-error');
    return;
  }
  box.textContent = message;
  box.hidden = false;
  field?.classList.add('has-error');
}

function showSettingsError(message) {
  const box = $('settings-error');
  if (!box) return;
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.textContent = message;
  box.hidden = false;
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
  updateClearUrlState();
  updateHistoryUi();
}

function setJobBadge(stateName, text) {
  const badge = $('job-badge');
  badge.className = 'job-badge ' + stateName;
  const dot = el('i', { 'aria-hidden': 'true' });
  badge.replaceChildren(dot, document.createTextNode(text));
}

/* ---------- Progress ---------- */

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
    el('div', { class: 'awaiting-icon', 'aria-hidden': 'true' }, svgIcon('book')),
    el('h3', { text: '正在替你看网站' }),
    el('p', { text: '先别关掉窗口。上面会一步一步告诉你，它找到了什么、正在验证什么。' }),
  );
}

/* ---------- Analysis ---------- */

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
  state.lastResult = null;
  state.lastFinishedJobId = null;
  setBusy(true);
  $('workspace').hidden = false;
  $('result-root').replaceChildren(awaitingCard());
  renderProgressSkeleton();
  updateProgress([], 'running');
  const target = $('workspace');
  if (target.getBoundingClientRect().top > window.innerHeight * 0.8) {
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
    loadHistory();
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
      state.lastResult = job.result || null;
      state.lastFinishedJobId = jobId;
      updateProgress(state.lastProgress, 'done');
      setBusy(false);
      renderResult(job.result);
      loadHistory().then(() => updateSaveStatus());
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
            el('div', { class: 'result-kicker', text: '分析中断' }),
            el('h2', { class: 'result-title', text: '这次没有完成分析' }),
            el('p', { class: 'result-summary', text: error?.userMessage || error?.message || '请稍后再试。' }),
          ),
        ),
      ));
    }
  }
}

/* ---------- Result rendering ---------- */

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
    return { title: '网站没有正常返回可读的 HTML', text: '可能是地址打不开、网站临时故障、返回的不是网页内容，或不支持当前网络环境。请换一个公开页面后再试。' };
  }
  if (code === 'REQUEST_BUDGET') {
    return { title: '为了不给站点添麻烦，本次分析已主动停止', text: '本工具设有请求次数上限。请检查网址是否是站点首页，而不是需要翻很多页的页面。' };
  }
  return {
    title: '这次没有达到本地全链路通过的标准',
    text: '可以先看下面的失败阶段和诊断信息。本工具宁可明确失败，也不会把没有验证好的规则标成可用。',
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
  const restoreLabel = wasLabel || button.textContent;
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
    setTimeout(() => { button.textContent = restoreLabel; }, 2100);
  } else {
    toast('浏览器不允许自动复制，请展开 JSON 手动复制');
  }
}

function downloadSource(source, report) {
  const draft = report.status !== 'passed';
  const filename = `${sanitizeFileName(report.siteName || '书源')}${draft ? '-草稿' : ''}.json`;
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
    passed: { mark: '✓', kicker: '验证通过', title: '本地全链路通过' },
    partial: { mark: '!', kicker: '部分通过', title: '仅部分通过，先别急着导入' },
    failed: { mark: '×', kicker: '未通过', title: '这次没有通过' },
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
      el('p', { id: 'result-save-status', class: 'save-status', hidden: true }),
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
  body.push(el('details', { class: 'fold' },
    el('summary', {}, '查看分析诊断（技术）'),
    el('div', { class: 'fold-inner' }, el('pre', { class: 'json-pre', text: JSON.stringify(analysisDiagnostic(report), null, 2) })),
  ));
  body.push(el('p', { class: 'tiny-meta', text: `生成时间 ${new Date(report.generatedAt).toLocaleString('zh-CN', { hour12: false })} · 版本 ${report.version} · 验证器 ${report.validatorVersion || '1.0.6'}。这是一份本地检查结果，不是 Android 真机实测。` }));
  const card = el('div', { class: 'result-card ' + status },
    el('div', { class: 'result-hero' },
      el('div', { class: 'result-seal', 'aria-hidden': 'true', text: visual.mark }),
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
  updateSaveStatus();
}

function updateSaveStatus() {
  const node = $('result-save-status');
  if (!node) return;
  const source = (historyData().sources || []).find((x) => x.jobId === state.lastFinishedJobId);
  if (!source) { node.hidden = true; return; }
  node.hidden = false;
  node.classList.toggle('is-error', !source.savedPath);
  node.textContent = source.savedPath
    ? `已保存到书源文件夹：${source.savedPath}`
    : `未能保存到书源文件夹：${source.saveError || '未知原因'}。仍可复制或下载。`;
}

/* ---------- History ---------- */

function updateHistoryUi() {
  const h = historyData();
  const wc = (h.websites || []).length;
  const sc = (h.sources || []).length;
  const total = wc + sc;
  for (const node of document.querySelectorAll('[data-history-count]')) {
    node.textContent = String(total);
    node.hidden = total === 0;
  }
  const setDisabled = (id, value) => { const b = $(id); if (b) b.disabled = value; };
  setDisabled('clear-websites-btn', wc === 0);
  setDisabled('clear-sources-btn', sc === 0);
  setDisabled('history-clear-all', total === 0);
  const settings = h.settings || {};
  setDisabled('source-dir-reset-btn', !settings.sourceDir || settings.sourceDir === settings.defaultSourceDir);
}

function renderRecentSites() {
  const wrap = $('recent-sites-wrap');
  const list = $('recent-sites');
  if (!wrap || !list) return;
  const websites = (historyData().websites || []).slice(0, 3);
  if (!websites.length) { wrap.hidden = true; list.replaceChildren(); return; }
  list.replaceChildren(...websites.map((site) => {
    const label = site.siteName || hostOf(site.url) || site.url;
    return el('button', {
      class: 'recent-chip', type: 'button', title: site.url, 'aria-label': `填入网址：${site.url}`,
      onclick: () => useSite(site.url),
    }, svgIcon('globe'), el('span', { text: label }));
  }));
  wrap.hidden = false;
}

function emptyState(icon, title, text) {
  return el('div', { class: 'empty-state' },
    el('span', { class: 'empty-icon', 'aria-hidden': 'true' }, svgIcon(icon)),
    el('h3', { text: title }),
    el('p', { text }),
  );
}

function useSite(url) {
  if (state.busy) { toast('当前正在制作，请等待完成后再填入网址'); return; }
  setView('make');
  $('site-url').value = url;
  showFormError('');
  updateClearUrlState();
  $('site-url').focus();
}

function renderHistory() {
  const h = historyData();
  const webList = $('website-history-list');
  const sourceList = $('sources-history-list');
  $('history-websites-count').textContent = `${h.websites.length} 条`;
  $('history-sources-count').textContent = `${h.sources.length} 条`;

  if (!h.websites.length) {
    webList.replaceChildren(emptyState('globe', '还没有网站历史', '在「制作」提交一个网站后，它会出现在这里，方便再次使用。'));
  } else {
    webList.replaceChildren(...h.websites.map((site) => {
      const meta = statusMeta(site.status);
      return el('article', { class: 'history-row' },
        el('span', { class: 'row-icon', 'aria-hidden': 'true' }, svgIcon('globe')),
        el('div', { class: 'row-main' },
          el('h3', { class: 'row-title', text: site.siteName || hostOf(site.url) || site.url }),
          el('p', { class: 'row-url', text: site.url }),
          el('div', { class: 'row-meta' },
            el('span', { class: 'status-pill ' + meta.cls, title: site.errorMessage || meta.label }, el('i', { class: 'status-dot', 'aria-hidden': 'true' }), meta.label),
            site.keyword ? el('span', { text: `关键词：${site.keyword}` }) : null,
            site.updatedAt ? el('span', { text: friendlyTime(site.updatedAt) }) : null,
          ),
        ),
        el('div', { class: 'row-actions' },
          el('button', { class: 'btn btn-plain btn-small', type: 'button', onclick: () => useSite(site.url) }, '填入网址'),
        ),
      );
    }));
  }

  if (!h.sources.length) {
    sourceList.replaceChildren(emptyState('book', '还没有书源历史', '生成通过或仅部分通过的书源会自动保存在设置的书源文件夹里，并在这里留下记录。'));
  } else {
    sourceList.replaceChildren(...h.sources.map((record) => {
      const meta = statusMeta(record.status);
      const savedOk = Boolean(record.savedPath);
      const copyBtn = el('button', { class: 'btn btn-plain btn-small', type: 'button' }, '复制');
      copyBtn.addEventListener('click', () => copySource(record.source, copyBtn, '复制'));
      return el('article', { class: 'history-row' },
        el('span', { class: 'row-icon', 'aria-hidden': 'true' }, svgIcon('book')),
        el('div', { class: 'row-main' },
          el('h3', { class: 'row-title', text: record.siteName || '未命名书源' }),
          el('div', { class: 'row-meta' },
            el('span', { class: 'status-pill ' + meta.cls }, el('i', { class: 'status-dot', 'aria-hidden': 'true' }), meta.label),
            record.keyword ? el('span', { text: `关键词：${record.keyword}` }) : null,
            record.savedAt ? el('span', { text: friendlyTime(record.savedAt) }) : null,
          ),
          el('p', { class: 'row-saved' + (savedOk ? '' : ' is-error'), text: savedOk ? `已保存：${record.savedPath}` : `未写入文件夹：${record.saveError || '未知原因'}` }),
        ),
        el('div', { class: 'row-actions' },
          copyBtn,
          el('button', { class: 'btn btn-plain btn-small', type: 'button', onclick: () => useSite(record.url) }, '填入网址'),
        ),
      );
    }));
  }
  updateHistoryUi();
}

function renderSettings() {
  const h = historyData();
  const settings = h.settings || {};
  const restricted = Boolean(h.restrictedStorage);
  const restrictedNote = $('settings-restricted-note');
  if (restrictedNote) restrictedNote.hidden = !restricted;
  for (const id of ['source-dir-pick-btn', 'source-dir-reset-btn', 'source-dir-manual']) {
    const node = $(id);
    if (node) node.hidden = restricted;
  }
  const pathNode = $('source-dir-path');
  if (pathNode) pathNode.textContent = settings.sourceDir || '尚未设置';
  const input = $('source-dir-input');
  if (input && document.activeElement !== input) input.value = settings.sourceDir || '';
  const defaultNode = $('source-dir-default');
  if (defaultNode) defaultNode.textContent = settings.defaultSourceDir ? `默认文件夹：${settings.defaultSourceDir}` : '';
  updateHistoryUi();
}

async function loadHistory() {
  try {
    const response = await fetch('/api/history', { cache: 'no-store' });
    if (!response.ok) throw new Error('无法读取本机历史');
    state.history = await response.json();
    renderHistory();
    renderRecentSites();
    renderSettings();
    updateSaveStatus();
    return true;
  } catch {
    // 保留上一次成功读取的数据；页面其它功能不受影响。
    return false;
  }
}

/* ---------- Clear history dialog ---------- */

function closeClearDialog() {
  const dialog = $('clear-dialog');
  if (dialog?.open) dialog.close();
}

function openClearDialog(scope) {
  if (!state.history) return;
  const h = historyData();
  const wc = h.websites.length;
  const sc = h.sources.length;
  const total = wc + sc;
  if (total === 0) { toast('当前没有历史记录'); return; }
  if (scope === 'websites' && wc === 0) { toast('还没有网站历史'); return; }
  if (scope === 'sources' && sc === 0) { toast('还没有书源历史'); return; }
  state.pendingClearScope = scope;
  const all = scope === 'all';
  const includeWebsites = all || scope === 'websites';
  const includeSources = all || scope === 'sources';
  $('clear-title').textContent = all ? '清空全部记录？' : scope === 'websites' ? '清空网站历史？' : '清空书源历史？';
  $('clear-desc').textContent = '这些记录只保存在本机，清空后无法恢复。';
  const summary = [];
  if (includeWebsites) summary.push(['网站历史', `${wc} 条`]);
  if (includeSources) summary.push(['书源历史', `${sc} 条`]);
  $('clear-summary').replaceChildren(...summary.map(([label, value]) => el('li', {}, el('span', { text: label }), el('b', { text: value }))));
  const savedCount = h.sources.filter((x) => x.savedPath).length;
  const canDeleteFiles = includeSources && savedCount > 0;
  $('clear-files-row').hidden = !canDeleteFiles;
  $('clear-files-label').textContent = `同时删除本工具保存的书源文件（${savedCount} 个）`;
  $('clear-delete-files').checked = false;
  $('clear-note').textContent = canDeleteFiles
    ? '只会删除记录中由本工具保存的 JSON 文件；书源文件夹中的其它文件不受影响。'
    : '清空后，书源文件夹中原有的文件不会被删除。';
  $('clear-error').hidden = true;
  $('clear-error').textContent = '';
  const confirm = $('clear-confirm-btn');
  confirm.disabled = false;
  confirm.textContent = all ? '清空全部记录' : scope === 'websites' ? '清空网站历史' : '清空书源历史';
  const dialog = $('clear-dialog');
  dialog.showModal();
  $('clear-cancel-btn').focus();
}

async function confirmClear() {
  const button = $('clear-confirm-btn');
  const errorBox = $('clear-error');
  const scope = state.pendingClearScope;
  const deleteFiles = !$('clear-files-row').hidden && $('clear-delete-files').checked;
  button.disabled = true;
  errorBox.hidden = true;
  try {
    const response = await fetch('/api/history', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, deleteFiles }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(data.error || '清空失败，请稍后再试');
    closeClearDialog();
    await loadHistory();
    const what = scope === 'all' ? '所有记录' : scope === 'websites' ? '网站历史' : '书源历史';
    if (data.fileErrors?.length) {
      toast(`已清空${what}，但有 ${data.fileErrors.length} 个文件未能删除：${data.fileErrors[0]}`, 4800);
    } else if (deleteFiles && data.deletedFiles) {
      toast(`已清空${what}，并删除 ${data.deletedFiles} 个书源文件`);
    } else {
      toast(`已清空${what}`);
    }
  } catch (error) {
    errorBox.textContent = error?.userMessage || error?.message || '清空失败，请稍后再试';
    errorBox.hidden = false;
    button.disabled = false;
  }
}

/* ---------- Settings actions ---------- */

async function saveSourceDir(dir, { picker = false } = {}) {
  const value = String(dir || '').trim();
  if (!picker && !value) { showSettingsError('请先填写一个本机文件夹的绝对路径'); return; }
  showSettingsError('');
  const button = picker ? $('source-dir-pick-btn') : $('source-dir-save-btn');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = picker ? '选择中…' : '正在设置…';
  if (picker) toast('已打开文件夹选择窗口，请在弹出的窗口中选择', 4200);
  try {
    let data;
    if (picker) {
      const response = await fetch('/api/settings/source-dir/pick', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      data = await response.json().catch(() => ({}));
      if (!response.ok) throw makeError(data.error || '无法打开文件夹选择窗口');
      if (data.canceled) return;
    } else {
      const response = await fetch('/api/settings/source-dir', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: value }),
      });
      data = await response.json().catch(() => ({}));
      if (!response.ok) throw makeError(data.error || '无法使用这个文件夹');
    }
    await loadHistory();
    toast('书源保存文件夹已更新');
  } catch (error) {
    showSettingsError(error?.userMessage || error?.message || '无法使用这个文件夹');
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function resetSourceDir() {
  showSettingsError('');
  const button = $('source-dir-reset-btn');
  button.disabled = true;
  try {
    const response = await fetch('/api/settings/source-dir/reset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(data.error || '无法恢复默认文件夹');
    await loadHistory();
    toast('已恢复默认书源文件夹');
  } catch (error) {
    showSettingsError(error?.userMessage || error?.message || '无法恢复默认文件夹');
  } finally {
    updateHistoryUi();
  }
}

function closeFolderDialog() {
  const dialog = $('folder-dialog');
  if (dialog?.open) dialog.close();
}

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function showFolderDialog() {
  const dialog = $('folder-dialog');
  const list = $('folder-files');
  const errorBox = $('folder-dialog-error');
  const restricted = Boolean(historyData().restrictedStorage);
  $('explorer-open-btn').hidden = restricted;
  $('folder-dialog-desc').textContent = restricted
    ? '当前环境不允许从应用内调起资源管理器，书源文件列表显示在下方；可复制路径后在资源管理器中手动打开。'
    : '这里显示本工具自动保存的书源 JSON 副本。';
  errorBox.hidden = true;
  errorBox.textContent = '';
  $('folder-dialog-path').textContent = historyData().settings.sourceDir || '读取中…';
  list.replaceChildren(el('div', { class: 'folder-empty', text: '正在读取文件夹…' }));
  if (!dialog.open) dialog.showModal();
  try {
    const response = await fetch('/api/settings/source-dir/files', { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(data.error || '无法读取书源文件夹');
    $('folder-dialog-path').textContent = data.sourceDir || '';
    if (!data.files?.length) {
      list.replaceChildren(el('div', { class: 'folder-empty', text: '文件夹里还没有由本工具保存的书源 JSON。生成一次书源后会自动出现在这里。' }));
      return;
    }
    list.replaceChildren(...data.files.map((file) => el('div', { class: 'folder-file' },
      el('span', { class: 'folder-file-name', text: file.name }),
      el('span', { class: 'folder-file-meta', text: `${formatFileSize(file.size)} · ${friendlyTime(file.modifiedAt)}` }),
    )));
  } catch (error) {
    list.replaceChildren();
    errorBox.textContent = error?.userMessage || error?.message || '无法读取书源文件夹';
    errorBox.hidden = false;
  }
}

async function copyFolderPath() {
  const text = $('folder-dialog-path').textContent.trim();
  if (!text || text === '读取中…') return;
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); ok = true; }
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
  toast(ok ? '已复制文件夹路径' : '浏览器不允许自动复制，请手动选择路径');
}

async function openExplorerFolder() {
  const button = $('explorer-open-btn');
  const errorBox = $('folder-dialog-error');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '正在打开…';
  errorBox.hidden = true;
  try {
    const response = await fetch('/api/settings/source-dir/open', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(data.error || '无法打开文件夹');
    toast('已请求在资源管理器中打开；若没有弹出，请使用“复制路径”');
  } catch (error) {
    errorBox.textContent = error?.userMessage || error?.message || '无法打开文件夹，请使用“复制路径”';
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

/* ---------- Init ---------- */

async function init() {
  const form = $('analyze-form');
  const input = $('site-url');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    startAnalysis(input.value);
  });
  input.addEventListener('input', () => {
    updateClearUrlState();
    if (!$('form-error').hidden) showFormError('');
  });
  $('clear-url-btn').addEventListener('click', () => {
    if (state.busy) return;
    input.value = '';
    updateClearUrlState();
    showFormError('');
    input.focus();
    toast('已清空网站链接');
  });
  for (const button of document.querySelectorAll('[data-nav-view]')) {
    button.addEventListener('click', () => setView(button.dataset.navView));
  }
  document.querySelector('.brand')?.addEventListener('click', (event) => {
    event.preventDefault();
    setView('make');
  });
  window.addEventListener('hashchange', () => {
    const view = location.hash.replace(/^#/, '');
    if (isView(view)) setView(view, { updateHash: false });
  });

  $('history-clear-all').addEventListener('click', () => openClearDialog('all'));
  $('clear-websites-btn').addEventListener('click', () => openClearDialog('websites'));
  $('clear-sources-btn').addEventListener('click', () => openClearDialog('sources'));

  const dialog = $('clear-dialog');
  $('clear-cancel-btn').addEventListener('click', closeClearDialog);
  $('clear-confirm-btn').addEventListener('click', confirmClear);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closeClearDialog(); });
  dialog.addEventListener('close', () => { $('clear-confirm-btn').disabled = false; });

  $('source-dir-pick-btn').addEventListener('click', () => saveSourceDir('', { picker: true }));
  $('source-dir-save-btn').addEventListener('click', () => saveSourceDir($('source-dir-input').value));
  $('source-dir-reset-btn').addEventListener('click', resetSourceDir);
  $('source-dir-open-btn').addEventListener('click', showFolderDialog);
  $('source-dir-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); saveSourceDir($('source-dir-input').value); }
  });
  $('folder-close-btn').addEventListener('click', closeFolderDialog);
  $('folder-copy-path-btn').addEventListener('click', copyFolderPath);
  $('explorer-open-btn').addEventListener('click', openExplorerFolder);
  $('folder-dialog').addEventListener('click', (event) => { if (event.target === $('folder-dialog')) closeFolderDialog(); });

  const initialView = location.hash.replace(/^#/, '');
  setView(isView(initialView) ? initialView : 'make', { updateHash: false, refresh: false });
  updateClearUrlState();

  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) throw new Error('health check failed');
    const health = await response.json();
    state.health = health;
    if (health.version) {
      for (const id of ['version-foot', 'version-foot-settings', 'about-version']) {
        const node = $(id);
        if (node) node.textContent = health.version;
      }
    }
    const demos = health.demoSites || [];
    if (health.allowPrivate && demos.length) {
      const box = $('demo-buttons');
      for (const demo of demos) {
        box.append(el('button', {
          type: 'button', class: 'demo-btn', title: demo.description || '',
          onclick: () => {
            input.value = demo.url;
            $('keyword-override').value = '';
            updateClearUrlState();
            startAnalysis(demo.url);
          },
        }, demo.label));
      }
      $('demo-strip').hidden = false;
    }
  } catch {
    // 本机服务可能刚启动；不阻塞页面使用，提交时会给出错误提示。
  }
  await loadHistory();
}

init();
