/* ============================================================
   行业罗盘 · 前端交互
   ------------------------------------------------------------
   这一层只做四件事：
     1. 把「行业 + 我的情况」发给后端，读取 SSE 进度；
     2. 把检索到的来源、写好的章节实时显示出来；
     3. 把报告渲染成可读的页面（Markdown + Mermaid 图）；
     4. 基于这份报告继续追问。
   它不知道 .env 里有什么，也拿不到 API key。
   ============================================================ */

(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const API_HEALTH = '/api/health';
  const API_RUN = '/api/run';
  const API_CHAT = '/api/chat';
  const API_GENERAL_CHAT = '/api/general/chat';
  const API_REPORTS = '/api/reports';
  const API_UPLOAD = '/api/upload';
  const API_BILI = '/api/open-bilibili';
  const UPLOAD_MAX_FILES = 6;
  const UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
  const PROFILE_KEY = 'luopan_profile';
  const HISTORY_KEY = 'luopan_history';
  const STARS_KEY = 'luopan_stars';
  const ACTIONS_KEY = 'luopan_actions';   // { run_id: { 行号: true } }
  const MODE_KEY = 'luopan_mode';         // precise | broad
  const DEMO = document.body.dataset.demo || '';

  const ICON_STAR = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.8l2.2 4.5 5 .7-3.6 3.5.9 4.9L10 14.1l-4.5 2.3.9-4.9L2.8 8l5-.7z" fill="currentColor"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 6h11M8 6V4.6h4V6M6.2 6l.6 9.2h6.4L13.8 6M8.6 8.6v4.2M11.4 8.6v4.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_LOCATE = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17.2s5-4.7 5-8.7a5 5 0 1 0-10 0c0 4 5 8.7 5 8.7z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="10" cy="8.4" r="1.7" fill="currentColor"/></svg>';

  const PHASES = ['plan', 'search', 'fetch', 'write', 'diagram', 'assemble'];
  const PHASE_LABELS = {
    plan: '拆解行业', search: '联网检索', fetch: '阅读原文',
    write: '分节撰写', diagram: '绘制图表', assemble: '装配成稿',
  };

  const state = {
    running: false,
    runId: '',
    industry: '',
    searchMode: 'precise',   // precise = 精确岗位；broad = 大类方向
    outline: [],
    sectionCount: 0,
    diagramCount: 0,
    sourceSeen: new Set(),
    logCount: 0,
    timer: null,
    startedAt: 0,
    controller: null,
    report: null,
    chatOpen: false,
    chatGeneral: false,    // true = 通用对话模式（不绑定任何报告）
    backendOnline: null,
    history: [],          // 当前侧栏里的历史列表（含 starred）
    starOnly: false,      // 只看标星
    query: '',            // 历史搜索关键词
    mapFocus: '',         // 从左侧历史「在地图中定位」带过来的报告 id
  };

  /* ---------------- 基础工具 ---------------- */

  function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  let toastTimer = null;
  function toast(message, ms = 2800) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  function setStatus(kind, text) {
    const el = $('#statusPill');
    if (!el) return;
    el.classList.remove('ok', 'bad');
    if (kind) el.classList.add(kind);
    const em = el.querySelector('em');
    if (em) em.textContent = text;
  }

  function setView(name) {
    $$('.view').forEach((view) => { view.hidden = view.dataset.view !== name; });
    const label = { home: '新调研', run: '生成中', report: '报告', map: '行业地图' }[name] || '';
    const crumb = $('[data-view-label]');
    if (crumb) crumb.textContent = label;
    document.body.dataset.view = name;
    const stage = $('#stage');
    if (stage) stage.scrollTop = 0;
    if (name === 'home') {
      const input = $('#industryInput');
      if (input) setTimeout(() => input.focus(), 60);
    }
    // 地图是独立模块（map.js）：进入时把「要定位到哪份报告」交给它
    if (name === 'map' && window.CareerMap) window.CareerMap.onEnter(state.mapFocus);
  }

  function fmtClock(date = new Date()) {
    return date.toTimeString().slice(0, 8);
  }

  function fmtDuration(seconds) {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }

  function shortDate(iso) {
    if (!iso) return '';
    return String(iso).slice(5, 10).replace('-', '.');
  }

  /* ---------------- Markdown 渲染 ---------------- */

  function inline(text) {
    let out = text;
    out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s（(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    out = out.replace(/\[S(\d{1,2})\]/g, '<a class="cite" href="#src-S$1">[S$1]</a>');
    return out;
  }

  function renderMarkdown(raw) {
    const lines = escapeHtml(raw || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;
    let list = '';

    const closeList = () => { if (list) { out.push(`</${list}>`); list = ''; } };

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) { closeList(); i += 1; continue; }

      if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
        closeList(); out.push('<hr>'); i += 1; continue;
      }

      // 表格
      if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
        closeList();
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i += 1; }
        const cells = (row) => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
        const head = cells(rows[0]);
        const body = rows.slice(2).map(cells);
        out.push('<div class="table-wrap"><table><thead><tr>' +
          head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>' +
          body.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') +
          '</tbody></table></div>');
        continue;
      }

      // 标题
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        closeList();
        const level = Math.min(5, heading[1].length + 2); // ## -> h4 左右
        out.push(`<h${level} class="md-h">${inline(heading[2])}</h${level}>`);
        i += 1; continue;
      }

      // 引用
      if (/^\s*&gt;\s?/.test(line) || /^\s*>\s?/.test(line)) {
        closeList();
        const buf = [];
        while (i < lines.length && (/^\s*&gt;\s?/.test(lines[i]) || /^\s*>\s?/.test(lines[i]))) {
          buf.push(lines[i].replace(/^\s*(&gt;|>)\s?/, ''));
          i += 1;
        }
        out.push(`<blockquote>${buf.map((b) => inline(b)).join('<br>')}</blockquote>`);
        continue;
      }

      // 列表
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const ordered = line.match(/^\s*(\d{1,2})[.、)]\s+(.*)$/);
      if (bullet || ordered) {
        const type = bullet ? 'ul' : 'ol';
        if (list !== type) { closeList(); out.push(`<${type}>`); list = type; }
        const content = bullet ? bullet[1] : ordered[2];
        out.push(`<li>${inline(content)}</li>`);
        i += 1; continue;
      }

      // 段落
      closeList();
      const buf = [line];
      i += 1;
      while (i < lines.length && lines[i].trim() &&
             !/^(#{1,4})\s+|^\s*[-*•]\s+|^\s*\d{1,2}[.、)]\s+|^\s*\|/.test(lines[i])) {
        buf.push(lines[i]); i += 1;
      }
      out.push(`<p>${buf.map((b) => inline(b)).join('<br>')}</p>`);
    }
    closeList();
    return out.join('');
  }

  /* ---------------- Mermaid ---------------- */

  let mermaidSeq = 0;
  let mermaidConfigured = false;

  function configureMermaid() {
    if (mermaidConfigured || !window.mermaid) return;
    const css = getComputedStyle(document.documentElement);
    const token = (name, fallback) => (css.getPropertyValue(name) || '').trim() || fallback;
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: 'base',
      fontFamily: token('--font-body', 'system-ui, sans-serif'),
      flowchart: { nodeSpacing: 26, rankSpacing: 36, curve: 'basis', padding: 10 },
      themeVariables: {
        background: token('--paper', '#F7F3EB'),
        primaryColor: token('--diagram-fill', '#F1EBDD'),
        primaryBorderColor: token('--diagram-line', '#C7B99B'),
        primaryTextColor: token('--ink', '#1C2B24'),
        secondaryColor: token('--diagram-fill-2', '#E8EFEA'),
        tertiaryColor: token('--paper-2', '#FBF8F1'),
        lineColor: token('--diagram-line', '#B9A98B'),
        textColor: token('--ink', '#1C2B24'),
        fontSize: '15px',
        cScale0: token('--diagram-fill', '#F1EBDD'),
        cScale1: token('--diagram-fill-2', '#E8EFEA'),
        cScale2: token('--paper-2', '#FBF8F1'),
        cScale3: token('--diagram-fill', '#F1EBDD'),
        cScale4: token('--diagram-fill-2', '#E8EFEA'),
        cScale5: token('--paper-2', '#FBF8F1'),
        cScale6: token('--diagram-fill', '#F1EBDD'),
        cScale7: token('--diagram-fill-2', '#E8EFEA'),
        cScale8: token('--paper-2', '#FBF8F1'),
        cScale9: token('--diagram-fill', '#F1EBDD'),
        cScale10: token('--diagram-fill-2', '#E8EFEA'),
        cScale11: token('--paper-2', '#FBF8F1'),
      },
    });
    mermaidConfigured = true;
  }

  async function renderMermaidIn(root) {
    const nodes = $$('.mermaid', root).filter((node) => !node.dataset.rendered);
    if (!nodes.length) return;
    if (!window.mermaid) {
      nodes.forEach((node) => { node.dataset.rendered = '1'; node.classList.add('is-failed'); });
      return;
    }
    configureMermaid();
    for (const node of nodes) {
      node.dataset.rendered = '1';
      const src = node.textContent.trim();
      try {
        mermaidSeq += 1;
        const { svg } = await window.mermaid.render(`luopan-mmd-${mermaidSeq}`, src);
        node.innerHTML = svg;
        node.classList.add('is-rendered');
      } catch (error) {
        node.classList.add('is-failed');
        node.innerHTML = `<pre>${escapeHtml(src)}</pre>` +
          '<p class="diagram-error">这张图渲染失败，已保留源码。</p>';
      }
    }
  }

  /* ---------------- 首页 ---------------- */

  // 缺了这些字段，报告里的学历决策、地域选择和 90 天行动清单只能写成通用模板。
  const PROFILE_REQUIRED = [
    ['stage', '当前阶段'],
    ['major', '专业'],
    ['city', '目标城市'],
  ];

  // 两种调研范围的文案。输入框提示跟着切，否则用户选了大类模式
  // 还看到「如：高校专职辅导员」就会以为选错了。
  const MODE_TEXT = {
    precise: {
      label: '精确岗位',
      placeholder: '输入行业或岗位，如：高校专职辅导员',
      hint: '一次一个岗位，越具体越好。「高校专职辅导员」好于「教育行业」。',
    },
    broad: {
      label: '大类方向',
      placeholder: '输入专业或行业大类，如：心理学',
      hint: '大类模式先铺开这个方向下的职业族，再帮你选主攻。「心理学」好于「心理学类相关职业」。不填就用「专业」里的方向。',
    },
  };

  function selectedReportMode() {
    const toggle = document.getElementById('briefToggle');
    return toggle && toggle.checked ? 'brief' : 'auto';
  }

  function currentMode() {
    return state.searchMode === 'broad' ? 'broad' : 'precise';
  }

  function applyMode(mode, options = {}) {
    state.searchMode = mode === 'broad' ? 'broad' : 'precise';
    const text = MODE_TEXT[state.searchMode];
    $$('#modeSwitch .mode-option').forEach((button) => {
      const active = button.dataset.mode === state.searchMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    $$('.examples[data-mode]').forEach((box) => {
      box.hidden = box.dataset.mode !== state.searchMode;
    });
    const input = $('#industryInput');
    if (input) input.placeholder = text.placeholder;
    const hint = $('#launchHint');
    if (hint) hint.textContent = text.hint;
    if (options.persist !== false) {
      try { localStorage.setItem(MODE_KEY, state.searchMode); } catch { /* 存不下就算了 */ }
    }
  }

  function restoreMode() {
    let saved = '';
    try { saved = localStorage.getItem(MODE_KEY) || ''; } catch { /* 忽略 */ }
    // 深链 ?mode=broad 优先，方便演示时直接进大类模式
    let fromUrl = '';
    try { fromUrl = new URLSearchParams(location.search).get('mode') || ''; } catch { /* 忽略 */ }
    applyMode(fromUrl || saved || 'precise', { persist: false });
  }

  function readProfile() {
    const box = $('#profileBox');
    const profile = {};
    if (!box) return profile;
    ['stage', 'major', 'school', 'city', 'goal', 'hours', 'constraints'].forEach((name) => {
      const field = box.querySelector(`[name="${name}"]`);
      if (field && field.value.trim()) profile[name] = field.value.trim();
    });
    return profile;
  }

  /** 校验必填画像。返回缺失项的中文名数组，空数组表示可以提交。 */
  function missingProfile() {
    const profile = readProfile();
    return PROFILE_REQUIRED.filter(([key]) => !profile[key]).map(([, label]) => label);
  }

  /** 高亮缺失字段并展开面板，引导用户补齐。 */
  function flagProfile(missing) {
    const box = $('#profileBox');
    if (!box) return;
    box.open = true;
    const names = new Set(
      PROFILE_REQUIRED.filter(([, label]) => missing.includes(label)).map(([key]) => key)
    );
    PROFILE_REQUIRED.forEach(([key]) => {
      const field = box.querySelector(`[name="${key}"]`);
      if (!field) return;
      const label = field.closest('.field');
      const bad = names.has(key);
      if (label) label.classList.toggle('field-missing', bad);
      field.setAttribute('aria-invalid', bad ? 'true' : 'false');
    });
    const first = box.querySelector('.field-missing [name]');
    if (first) first.focus();
  }

  function clearProfileFlags() {
    const box = $('#profileBox');
    if (!box) return;
    box.querySelectorAll('.field-missing').forEach((el) => el.classList.remove('field-missing'));
    box.querySelectorAll('[aria-invalid]').forEach((el) => el.setAttribute('aria-invalid', 'false'));
  }

  function restoreProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}');
      const box = $('#profileBox');
      if (!box || !saved) return;
      Object.entries(saved).forEach(([name, value]) => {
        const field = box.querySelector(`[name="${name}"]`);
        if (field && value) field.value = value;
      });
      if (Object.keys(saved).length) box.open = true;
    } catch { /* 忽略损坏的本地缓存 */ }
  }

  function saveProfile() {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(readProfile())); } catch { /* 存不下就算了 */ }
  }

  /** 用户一填就撤掉红色提示，不用等下次提交。 */
  function watchProfileInputs() {
    const box = $('#profileBox');
    if (!box) return;
    box.addEventListener('input', (event) => {
      const field = event.target.closest('[name]');
      if (!field) return;
      const label = field.closest('.field');
      if (label && label.classList.contains('field-missing') && field.value.trim()) {
        label.classList.remove('field-missing');
        field.setAttribute('aria-invalid', 'false');
      }
      saveProfile();
    });
    box.addEventListener('change', (event) => {
      const field = event.target.closest('[name]');
      if (!field) return;
      const label = field.closest('.field');
      if (label && label.classList.contains('field-missing') && field.value.trim()) {
        label.classList.remove('field-missing');
        field.setAttribute('aria-invalid', 'false');
      }
      saveProfile();
    });
  }

  /* ---------------- 我手头的资料 ---------------- */

  // 已上传成功的资料：{ id, name, chars }。调研时把 id 一起发给后端。
  const uploads = [];

  function renderUploads() {
    const list = $('#uploadList');
    if (!list) return;
    list.innerHTML = '';
    uploads.forEach((item, index) => {
      const li = document.createElement('li');
      li.className = 'upload-item';
      li.innerHTML =
        `<span class="upload-name">${escapeHtml(item.name)}</span>` +
        `<span class="upload-meta">${item.chars} 字</span>` +
        `<button type="button" class="upload-remove" aria-label="移除 ${escapeHtml(item.name)}">×</button>`;
      li.querySelector('.upload-remove').addEventListener('click', () => {
        uploads.splice(index, 1);
        renderUploads();
      });
      list.appendChild(li);
    });
    const drop = $('#uploadDrop');
    if (drop) drop.classList.toggle('is-full', uploads.length >= UPLOAD_MAX_FILES);
  }

  async function uploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (uploads.length >= UPLOAD_MAX_FILES) {
      toast(`最多 ${UPLOAD_MAX_FILES} 份资料`);
      return;
    }
    for (const file of files) {
      if (uploads.length >= UPLOAD_MAX_FILES) {
        toast(`已达上限 ${UPLOAD_MAX_FILES} 份，其余未上传`);
        break;
      }
      if (file.size > UPLOAD_MAX_BYTES) {
        toast(`「${file.name}」超过 2MB，未上传`);
        continue;
      }
      const form = new FormData();
      form.append('file', file);
      try {
        const response = await fetch(API_UPLOAD, { method: 'POST', body: form });
        if (!response.ok) {
          const detail = await response.json().catch(() => ({}));
          toast(detail.detail || `「${file.name}」上传失败`);
          continue;
        }
        const data = await response.json();
        uploads.push({ id: data.id, name: data.name, chars: data.chars });
        renderUploads();
      } catch (error) {
        toast(`「${file.name}」上传失败：${error.message}`);
      }
    }
  }

  function bindUpload() {
    const input = $('#uploadInput');
    const drop = $('#uploadDrop');
    if (!input || !drop) return;
    input.addEventListener('change', () => {
      uploadFiles(input.files);
      input.value = '';
    });
    ['dragenter', 'dragover'].forEach((type) => {
      drop.addEventListener(type, (event) => {
        event.preventDefault();
        drop.classList.add('is-drag');
      });
    });
    ['dragleave', 'drop'].forEach((type) => {
      drop.addEventListener(type, (event) => {
        event.preventDefault();
        drop.classList.remove('is-drag');
      });
    });
    drop.addEventListener('drop', (event) => {
      uploadFiles(event.dataTransfer && event.dataTransfer.files);
    });
  }

  /* ---------------- 运行视图 ---------------- */

  function resetRunView(industry) {
    state.sectionCount = 0;
    state.diagramCount = 0;
    state.sourceSeen = new Set();
    state.logCount = 0;
    state.startedAt = Date.now();

    const title = $('#runTitle');
    if (title) title.textContent = industry;
    const timer = $('#runTimer');
    if (timer) timer.textContent = '00:00';
    const bar = $('#progressBar');
    if (bar) bar.style.width = '0%';
    const log = $('#runLog');
    if (log) log.innerHTML = '';
    const sources = $('#sourceStream');
    if (sources) sources.innerHTML = '';
    const count = $('#sourceCount');
    if (count) count.textContent = '0';
    $$('#phaseList .phase').forEach((item) => {
      item.classList.remove('active', 'done');
      const em = item.querySelector('em');
      if (em) em.textContent = '待开始';
    });
    const err = $('#runError');
    if (err) { err.remove(); }
    const stop = $('#stopBtn');
    if (stop) stop.disabled = false;

    clearInterval(state.timer);
    state.timer = setInterval(() => {
      const el = $('#runTimer');
      if (el) el.textContent = fmtDuration((Date.now() - state.startedAt) / 1000);
    }, 1000);
  }

  function setPhase(id, status, detail) {
    const item = $(`#phaseList .phase[data-phase="${id}"]`);
    if (!item) return;
    item.classList.toggle('active', status === 'running');
    item.classList.toggle('done', status === 'done');
    const em = item.querySelector('em');
    if (em) em.textContent = status === 'done' ? '完成' : status === 'running' ? '进行中' : '待开始';
    if (detail) item.title = detail;
    if (status === 'done') {
      const index = PHASES.indexOf(id);
      const doneCount = PHASES.filter((key, i) => i <= index).length;
      const bar = $('#progressBar');
      if (bar) bar.style.width = `${Math.round((doneCount / PHASES.length) * 100)}%`;
    }
  }

  function addLog(kind, text) {
    const log = $('#runLog');
    if (!log || !text) return;
    const li = document.createElement('li');
    li.className = 'log-item';
    li.innerHTML = `<time class="log-time">${fmtClock()}</time>` +
      `<span class="log-icon" data-kind="${escapeHtml(kind)}"></span>` +
      `<p class="log-text">${escapeHtml(text)}</p>`;
    log.appendChild(li);
    state.logCount += 1;
    if (state.logCount > 160) {
      const first = log.firstElementChild;
      if (first) first.remove();
    }
    log.scrollTop = log.scrollHeight;
  }

  function addSource(source) {
    if (!source || !source.id || state.sourceSeen.has(source.id)) return;
    state.sourceSeen.add(source.id);
    const list = $('#sourceStream');
    if (!list) return;
    const li = document.createElement('li');
    const url = source.url || '#';
    li.innerHTML = `<span class="src-id">${escapeHtml(source.id)}</span>` +
      `<a class="src-title" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(source.title)}">${escapeHtml(source.title)}</a>` +
      `<span class="src-domain">${escapeHtml(source.domain || '')}</span>` +
      `<time class="src-date">${escapeHtml(source.date || '未标注')}</time>`;
    list.appendChild(li);
    const count = $('#sourceCount');
    if (count) count.textContent = String(state.sourceSeen.size);
    list.scrollTop = list.scrollHeight;
  }

  function isNetworkError(error) {
    return error instanceof TypeError ||
      /Failed to fetch|NetworkError|Load failed|fetch failed/i.test(error.message || '');
  }

  function friendlyError(error) {
    if (isNetworkError(error)) {
      return '连不上后端（127.0.0.1:8000）。最常见的原因是启动窗口被关掉了——' +
        '那个黑色窗口必须一直开着。请重新双击「启动行业罗盘.bat」，' +
        '等窗口里出现「网页版已启动」，再点下面的「重新连接并重试」。';
    }
    return error.message || '生成失败，请稍后再试。';
  }

  function showRunError(message, options = {}) {
    clearInterval(state.timer);
    state.timer = null;
    const view = $('#viewRun');
    if (!view) return;
    const old = $('#runError');
    if (old) old.remove();
    const box = document.createElement('div');
    box.id = 'runError';
    box.className = 'run-error';
    const actions = ['<div class="run-error-actions">'];
    if (options.retry) {
      actions.push('<button class="btn primary sm" type="button" id="runErrorRetry">重新连接并重试</button>');
    }
    actions.push('<button class="btn ghost sm" type="button" id="runErrorBack">返回重试</button></div>');
    box.innerHTML = `<h3>这次没有生成成功</h3><p>${escapeHtml(message)}</p>${actions.join('')}`;
    view.appendChild(box);
    const back = $('#runErrorBack');
    if (back) back.addEventListener('click', () => { setView('home'); });
    const retry = $('#runErrorRetry');
    if (retry) retry.addEventListener('click', async () => {
      retry.disabled = true;
      retry.textContent = '正在重连…';
      const online = await ping(true);
      if (!online) {
        retry.disabled = false;
        retry.textContent = '重新连接并重试';
        toast('还是连不上后端，确认启动窗口开着之后再试', 4000);
        return;
      }
      startRun(state.industry || '', readProfile());
    });
    const stop = $('#stopBtn');
    if (stop) stop.disabled = true;
  }

  /* ---------------- SSE ---------------- */

  function handleEvent(event) {
    switch (event.type) {
      case 'start':
        setStatus('ok', '生成中');
        break;
      case 'outline':
        state.outline = Array.isArray(event.sections) ? event.sections : [];
        break;
      case 'plan': {
        const plan = event.plan || {};
        if (plan.industry) addLog('plan', `归一化：${plan.industry}`);
        const clusters = Array.isArray(plan.clusters) ? plan.clusters : [];
        if (clusters.length) {
          addLog('plan', `拆出 ${clusters.length} 个职业族：` +
            clusters.slice(0, 6).map((item) => item.name).join('、') +
            (clusters.length > 6 ? ' …' : ''));
        }
        (plan.queries || []).slice(0, 2).forEach((q) => addLog('search', `检索词：${q.q}`));
        if ((plan.queries || []).length > 2) addLog('search', `……共 ${plan.queries.length} 组检索词`);
        break;
      }
      case 'phase':
        setPhase(event.id, event.status, event.detail);
        if (event.status === 'running' && event.label) addLog('phase', `${event.label}开始`);
        if (event.status === 'done' && event.detail) addLog('phase', event.detail);
        break;
      case 'step':
        addLog(event.kind || 'info', event.text);
        break;
      case 'source':
        addSource(event.source);
        break;
      case 'facts':
        addLog('evidence', `提炼出 ${(event.facts || []).length} 条可引用事实，${(event.gaps || []).length} 个待核实点`);
        break;
      case 'section':
        state.sectionCount += 1;
        addLog('write', `写完 ${event.id} ${event.title}（${state.sectionCount}/31）`);
        break;
      case 'diagram':
        state.diagramCount += 1;
        addLog('draw', `画好「${event.diagram ? event.diagram.title : '图表'}」`);
        break;
      case 'summary':
        break;
      case 'warning':
        addLog('warn', event.message || '');
        break;
      case 'done':
        finishRun(event);
        break;
      case 'error':
        showRunError(event.message || '发生了未知错误');
        setStatus('bad', '生成失败');
        break;
      default:
        break;
    }
  }

  async function finishRun(done) {
    clearInterval(state.timer);
    state.timer = null;
    state.runId = done.run_id || '';
    state.industry = done.industry || state.industry;
    const bar = $('#progressBar');
    if (bar) bar.style.width = '100%';
    setStatus('ok', '已连接');

    if (!state.runId) { showRunError('报告保存失败，没有拿到报告编号'); return; }
    try {
      const report = await fetchReport(state.runId);
      rememberReport(report);
      if (window.CareerMap) window.CareerMap.invalidate();   // 新报告要进地图
      renderReport(report);
      setView('report');
      loadChatHistory(state.runId);
      history.replaceState(null, '', `#/report/${encodeURIComponent(state.runId)}`);
      toast('报告已生成，可以往下读了');
    } catch (error) {
      showRunError(`报告已生成，但读取失败：${error.message}`);
    }
  }

  async function startRun(industry, profile) {
    if (state.running) return;
    const mode = currentMode();
    // 大类模式下输入框留空是允许的：直接用「专业」作为调研对象。
    let topic = (industry || '').trim();
    if (!topic && mode === 'broad') {
      topic = String((profile && profile.major) || '').trim();
      if (!topic) {
        toast('大类模式请写一个专业或大类（如：心理学），或在「补充我的情况」里填专业');
        setView('home');
        const input = $('#industryInput');
        if (input) input.focus();
        return;
      }
    }
    if (!topic) {
      toast(mode === 'broad' ? '先写一个专业或大类' : '先写一个行业或岗位');
      setView('home');
      return;
    }
    // 画像缺失时拦在前面：让用户花 20 秒填三项，比生成一份通用报告再发现
    // 「这写的不是我」要划算得多。
    const missing = missingProfile();
    if (missing.length) {
      setView('home');
      flagProfile(missing);
      toast(`还差 ${missing.join('、')}，补齐后报告才能针对你`);
      return;
    }
    clearProfileFlags();
    state.running = true;
    state.industry = topic;
    saveProfile();
    resetRunView(topic);
    setView('run');
    addLog('plan', `开始调研（${MODE_TEXT[mode].label}）：${topic}`);

    // 先确认后端还在，避免用户在「服务已经关掉」的旧页面里白等
    if (state.backendOnline !== true) {
      const online = await ping(true);
      if (!online) {
        state.running = false;
        addLog('error', '连不上后端，请求没有发出去');
        setStatus('bad', '后端未启动');
        showRunError(friendlyError(new TypeError('Failed to fetch')), { retry: true });
        return;
      }
    }

    const controller = new AbortController();
    state.controller = controller;

    try {
      const response = await fetch(API_RUN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          industry: topic,
          profile,
          fast: false,
          search_mode: mode,
          report_mode: selectedReportMode(),
          upload_ids: uploads.map((item) => item.id),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.detail || `HTTP ${response.status}`);
      }
      if (!response.body) throw new Error('浏览器不支持流式响应');
      state.backendOnline = true;

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n\n');
        while (index >= 0) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const line = frame.split('\n').find((item) => item.startsWith('data:'));
          if (line) {
            try { handleEvent(JSON.parse(line.slice(5).trim())); }
            catch { /* 忽略坏帧 */ }
          }
          index = buffer.indexOf('\n\n');
        }
        if (state.controller === null) break;
      }
    } catch (error) {
      if (error.name === 'AbortError') {
        addLog('warn', '已停止。后台可能仍在生成，稍后可在「我的报告」里找到。');
        setStatus('idle', '已停止');
        setView('home');
      } else {
        const network = isNetworkError(error);
        if (network) state.backendOnline = false;
        setStatus('bad', network ? '后端已断开' : '生成失败');
        if (network) {
          addLog('error', '浏览器连不上后端，请求没有发出去');
          showRunError(friendlyError(error), { retry: true });
        } else {
          showRunError(friendlyError(error));
        }
      }
    } finally {
      state.running = false;
      state.controller = null;
      const stop = $('#stopBtn');
      if (stop) stop.disabled = false;
    }
  }

  /* ---------------- 报告渲染 ---------------- */

  async function fetchReport(runId) {
    const response = await fetch(`/api/report/${encodeURIComponent(runId)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  // 模型偶尔不给 key_numbers；这时从正文里捞两个能回答「值不值得进」的数字。
  // 只做原样摘录，不做换算或推测，并标注「正文提取」。
  function extractKeyNumbers(report) {
    const text = {};
    (report.sections || []).forEach((section) => { text[section.id] = section.markdown || ''; });
    const pick = (body, regex) => {
      for (const line of String(body || '').split('\n')) {
        const match = line.match(regex);
        if (!match) continue;
        const cite = line.match(/\[(S\d{1,2})\]/);
        return { value: match[1].replace(/\s+/g, ' ').trim(), source: cite ? cite[1] : '' };
      }
      return null;
    };
    const out = [];

    // 起薪：优先「8K—15K/月」这种区间；否则退到「1 年以下 9455 元」这类单点数字
    const range = pick(text.A11, /(\d+(?:\.\d+)?\s*[Kk万]\s*[—–\-~至]\s*\d+(?:\.\d+)?\s*[Kk万](?:\s*\/\s*[月年])?)/);
    if (range) {
      out.push({ label: '起薪区间', value: range.value, source: range.source, extracted: true });
    } else {
      const lines = String(text.A11 || '').split('\n');
      const line = lines.find((item) => /1\s*年以下|应届|起薪/.test(item) && /\d{4,6}\s*元/.test(item))
        || lines.find((item) => /\d{4,6}\s*元/.test(item));
      if (line) {
        const near = line.match(/(?:1\s*年以下|应届|起薪)[^0-9]{0,6}(\d{4,6}\s*元)/);
        const value = (near || line.match(/(\d{4,6}\s*元)/))[1];
        const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
        const fromTable = cells.length > 1 && cells[0] && !/\d{4,6}\s*元/.test(cells[0]);
        let label = '月薪参考';
        if (fromTable) label = cells[0].slice(0, 10);
        else if (/1\s*年以下/.test(line)) label = '1 年以下月薪';
        else if (/应届|起薪/.test(line)) label = '起薪参考';
        const cite = line.match(/\[(S\d{1,2})\]/);
        out.push({ label, value, source: cite ? cite[1] : '', extracted: true });
      }
    }

    const degree = pick(text.B3, /((?:本科|硕士|博士)[^，。；\n|]{0,8}(?:或以上|及以上|起步|优先|要求))/);
    if (degree) out.push({ label: '学历门槛', value: degree.value, source: degree.source, extracted: true });
    return out;
  }

  function renderVerdict(report) {
    const box = $('#verdict');
    const summary = report.summary;
    const stats = report.stats;
    if (!box || !summary) return;

    const conclusions = stats && stats.conclusions ? stats.conclusions : null;
    let badges = '';
    if (conclusions) {
      const total = (conclusions.fact || 0) + (conclusions.guess || 0) + (conclusions.rumor || 0);
      if (total > 0) {
        const pct = (n) => `${Math.round((n / total) * 100)}%`;
        badges = `<span class="badge fact">事实 ${pct(conclusions.fact || 0)}</span>` +
          `<span class="badge guess">推断 ${pct(conclusions.guess || 0)}</span>` +
          `<span class="badge rumor">传闻 ${pct(conclusions.rumor || 0)}</span>`;
      }
    }

    const given = summary.key_numbers || [];
    const numbers = given.length ? given : extractKeyNumbers(report);
    const extracted = !given.length && numbers.length > 0;
    const numberCards = numbers.map((item) => (
      '<div class="verdict-stat">' +
      `<span class="stat-label">${escapeHtml(item.label || '')}` +
      (item.extracted ? '<i class="stat-tag">正文提取</i>' : '') + '</span>' +
      `<strong>${escapeHtml(item.value || '')}</strong>` +
      (item.source ? `<a class="cite" href="#src-${escapeHtml(item.source)}">[${escapeHtml(item.source)}]</a>` : '') +
      '</div>'
    )).join('');

    const actions = (summary.top_actions || []).map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('');
    const cautions = (summary.cautions || []).map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('');
    const bestFor = (summary.best_for || []).map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('');
    const notFor = (summary.not_for || []).map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('');

    box.innerHTML =
      '<p class="verdict-label">一页速览</p>' +
      `<p class="verdict-line">${escapeHtml(summary.verdict || '')}</p>` +
      (numberCards ? `<div class="verdict-stats">${numberCards}</div>` : '') +
      '<div class="verdict-cols">' +
        `<div><h4>最关键的三件事</h4><ol class="tight">${actions}</ol></div>` +
        `<div><h4>最需要警惕的三件事</h4><ul class="tight">${cautions}</ul></div>` +
      '</div>' +
      (bestFor || notFor
        ? '<div class="verdict-fit">' +
            (bestFor ? `<div class="fit fit-yes"><h4>适合谁</h4><ul class="tight">${bestFor}</ul></div>` : '') +
            (notFor ? `<div class="fit fit-no"><h4>不适合谁</h4><ul class="tight">${notFor}</ul></div>` : '') +
          '</div>'
        : '') +
      `<p class="verdict-foot">${badges}<span class="verdict-note">${escapeHtml(summary.data_note || '')}</span></p>`;
  }

  function renderChecklist(sections, outline) {
    const grid = $('#checkGrid');
    if (!grid) return;
    if (state.report && state.report.report_mode === 'brief') {
      const card = $('#checklist');
      if (card) card.hidden = true;
      grid.innerHTML = '';
      return;
    }
    // 框架的验收清单是 30 项（A1–A15 + B1–B15）；B16 是决策框架，并入「一页速览」
    const list = ((sections && sections.length ? sections : outline) || [])
      .filter((section) => section.id !== 'B16');
    grid.innerHTML = list.map((section) => {
      const body = section.markdown || '';
      const part = body.length > 0 && body.length < 140 ? ' class="part"' : ' class="done"';
      return `<li${part}><span>${escapeHtml(section.id)}</span>${escapeHtml(section.title)}</li>`;
    }).join('');
  }

  const CORE_SECTION_IDS = new Set([
    'A1', 'A7', 'A9', 'A10', 'A11', 'A13',
    'B1', 'B3', 'B7', 'B8', 'B13', 'B14',
  ]);

  function isCoreSection(section) {
    if (typeof section.core === 'boolean') return section.core;
    return CORE_SECTION_IDS.has(section.id);
  }

  function applyFocusMode() {
    const body = $('#reportBody');
    const toc = $('#toc');
    const button = $('#focusBtn');
    if (!body) return;
    body.classList.toggle('focus-mode', state.focusMode);
    if (toc) toc.classList.toggle('focus-mode', state.focusMode);
    if (button) button.textContent = state.focusMode ? '显示全部 31 节' : '只看重点 12 节';

    let note = $('#focusNote');
    if (state.focusMode && !note) {
      note = document.createElement('div');
      note.id = 'focusNote';
      note.className = 'focus-note';
      note.innerHTML = '<strong>先看这 12 节就够了。</strong>' +
        '其余 19 节是框架完整性验收用的补充内容，点右上角「显示全部 31 节」展开。';
      body.insertBefore(note, body.firstChild);
    } else if (!state.focusMode && note) {
      note.remove();
    }
  }

  function cssToken(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  function sourceYearSeries(sources) {
    const counts = new Map();
    (sources || []).forEach((source) => {
      const match = String(source.date || '').match(/(20\d{2})/);
      if (!match) return;
      counts.set(match[1], (counts.get(match[1]) || 0) + 1);
    });
    const years = Array.from(counts.keys()).map(Number).sort((a, b) => a - b);
    if (years.length < 2) return [];
    const max = years[years.length - 1];
    const start = max - 5;
    const points = [];
    let older = 0;
    years.forEach((year) => {
      if (year < start) older += counts.get(String(year)) || 0;
    });
    if (older > 0) points.push({ label: '更早', value: older });
    for (let year = start; year <= max; year += 1) {
      points.push({ label: String(year).slice(2), value: counts.get(String(year)) || 0 });
    }
    return points;
  }

  function renderDataViz(report) {
    ['stageLadder', 'dataViz'].forEach((id) => {
      const old = document.getElementById(id);
      if (old) old.remove();
    });
    if (!window.LuopanCharts) return;

    const charts = report.charts || {};
    const anchor = document.getElementById('checklist');
    const parent = anchor ? anchor.parentNode : document.getElementById('reportBody');
    const place = (node) => {
      if (anchor && anchor.parentNode === parent) parent.insertBefore(node, anchor);
      else parent.appendChild(node);
    };

    // 阶梯：默认就在速览下面，进页面第一眼能看到准备阶段
    if ((charts.stages || []).length) {
      const section = document.createElement('section');
      section.id = 'stageLadder';
      section.className = 'stage-ladder';
      section.innerHTML =
        '<div class="section-head"><h3>' +
        escapeHtml(charts.stage_title || '从在校到入职的准备阶梯') +
        '</h3><p class="section-note">按 B13 时间线整理，越往上越接近入职</p></div>' +
        '<ol class="stair"></ol>';
      place(section);
      window.LuopanCharts.staircase(section.querySelector('.stair'), { stages: charts.stages });
    }

    const conclusions = (report.stats || {}).conclusions || {};
    const total = (conclusions.fact || 0) + (conclusions.guess || 0) + (conclusions.rumor || 0);
    const points = sourceYearSeries(report.sources);
    if (!total && points.length < 2) return;

    const section = document.createElement('section');
    section.id = 'dataViz';
    section.className = 'data-viz';
    section.innerHTML =
      '<div class="section-head"><h3>数据概览</h3>' +
      '<p class="section-note">证据够不够新、够不够硬，一眼可见</p></div>' +
      '<div class="viz-grid"></div>';
    place(section);
    const grid = section.querySelector('.viz-grid');

    if (total > 0) {
      window.LuopanCharts.donut(grid, {
        title: '证据构成',
        note: '传闻越多，越要回到原始来源核对',
        segments: [
          { label: '事实', value: conclusions.fact || 0, color: cssToken('--fact', '#2F6B4F') },
          { label: '推断', value: conclusions.guess || 0, color: cssToken('--uncertain', '#A9761F') },
          { label: '传闻', value: conclusions.rumor || 0, color: cssToken('--risk', '#9C3B2E') },
        ],
        centerValue: String(total),
        centerLabel: '条证据',
      });
    }
    if (points.length >= 2) {
      window.LuopanCharts.line(grid, {
        title: '来源发布时间分布',
        note: '横轴为 20xx 年，「更早」= 起始年之前的来源；近期占比越高，时效性越好',
        points,
        unit: '篇',
      });
    }
  }

  /* ---------------- 待核实点 ---------------- */

  function renderGaps(report) {
    const section = $('#gaps');
    const list = $('#gapList');
    if (!section || !list) return;
    const gaps = (report.gaps || []).map((item) => String(item || '').trim()).filter(Boolean);
    section.hidden = gaps.length === 0;
    list.innerHTML = gaps.map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('');
  }

  /* ---------------- 90 天行动清单 ---------------- */

  // 从 B14 里找 90 天行动：优先「周次 | 动作 | 完成标准 | 止损信号」表格，
  // 其次是「### 90 天周级动作」下面「第 1–2 周：……」这种段落写法
  function parseActionPlan(markdown) {
    const text = String(markdown || '').replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

    for (let i = 0; i < lines.length; i += 1) {
      const header = lines[i];
      if (!/^\s*\|/.test(header)) continue;
      if (!/周次|阶段/.test(header) || !/动作|行动|任务/.test(header)) continue;
      if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] || '')) continue;

      const head = cells(header);
      const indexOf = (name) => head.findIndex((cell) => cell.includes(name));
      const iWeek = indexOf('周次') >= 0 ? indexOf('周次') : indexOf('阶段');
      const iAction = indexOf('动作') >= 0 ? indexOf('动作') : indexOf('行动');
      const iDone = indexOf('完成标准');
      const iStop = indexOf('止损');
      if (iAction < 0) continue;

      const rows = [];
      for (let j = i + 2; j < lines.length && /^\s*\|/.test(lines[j]); j += 1) {
        const row = cells(lines[j]);
        const action = row[iAction] || '';
        if (!action) continue;
        rows.push({
          week: iWeek >= 0 ? row[iWeek] || '' : '',
          action,
          standard: iDone >= 0 ? row[iDone] || '' : '',
          stop: iStop >= 0 ? row[iStop] || '' : '',
        });
      }
      if (rows.length) return { rows, stopNote: '' };
    }

    const heading = lines.findIndex((line) => (
      /^#{2,4}\s/.test(line) && /90\s*天/.test(line) && /周|行动|动作/.test(line)
    ));
    if (heading < 0) return { rows: [], stopNote: '' };

    const body = [];
    for (let j = heading + 1; j < lines.length && !/^#{2,4}\s/.test(lines[j]); j += 1) body.push(lines[j]);
    const segment = body.join('\n');
    const rows = [];
    const pattern = /第\s*([0-9]+(?:\s*[—–\-~至]\s*[0-9]+)?)\s*周\s*[：:]\s*([^。；\n]+)/g;
    let match = pattern.exec(segment);
    while (match) {
      rows.push({
        week: `第 ${match[1].replace(/\s+/g, '')} 周`,
        action: match[2].trim(),
        standard: '',
        stop: '',
      });
      match = pattern.exec(segment);
    }
    const stop = segment.match(/止损信号\s*[：:]\s*([^\n]+)/);
    return { rows, stopNote: stop ? stop[1].trim() : '' };
  }

  function loadActionState() {
    try {
      const raw = JSON.parse(localStorage.getItem(ACTIONS_KEY) || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  }

  function saveActionState(all) {
    try { localStorage.setItem(ACTIONS_KEY, JSON.stringify(all)); } catch { /* 存不下就算了 */ }
  }

  function updateActionProgress() {
    const boxes = $$('#actionList input[type="checkbox"]');
    const total = boxes.length;
    const done = boxes.filter((box) => box.checked).length;
    const bar = $('#actionBar');
    if (bar) bar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
    const count = $('#actionCount');
    if (count) count.textContent = `${done} / ${total}`;
  }

  function renderActionPlan(report) {
    const section = $('#actionPlan');
    const list = $('#actionList');
    if (!section || !list) return;

    const b14 = (report.sections || []).find((item) => item.id === 'B14');
    const plan = parseActionPlan(b14 ? b14.markdown : '');
    let rows = plan.rows;
    let stopNote = plan.stopNote;
    if (!rows.length) {
      rows = ((report.summary || {}).top_actions || []).map((item, index) => ({
        week: `第 ${index + 1} 件事`, action: String(item || ''), standard: '', stop: '',
      }));
      stopNote = '';
    }
    if (!rows.length) { section.hidden = true; list.innerHTML = ''; return; }
    section.hidden = false;

    const done = (loadActionState()[report.run_id] || {});
    list.innerHTML = rows.map((row, index) => {
      const checked = Boolean(done[index]);
      return `<li class="action-item${checked ? ' is-done' : ''}">` +
        '<label class="action-main">' +
        `<input type="checkbox" data-index="${index}"${checked ? ' checked' : ''}>` +
        `<span class="action-week">${escapeHtml(row.week)}</span>` +
        `<span class="action-text">${inline(escapeHtml(row.action))}</span>` +
        '</label>' +
        (row.standard ? `<p class="action-note">完成标准：${inline(escapeHtml(row.standard))}</p>` : '') +
        (row.stop ? `<p class="action-stop">止损信号：${inline(escapeHtml(row.stop))}</p>` : '') +
        '</li>';
    }).join('') +
      (stopNote ? `<li class="action-foot">止损信号：${inline(escapeHtml(stopNote))}</li>` : '');
    updateActionProgress();
  }

  /* ---------------- 追问记录回填 ---------------- */

  function appendEvidence(list) {
    if (!list || !list.length) return;
    const sources = list.map((source) => (
      `<a class="chat-source" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">` +
      `[${escapeHtml(source.id)}] ${escapeHtml(source.domain)}</a>`
    )).join('');
    appendChat('bot', `<div class="chat-sources">${sources}</div>`);
  }

  async function loadChatHistory(runId) {
    const log = $('#chatLog');
    if (!log) return;
    log.innerHTML = '';
    // 打开某份报告的追问时必须切回报告模式，否则会把通用对话的上下文带进来。
    state.chatGeneral = false;
    applyChatMode();
    openChat(false);
    try {
      const response = await fetch(`/api/report/${encodeURIComponent(runId)}/chat`, { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      (data.items || []).forEach((item) => {
        const content = String(item.content || '');
        if (!content) return;
        const meta = String(item.ts || '').slice(11, 16);
        if (item.role === 'bot') {
          appendChat('bot', renderMarkdown(content), meta);
          appendEvidence(item.evidence || []);
        } else {
          appendChat('user', escapeHtml(content), meta);
        }
      });
    } catch { /* 读不到就当这份报告还没问过 */ }
  }

  function reportIsBroad(report) {
    return String((report && report.search_mode) || 'precise') === 'broad';
  }

  // B 站搜索地址：后端已经算好就复用（会按模式补「就业方向」），
  // 老报告没有这个字段时，前端按同样的规则兜一个。
  function bilibiliUrl(report) {
    if (report && report.bilibili_url) return report.bilibili_url;
    const topic = String((report && report.industry) || state.industry || '').trim();
    if (!topic) return 'https://www.bilibili.com';
    const keyword = reportIsBroad(report) && !/就业|职业|出路|方向|求职/.test(topic)
      ? `${topic} 就业方向`
      : topic;
    return `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`;
  }

  function renderClusters(report) {
    const box = $('#clusters');
    const grid = $('#clusterGrid');
    if (!box || !grid) return;
    const clusters = reportIsBroad(report) && Array.isArray(report.clusters)
      ? report.clusters.filter((item) => item && item.name)
      : [];
    if (!clusters.length) {
      box.hidden = true;
      grid.innerHTML = '';
      return;
    }
    box.hidden = false;
    const note = $('#clustersNote');
    if (note) {
      note.textContent = `规划阶段拆出 ${clusters.length} 个方向；逐条的入口、薪酬与稳定性对比见 A10、A14 与 B1。`;
    }
    grid.innerHTML = clusters.map((cluster, index) => {
      const jobs = (cluster.jobs || [])
        .map((job) => `<span class="cluster-job">${escapeHtml(job)}</span>`)
        .join('');
      return '<article class="cluster-card">' +
        '<div class="cluster-head">' +
        `<span class="cluster-num">${String(index + 1).padStart(2, '0')}</span>` +
        `<h4>${escapeHtml(cluster.name)}</h4>` +
        '</div>' +
        (jobs ? `<div class="cluster-jobs">${jobs}</div>` : '') +
        (cluster.why ? `<p class="cluster-why">${escapeHtml(cluster.why)}</p>` : '') +
        '</article>';
    }).join('');
  }

  function updateBiliButton(report) {
    const button = $('#biliBtn');
    if (!button) return;
    const url = bilibiliUrl(report);
    const topic = String((report && report.industry) || state.industry || '');
    button.href = url;
    button.dataset.url = url;
    button.title = `在 Edge 里打开 B 站，搜「${topic}」的从业者视频`;
    button.hidden = false;
  }

  function renderReport(report) {
    state.report = report;
    const stats = report.stats || {};
    const profile = report.profile || {};
    const sections = report.sections || [];
    const diagrams = report.diagrams || [];
    const broad = reportIsBroad(report);
    const brief = report.report_mode === 'brief';

    const checklist = $('#checklist');
    if (checklist) checklist.hidden = brief;
    const focusBtn = $('#focusBtn');
    if (focusBtn) focusBtn.hidden = brief;

    // 头部
    const title = $('#reportTitle');
    // 标题以后端算好的 display_topic 为准：归一化合理时用「心理学」，
    // 规划器跑偏（输入经济学、计划写成心理学）时仍显示用户输入的「经济学」。
    const displayTopic = report.display_topic
      || ((broad && report.plan && report.plan.industry)
        ? report.plan.industry
        : (report.industry || state.industry));
    if (title) title.textContent = displayTopic;
    const eyebrow = $('#reportEyebrow');
    if (eyebrow) {
      const year = String(stats.generated_at || '').slice(0, 4) || new Date().getFullYear();
      eyebrow.textContent = brief
        ? `一页纸决策 · ${year}`
        : (broad ? `大类职业全景 · ${year}` : `行业研究报告 · ${year}`);
    }

    const sub = $('#reportSub');
    if (sub) {
      const plan = report.plan || {};
      sub.textContent = plan.scope_note || (broad
        ? '大类方向调研 · 先把这个专业能做的职业族铺开，再落到你该主攻哪一条路'
        : '行业认知与职业资格规划 · 先用检索到的公开资料把行业讲清楚，再落到你要达到什么资格');
    }

    const meta = $('#reportMeta');
    if (meta) {
      const words = stats.words ? `${Math.round(stats.words / 1000) / 10} 万` : '—';
      const month = (value) => (value ? String(value).slice(0, 7) : '未标注');
      const coverage = typeof stats.coverage === 'number' && stats.coverage > 0
        ? `${Math.round(stats.coverage * 100)}%`
        : '—';
      meta.innerHTML = [
        ['生成时间', (stats.generated_at || '').replace(' ', ' ') || '—'],
        ['数据窗口', `${month(stats.data_from)} ~ ${month(stats.data_to)}`],
        ['来源', `${stats.sources || 0} 篇 · ${stats.domains || 0} 个站点`],
        ['篇幅', brief ? `1 页 · 约 ${words}字` : `${stats.sections || 0} 节 · 约 ${words}字`],
        ['引用覆盖', coverage],
      ].map(([key, value]) => `<div><dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('');
    }

    renderVerdict(report);
    renderClusters(report);
    renderChecklist(sections, state.outline.length ? state.outline : sections);
    renderActionPlan(report);

    // 正文
    const body = $('#reportBody');
    if (body) {
      body.innerHTML = '';

      // 画像与假设：读者必须知道这份报告是「为谁写的、替谁假设了什么」。
      // 缺了画像又不说清楚，报告里的条件句就会被误读成针对个人的建议。
      // 与下载版 assemble_report() 的四个引用区块保持一致。
      // plan 在上面的 if (sub) 块里声明过，但那个作用域不覆盖这里，需要重新取一次。
      const plan = report.plan || {};
      const PROFILE_LABELS = [
        ['stage', '当前阶段'], ['major', '专业'], ['school', '院校层次'],
        ['city', '目标城市'], ['goal', '毕业打算'], ['hours', '每周可投入'],
        ['constraints', '现实约束'],
      ];
      const filled = PROFILE_LABELS
        .filter(([key]) => profile[key])
        .map(([key, label]) => `${label}：${profile[key]}`);
      const assumptions = plan.assumptions || [];
      const profileGaps = plan.profile_gaps || [];
      if (filled.length || assumptions.length || profileGaps.length) {
        const ctx = document.createElement('div');
        ctx.className = 'report-context';
        const parts = [];
        parts.push(filled.length
          ? `<p><strong>本报告针对：</strong>${escapeHtml(filled.join('　·　'))}</p>`
          : '<p><strong>本报告针对：</strong>未提供个人情况，全部按通用口径撰写。</p>');
        if (assumptions.length) {
          parts.push('<p><strong>写作时采用的假设</strong>（如与你的实际情况不符，请重新生成）：</p><ul>' +
            assumptions.map((item) => `<li>${escapeHtml(item)}</li>`).join('') + '</ul>');
        }
        if (profileGaps.length) {
          parts.push('<p><strong>补充以下信息后，报告会更贴合你：</strong></p><ul>' +
            profileGaps.map((item) => `<li>${escapeHtml(item)}</li>`).join('') + '</ul>');
        }
        ctx.innerHTML = parts.join('');
        body.appendChild(ctx);
      }

      const reasons = [];
      if (report.topic_mismatch) {
        reasons.push('这份报告是旧版本生成的，规划阶段把调研对象换成了「专业」里的方向，' +
          '正文与你的输入不一致；请用同一个输入重新调研一次。');
      }
      if (stats.sources && stats.sources < 5) reasons.push('可用的公开来源偏少，部分结论只能给方向');
      (report.warnings || []).forEach((item) => reasons.push(item));
      if (reasons.length) {
        const warn = document.createElement('div');
        warn.className = 'report-warning';
        warn.innerHTML = '<strong>阅读前先看这几条：</strong><ul>' +
          reasons.map((item) => `<li>${escapeHtml(item)}</li>`).join('') +
          '</ul>' +
          (report.topic_mismatch
            ? '<p class="report-warning-action"><button class="btn primary sm" type="button" data-topic-retry>' +
              `用「${escapeHtml(displayTopic)}」重新调研</button></p>`
            : '') +
          '<p>带「（推断）」「传闻」的句子请当作线索，不要当结论引用。</p>';
        body.appendChild(warn);
        const retry = warn.querySelector('[data-topic-retry]');
        if (retry) {
          retry.addEventListener('click', () => {
            // 旧报告是大类方向，重跑也按大类，否则会变成岗位精确搜索
            applyMode('broad');
            startRun(displayTopic, readProfile());
          });
        }
      }
      sections.forEach((section) => {
        const el = document.createElement('section');
        const core = isCoreSection(section);
        el.className = core ? 'sec is-core' : 'sec is-support';
        el.id = `sec-${section.id}`;
        el.dataset.core = core ? '1' : '0';
        const conf = guessConfidence(section.markdown);
        el.innerHTML = `<div class="sec-head">` +
          `<span class="sec-id">${escapeHtml(section.id)}</span>` +
          `<h2>${escapeHtml(section.title)}</h2>` +
          (core ? '' : '<span class="sec-tier">补充</span>') +
          `<span class="conf" data-conf="${escapeHtml(conf.key)}">${escapeHtml(conf.label)}</span>` +
          `</div>` +
          `<div class="sec-md md">${renderMarkdown(section.markdown)}</div>` +
          (section.check ? `<p class="sec-check">✔ 验收：${escapeHtml(section.check)}</p>` : '');
        body.appendChild(el);

        // 薪酬区间图放进 A11，条形比饼图更适合比较区间
        const salary = (report.charts || {}).salary_rows || [];
        if (section.id === 'A11' && salary.length && window.LuopanCharts) {
          const host = document.createElement('div');
          host.className = 'chart-inline';
          const checkEl = el.querySelector('.sec-check');
          el.insertBefore(host, checkEl || null);
          window.LuopanCharts.rangeBars(host, {
            title: report.charts.salary_title || '不同学历的起薪区间',
            note: '区间来自报告正文；条形越长，区间越宽',
            rows: salary,
            unit: salary[0].unit || '',
          });
        }

        diagrams.filter((d) => d.after === section.id).forEach((diagram, index) => {
          const figure = document.createElement('figure');
          figure.className = 'diagram';
          figure.dataset.diagram = diagram.key || '';
          figure.innerHTML =
            `<div class="diagram-head"><span class="diagram-tag">图 ${index + 1}</span>` +
            `<h4>${escapeHtml(diagram.title || '')}</h4></div>` +
            `<div class="mermaid">${escapeHtml(diagram.mermaid || '')}</div>` +
            (diagram.caption ? `<figcaption>${escapeHtml(diagram.caption)}</figcaption>` : '');
          // 图放在本节里：折叠补充章节时，图会一起收起
          el.appendChild(figure);
        });
      });
    }

    renderDataViz(report);
    renderGaps(report);
    state.focusMode = true;
    applyFocusMode();

    renderSources(report.sources || []);
    renderToc(sections);
    setupScrollSpy();

    $('#exportBtn') && ($('#exportBtn').hidden = false);
    $('#copyBtn') && ($('#copyBtn').hidden = false);
    $('#chatFab') && ($('#chatFab').hidden = false);
    updateBiliButton(report);
    const exportHref = `/api/report/${encodeURIComponent(report.run_id)}/download`;
    [$('#exportBtn'), $('#exportBtn2')].forEach((el) => { if (el) el.href = exportHref; });

    renderMermaidIn($('#report'));
  }

  function guessConfidence(markdown) {
    const text = markdown || '';
    if (/（推断）|据从业者描述|传闻/.test(text)) return { key: 'guess', label: '含推断' };
    if (text.length < 150) return { key: 'guess', label: '资料有限' };
    return { key: 'fact', label: '较确定' };
  }

  function renderSources(sources) {
    const list = $('#sourceList');
    if (!list) return;
    list.innerHTML = sources.map((source) => (
      `<li id="src-${escapeHtml(source.id)}">` +
      `<span class="sid">${escapeHtml(source.id)}</span>` +
      `<a class="src-title" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title)}</a>` +
      `<span class="src-domain">${escapeHtml(source.domain || '')}</span>` +
      `<time>${escapeHtml(source.date || '未标注')}</time>` +
      '</li>'
    )).join('') || '<li class="src-empty">这次没有成功采纳来源。</li>';
  }

  function renderToc(sections) {
    const list = $('#tocList');
    if (!list) return;
    const items = [];
    items.push('<li><a href="#verdict">一页速览</a></li>');
    const clusters = $('#clusters');
    if (clusters && !clusters.hidden) items.push('<li><a href="#clusters">职业族</a></li>');
    if (!(state.report && state.report.report_mode === 'brief')) {
      items.push('<li><a href="#checklist">30 项验收</a></li>');
    }
    const plan = $('#actionPlan');
    if (plan && !plan.hidden) items.push('<li><a href="#actionPlan">90 天行动清单</a></li>');
    let part = '';
    const brief = state.report && state.report.report_mode === 'brief';
    (sections || []).forEach((section) => {
      if (!brief && section.part !== part) {
        part = section.part;
        items.push(`<li class="toc-part">第${part === '一' ? '一' : '二'}部分 · ${part === '一' ? '行业认知' : '资格规划'}</li>`);
      }
      const core = isCoreSection(section);
      items.push(
        `<li class="toc-item${core ? ' is-core' : ' toc-item-support'}">` +
        `<a href="#sec-${escapeHtml(section.id)}">${escapeHtml(section.id)} ${escapeHtml(section.title)}</a>` +
        '</li>'
      );
    });
    items.push('<li><a href="#sources">信息来源</a></li>');
    const gaps = $('#gaps');
    if (gaps && !gaps.hidden) items.splice(items.length - 1, 0, '<li><a href="#gaps">还没查到的数据</a></li>');
    list.innerHTML = items.join('');
  }

  let scrollObserver = null;
  function setupScrollSpy() {
    if (scrollObserver) scrollObserver.disconnect();
    const root = $('#reportScroll');
    if (!root) return;
    const links = $$('#tocList a');
    const map = new Map();
    links.forEach((link) => {
      const id = link.getAttribute('href').slice(1);
      const target = document.getElementById(id);
      if (target) map.set(target, link);
    });
    scrollObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const link = map.get(entry.target);
        if (!link) return;
        links.forEach((item) => item.classList.remove('active'));
        link.classList.add('active');
      });
    }, { root, rootMargin: '-10% 0px -70% 0px', threshold: 0 });
    map.forEach((link, target) => scrollObserver.observe(target));
  }

  async function openReport(runId) {
    try {
      setStatus('ok', '读取报告');
      const report = await fetchReport(runId);
      state.runId = runId;
      state.industry = report.industry || '';
      state.outline = (report.sections || []).map(({ id, part, title, check }) => ({ id, part, title, check }));
      renderReport(report);
      setView('report');
      if (state.history.length) renderHistory(state.history);   // 换一份报告，侧栏高亮跟着走
      loadChatHistory(runId);
      history.replaceState(null, '', `#/report/${encodeURIComponent(runId)}`);
    } catch (error) {
      toast(`读不到这份报告：${error.message}`);
    }
  }

  /* ---------------- 行业地图 ---------------- */

  function openMap(focusRunId) {
    state.mapFocus = focusRunId || '';
    openChat(false);
    // 顶栏的报告操作与追问气泡不属于地图视图
    ['#exportBtn', '#copyBtn', '#chatFab'].forEach((sel) => {
      const el = $(sel);
      if (el) el.hidden = true;
    });
    setView('map');
    history.replaceState(null, '', focusRunId
      ? `#/map/${encodeURIComponent(focusRunId)}` : '#/map');
  }

  /* ---------------- 历史报告 ---------------- */

  function loadLocalHistory() {
    try {
      const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  }

  function saveLocalHistory(list) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* 存不下就算了 */ }
  }

  // 星标真身存在服务端 reports/_meta.json；这里只是镜像，后端没启动时也能用
  function loadLocalStars() {
    try {
      const raw = JSON.parse(localStorage.getItem(STARS_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [];
    } catch { return []; }
  }

  function saveLocalStars(list) {
    try { localStorage.setItem(STARS_KEY, JSON.stringify(list)); } catch { /* 存不下就算了 */ }
  }

  // sort 是稳定排序：星标在前，星标之间仍保持原来的时间倒序
  function sortHistory(items) {
    return items.slice().sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)));
  }

  function rememberReport(report) {
    const stats = report.stats || {};
    const item = {
      run_id: report.run_id,
      industry: report.industry,
      verdict: (report.summary || {}).verdict || '',
      generated_at: stats.generated_at || '',
      sources: stats.sources || 0,
      starred: loadLocalStars().includes(report.run_id),
    };
    const list = [item, ...loadLocalHistory().filter((old) => old.run_id !== item.run_id)].slice(0, 20);
    saveLocalHistory(list.map(({ starred, ...rest }) => rest));   // 星标不写进历史，星标单独存
    state.history = sortHistory(list);
    renderHistory(state.history);
  }

  function renderHistory(items) {
    const list = $('#historyList');
    const empty = $('#historyEmpty');
    const count = $('#historyCount');
    const starCount = $('#starCount');
    if (!list) return;

    const starredTotal = items.filter((item) => item.starred).length;
    if (starCount) starCount.textContent = String(starredTotal);

    const query = state.query.trim().toLowerCase();
    let visible = state.starOnly ? items.filter((item) => item.starred) : items;
    if (query) {
      visible = visible.filter((item) => (
        `${item.industry || ''} ${item.verdict || ''}`.toLowerCase().includes(query)
      ));
    }

    if (count) count.textContent = String(visible.length);
    if (empty) {
      empty.hidden = visible.length > 0;
      if (query) empty.textContent = `没有匹配「${state.query.trim()}」的报告。`;
      else if (state.starOnly && items.length) empty.textContent = '还没有标星的行业。点报告右侧的星标，把感兴趣的重点标出来。';
      else empty.textContent = '还没有报告。输入一个行业开始第一份调研。';
    }

    list.innerHTML = visible.map((item) => {
      const starred = Boolean(item.starred);
      const active = Boolean(state.runId) && state.runId === item.run_id;
      const starLabel = starred ? '取消标星' : '标星';
      return (
        `<li class="history-row${starred ? ' is-starred' : ''}${active ? ' is-active' : ''}" data-run="${escapeHtml(item.run_id)}">` +
        `<a class="history-item" href="#/report/${encodeURIComponent(item.run_id)}" data-run="${escapeHtml(item.run_id)}">` +
        `<strong>${escapeHtml(item.industry || '未命名')}</strong>` +
        `<em>${escapeHtml(item.verdict || '')}</em>` +
        `<span class="history-meta">${escapeHtml(shortDate(item.generated_at))} · ${item.sources || 0} 个来源</span>` +
        '</a>' +
        '<div class="history-tools">' +
        `<button class="h-tool h-locate" type="button" data-act="locate" aria-label="在行业地图中定位" title="在行业地图里看看这个职业">${ICON_LOCATE}</button>` +
        `<button class="h-tool h-star" type="button" data-act="star" aria-pressed="${starred}" aria-label="${starLabel}" title="${starred ? '取消标星' : '标星：置顶并重点标注'}">${ICON_STAR}</button>` +
        `<button class="h-tool h-del" type="button" data-act="delete" aria-label="删除这份报告" title="删除这份报告">${ICON_TRASH}</button>` +
        '</div></li>'
      );
    }).join('');
  }

  async function refreshHistory() {
    const local = loadLocalHistory();
    const localStars = new Set(loadLocalStars());
    let items;
    try {
      const response = await fetch(API_REPORTS, { cache: 'no-store' });
      if (!response.ok) throw new Error('bad');
      const data = await response.json();
      const server = (data.items || []).map((item) => ({
        run_id: item.run_id,
        industry: item.industry,
        verdict: item.summary || '',
        generated_at: (item.stats || {}).generated_at || '',
        sources: (item.stats || {}).sources || 0,
        starred: Boolean(item.starred) || localStars.has(item.run_id),
      }));
      // 服务端是权威，顺手把本地镜像对齐
      const merged = [...server];
      local.forEach((item) => {
        if (!merged.some((entry) => entry.run_id === item.run_id)) {
          merged.push({ ...item, starred: localStars.has(item.run_id) });
        }
      });
      saveLocalStars(merged.filter((item) => item.starred).map((item) => item.run_id));
      items = merged.slice(0, 20);
    } catch {
      items = local.map((item) => ({ ...item, starred: localStars.has(item.run_id) }));
    }
    state.history = sortHistory(items);
    renderHistory(state.history);
  }

  /* ---- 标星 ---- */

  async function toggleStar(runId) {
    const item = state.history.find((entry) => entry.run_id === runId);
    if (!item) return;
    const next = !item.starred;

    // 先本地生效，界面立刻有反馈
    item.starred = next;
    const stars = new Set(loadLocalStars());
    if (next) stars.add(runId); else stars.delete(runId);
    saveLocalStars([...stars]);
    state.history = sortHistory(state.history);
    renderHistory(state.history);

    try {
      const response = await fetch(`/api/report/${encodeURIComponent(runId)}/star`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starred: next }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(new Error(data.detail || `HTTP ${response.status}`), {
          fromServer: true,
          stale: response.status === 405,   // 旧版本后端没有这个接口
        });
      }
      toast(next ? '已标星，会置顶显示' : '已取消标星');
    } catch (error) {
      if (error && error.fromServer) {
        // 服务端在但没存上：回滚，别让界面骗人
        item.starred = !next;
        const rollback = new Set(loadLocalStars());
        if (next) rollback.delete(runId); else rollback.add(runId);
        saveLocalStars([...rollback]);
        state.history = sortHistory(state.history);
        renderHistory(state.history);
        toast(error.stale
          ? '服务还是旧版本，标星接口不存在：关掉服务窗口，重新启动一次'
          : `标星没存上：${error.message}`, error.stale ? 6000 : 2800);
      } else {
        toast('后端没连上，标星只保存在这台浏览器里');
      }
    }
  }

  /* ---- 删除 ---- */

  function dropLocalReport(runId) {
    saveLocalHistory(loadLocalHistory().filter((item) => item.run_id !== runId));
    saveLocalStars(loadLocalStars().filter((id) => id !== runId));
    state.history = state.history.filter((item) => item.run_id !== runId);
    renderHistory(state.history);
  }

  function leaveReportView() {
    state.runId = '';
    state.report = null;
    openChat(false);
    ['#exportBtn', '#copyBtn', '#chatFab'].forEach((sel) => {
      const el = $(sel);
      if (el) el.hidden = true;
    });
    history.replaceState(null, '', location.pathname);
    setView('home');
  }

  function askDelete(runId) {
    const item = state.history.find((entry) => entry.run_id === runId);
    const name = item && item.industry ? item.industry : '这份报告';
    openConfirm({
      title: '删除这份报告？',
      text: `「${name}」会从「我的报告」里移除，报告文件移入 reports/_trash 文件夹，需要时还能手动找回。`,
      ok: '删除',
      onOk: () => deleteReport(runId),
    });
  }

  async function deleteReport(runId) {
    try {
      const response = await fetch(`/api/report/${encodeURIComponent(runId)}`, { method: 'DELETE' });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(new Error(data.detail || `HTTP ${response.status}`), {
          fromServer: true,
          stale: response.status === 405,   // 旧版本后端没有这个接口
        });
      }
      dropLocalReport(runId);
      if (window.CareerMap) window.CareerMap.invalidate();
      if (state.runId === runId) leaveReportView();
      toast('已删除，文件在 reports/_trash 里，需要时还能找回');
    } catch (error) {
      if (error && error.fromServer) {
        toast(error.stale
          ? '服务还是旧版本，删除接口不存在：关掉服务窗口，重新启动一次'
          : `删除失败：${error.message}`, error.stale ? 6000 : 2800);
        return;
      }
      // 后端没连上：只能清掉这台浏览器的记录
      dropLocalReport(runId);
      if (state.runId === runId) leaveReportView();
      toast('后端没连上，只从这台浏览器的记录里移除了；启动服务后再删一次才会删掉文件');
    }
  }

  /* ---- 确认弹窗 ---- */

  let confirmAction = null;

  function openConfirm({ title, text, ok, onOk }) {
    const modal = $('#confirmModal');
    if (!modal) { if (window.confirm(text)) onOk(); return; }
    const titleEl = $('#confirmTitle');
    const textEl = $('#confirmText');
    const okBtn = $('#confirmOk');
    if (titleEl) titleEl.textContent = title || '确认';
    if (textEl) textEl.textContent = text || '';
    if (okBtn) okBtn.textContent = ok || '确定';
    confirmAction = onOk;
    modal.hidden = false;
    if (okBtn) okBtn.focus();
  }

  function closeConfirm() {
    const modal = $('#confirmModal');
    if (modal) modal.hidden = true;
    confirmAction = null;
  }

  /* ---------------- 追问 ---------------- */

  function openChat(open) {
    state.chatOpen = open;
    const panel = $('#chat');
    const fab = $('#chatFab');
    if (panel) panel.hidden = !open;
    // 通用模式下 FAB 永远可用；报告模式仍然要有一份报告才显示。
    if (fab) fab.hidden = open || (!state.chatGeneral && !state.report);
    if (open) {
      const input = $('#chatInput');
      if (input) setTimeout(() => input.focus(), 60);
    }
  }

  // 切换聊天面板的文案：通用对话与报告追问的提示完全不同。
  function applyChatMode() {
    const general = state.chatGeneral;
    const title = $('#chatTitle');
    const context = $('#chatContext');
    const input = $('#chatInput');
    const fabText = $('#chatFabText');
    const clear = $('#chatClear');
    const suggest = $('#chatSuggest');
    if (title) title.textContent = general ? '通用对话' : '继续追问';
    if (context) {
      context.textContent = general
        ? '不绑定报告，什么都可以问'
        : '基于这份报告与已收集的来源';
    }
    if (input) input.placeholder = general ? '问任何问题…' : '继续问这份报告…';
    if (fabText) fabText.textContent = general ? '通用对话' : '继续追问';
    if (clear) clear.hidden = !general;
    if (suggest) {
      const items = general
        ? ['天空为什么是蓝色的？', '帮我写一段正则匹配手机号', '解释一下什么是机会成本']
        : ['我只能做一件事，应该做什么？', '帮我排未来 90 天的计划', '哪些证书是真有用的？'];
      suggest.innerHTML = items
        .map((item) => `<button type="button">${escapeHtml(item)}</button>`)
        .join('');
      $$('#chatSuggest button').forEach((button) => {
        button.addEventListener('click', () => sendChat(button.textContent));
      });
    }
  }

  async function openGeneralChat() {
    state.chatGeneral = true;
    applyChatMode();
    const log = $('#chatLog');
    if (log) log.innerHTML = '';
    try {
      const response = await fetch(API_GENERAL_CHAT, { cache: 'no-store' });
      if (response.ok) {
        const data = await response.json();
        (data.items || []).forEach((item) => {
          const content = String(item.content || '');
          if (!content) return;
          const meta = String(item.ts || '').slice(11, 16);
          if (item.role === 'bot') {
            appendChat('bot', renderMarkdown(content), meta);
            appendEvidence(item.evidence || []);
          } else {
            appendChat('user', escapeHtml(content), meta);
          }
        });
      }
    } catch { /* 读不到就当没聊过 */ }
    if (log && !log.children.length) {
      appendChat('bot', renderMarkdown(
        '这里是**通用对话**，不绑定任何报告。你可以问任何问题——' +
        '学科知识、编程、生活常识、职场困惑、时事，或者只是想聊聊。\n\n' +
        '需要针对某个行业做系统调研时，用左边的「新的行业调研」。'
      ), '');
    }
    openChat(true);
  }

  async function clearGeneralChat() {
    try {
      await fetch(API_GENERAL_CHAT, { method: 'DELETE' });
    } catch { /* 删不掉也照样清空界面 */ }
    const log = $('#chatLog');
    if (log) log.innerHTML = '';
    appendChat('bot', renderMarkdown('对话已清空。'), '');
  }

  function appendChat(role, html, meta) {
    const log = $('#chatLog');
    if (!log) return null;
    const wrap = document.createElement('div');
    wrap.className = `msg ${role}`;
    wrap.innerHTML = `${role === 'bot' ? '<div class="msg-body md">' : '<div class="msg-body">'}${html}</div>` +
      (meta ? `<span class="msg-meta">${escapeHtml(meta)}</span>` : '');
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
    return wrap;
  }

  function appendTyping() {
    const log = $('#chatLog');
    if (!log) return;
    const wrap = document.createElement('div');
    wrap.className = 'msg bot';
    wrap.id = 'chatTyping';
    wrap.innerHTML = '<div class="msg-body"><span class="dots"><i></i><i></i><i></i></span></div>';
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  async function sendChat(text) {
    const message = (text || '').trim();
    // 通用模式不需要报告；报告模式必须有 runId。
    if (!message || (!state.chatGeneral && !state.runId)) return;
    appendChat('user', escapeHtml(message), fmtClock().slice(0, 5));
    const input = $('#chatInput');
    if (input) { input.value = ''; input.disabled = true; }
    const send = $('#chatSend');
    if (send) send.disabled = true;
    appendTyping();

    try {
      const response = await fetch(API_CHAT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          state.chatGeneral
            ? { general: true, message }
            : { run_id: state.runId, message }
        ),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
      const typing = $('#chatTyping');
      if (typing) typing.remove();
      appendChat('bot', renderMarkdown(data.reply || '（没有收到内容）'), fmtClock().slice(0, 5));
      appendEvidence(data.evidence || []);
    } catch (error) {
      const typing = $('#chatTyping');
      if (typing) typing.remove();
      appendChat('bot', `<p class="chat-error">追问失败：${escapeHtml(error.message)}</p>`);
    } finally {
      if (input) { input.disabled = false; input.focus(); }
      if (send) send.disabled = false;
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindEvents() {
    const form = $('#launchForm');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const input = $('#industryInput');
        const industry = (input ? input.value : '').trim();
        if (!industry && currentMode() === 'precise') {
          toast('先写一个行业或岗位');
          if (input) input.focus();
          return;
        }
        startRun(industry, readProfile());
      });
    }

    $$('#modeSwitch .mode-option').forEach((button) => {
      button.addEventListener('click', () => {
        applyMode(button.dataset.mode);
        const input = $('#industryInput');
        if (input) input.focus();
      });
    });

    // 两组示例（精确 / 大类）共用一套点击逻辑：点了只填进输入框，不自动开始。
    $$('.examples .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const box = chip.closest('.examples');
        if (box && box.dataset.mode && box.dataset.mode !== currentMode()) {
          applyMode(box.dataset.mode);
        }
        const input = $('#industryInput');
        if (input) input.value = chip.dataset.industry || chip.textContent.trim();
        if (input) input.focus();
      });
    });

    const newRun = $('#newRunBtn');
    if (newRun) newRun.addEventListener('click', () => {
      setView('home');
      history.replaceState(null, '', location.pathname);
    });

    const mapBtn = $('#mapBtn');
    if (mapBtn) mapBtn.addEventListener('click', () => openMap());

    // 顶栏常驻入口：窄屏时左栏会收成抽屉，这个按钮不受影响
    const mapTopBtn = $('#mapTopBtn');
    if (mapTopBtn) mapTopBtn.addEventListener('click', () => openMap());

    const stop = $('#stopBtn');
    if (stop) stop.addEventListener('click', () => {
      if (state.controller) state.controller.abort();
    });

    const copy = $('#copyBtn');
    if (copy) copy.addEventListener('click', async () => {
      const text = state.report && state.report.report_markdown;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        toast('全文已复制到剪贴板');
      } catch {
        toast('浏览器不允许复制，请用「导出 Markdown」');
      }
    });

    const print = $('#printBtn');
    if (print) print.addEventListener('click', () => window.print());

    // 「搜 B 站」：优先让后端在 Edge 里打开（用户要的就是 Edge，而不是默认浏览器）；
    // 后端没开或不是本机时退回浏览器自己开，保证这个按钮在哪都能用。
    const bili = $('#biliBtn');
    if (bili) {
      bili.addEventListener('click', async (event) => {
        // 按住 Ctrl/Cmd/Shift 时交给浏览器按新标签页打开，不拦截
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        const url = bili.dataset.url || bili.href;
        const report = state.report || {};
        let fallbackReason = '';
        try {
          const response = await fetch(API_BILI, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              run_id: state.runId || '',
              industry: report.industry || state.industry || '',
              search_mode: report.search_mode || currentMode(),
            }),
          });
          const data = await response.json().catch(() => ({}));
          if (response.ok && data.opened) {
            toast(data.browser === 'edge'
              ? `已在 Edge 里搜「${data.keyword || ''}」`
              : `已在默认浏览器里搜「${data.keyword || ''}」`, 3600);
            return;
          }
          if (data.throttled) {
            toast('刚打开过一次，等一两秒再点');
            return;
          }
          fallbackReason = response.status === 403
            ? '服务不在本机，已用你的浏览器打开'
            : '没能唤起 Edge，已用你的浏览器打开';
        } catch {
          fallbackReason = '后端没连上，已用你的浏览器打开';
        }
        // 注意：window.open(..., 'noopener') 一定返回 null，会让下面的兜底
        // 误判成「被拦截了」而把当前页也跳走。先开标签页，再手动切断 opener。
        const win = window.open(url, '_blank');
        if (win) {
          try { win.opener = null; } catch { /* 跨域后拿不到，忽略 */ }
        } else {
          location.assign(url);
        }
        if (fallbackReason) toast(fallbackReason, 3600);
      });
    }

    const focusBtn = $('#focusBtn');
    if (focusBtn) focusBtn.addEventListener('click', () => {
      state.focusMode = !state.focusMode;
      applyFocusMode();
      const scroll = $('#reportScroll');
      if (!state.focusMode && scroll) scroll.scrollTop = Math.min(scroll.scrollTop, 120);
    });

    // 焦点模式下补充章节的目录项是隐藏的；万一通过其它方式点到了，先展开再跳
    const tocList = $('#tocList');
    if (tocList) tocList.addEventListener('click', (event) => {
      const link = event.target.closest('a');
      if (!link) return;
      const item = link.closest('.toc-item-support');
      if (item && state.focusMode) {
        state.focusMode = false;
        applyFocusMode();
      }
    });

    const rail = $('#railToggle');
    if (rail) rail.addEventListener('click', () => document.body.classList.toggle('rail-open'));

    // 历史列表用事件委托：列表会被反复重绘，只在容器上绑一次
    const historyList = $('#historyList');
    if (historyList) {
      historyList.addEventListener('click', (event) => {
        const tool = event.target.closest('[data-act]');
        if (tool) {
          const row = tool.closest('[data-run]');
          if (!row) return;
          if (tool.dataset.act === 'star') toggleStar(row.dataset.run);
          else if (tool.dataset.act === 'locate') openMap(row.dataset.run);
          else if (tool.dataset.act === 'delete') askDelete(row.dataset.run);
          return;
        }
        const link = event.target.closest('.history-item');
        if (!link) return;
        event.preventDefault();
        openReport(link.dataset.run);
      });
    }

    const starFilter = $('#starFilter');
    if (starFilter) {
      starFilter.addEventListener('click', () => {
        state.starOnly = !state.starOnly;
        starFilter.setAttribute('aria-pressed', String(state.starOnly));
        renderHistory(state.history);
      });
    }

    const historySearch = $('#historySearch');
    if (historySearch) {
      historySearch.addEventListener('input', () => {
        state.query = historySearch.value || '';
        renderHistory(state.history);
      });
    }

    // 行动清单：勾选状态按 run_id 记在本地
    const actionList = $('#actionList');
    if (actionList) {
      actionList.addEventListener('change', (event) => {
        const box = event.target.closest('input[type="checkbox"]');
        if (!box || !state.runId) return;
        const all = loadActionState();
        const done = { ...(all[state.runId] || {}) };
        if (box.checked) done[box.dataset.index] = true;
        else delete done[box.dataset.index];
        all[state.runId] = done;
        saveActionState(all);
        const item = box.closest('.action-item');
        if (item) item.classList.toggle('is-done', box.checked);
        updateActionProgress();
      });
    }

    const actionReset = $('#actionReset');
    if (actionReset) {
      actionReset.addEventListener('click', () => {
        if (!state.runId) return;
        const all = loadActionState();
        delete all[state.runId];
        saveActionState(all);
        $$('#actionList input[type="checkbox"]').forEach((box) => {
          box.checked = false;
          const item = box.closest('.action-item');
          if (item) item.classList.remove('is-done');
        });
        updateActionProgress();
        toast('已清空这份清单的勾选');
      });
    }

    const confirmModal = $('#confirmModal');
    if (confirmModal) {
      confirmModal.addEventListener('click', (event) => {
        if (event.target === confirmModal) closeConfirm();   // 点遮罩关闭
      });
    }
    const confirmCancel = $('#confirmCancel');
    if (confirmCancel) confirmCancel.addEventListener('click', closeConfirm);
    const confirmOk = $('#confirmOk');
    if (confirmOk) {
      confirmOk.addEventListener('click', () => {
        const action = confirmAction;
        closeConfirm();
        if (action) action();
      });
    }
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && confirmAction) closeConfirm();
    });

    const chatClose = $('#chatClose');
    if (chatClose) chatClose.addEventListener('click', () => openChat(false));
    const chatFab = $('#chatFab');
    if (chatFab) {
      chatFab.addEventListener('click', () => {
        // 通用模式下点 FAB 直接恢复通用会话；报告模式下沿用当前报告。
        if (state.chatGeneral && !state.report) openGeneralChat();
        else openChat(true);
      });
    }
    const generalBtn = $('#generalChatBtn');
    if (generalBtn) {
      generalBtn.addEventListener('click', () => {
        // 通用对话是独立入口：离开报告视图，避免误以为在追问报告。
        setView('home');
        openGeneralChat();
      });
    }
    const chatClear = $('#chatClear');
    if (chatClear) chatClear.addEventListener('click', () => clearGeneralChat());

    const chatForm = $('#chatForm');
    if (chatForm) chatForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const input = $('#chatInput');
      sendChat(input ? input.value : '');
    });

    $$('#chatSuggest button').forEach((button) => {
      button.addEventListener('click', () => sendChat(button.textContent));
    });

    window.addEventListener('hashchange', () => {
      const mapMatch = location.hash.match(/^#\/map(?:\/(.+))?$/);
      if (mapMatch) {
        openMap(mapMatch[1] ? decodeURIComponent(mapMatch[1]) : '');
        return;
      }
      const match = location.hash.match(/^#\/report\/(.+)$/);
      if (match) openReport(decodeURIComponent(match[1]));
    });
  }

  async function ping(silent = false) {
    try {
      const response = await fetch(API_HEALTH, { cache: 'no-store' });
      if (!response.ok) throw new Error('bad');
      const data = await response.json();
      state.backendOnline = true;
      setStatus(data.key_loaded ? 'ok' : 'bad', data.key_loaded ? '已连接' : '缺少 key');
      if (!data.key_loaded) toast('后端没有读到 DEEPSEEK_API_KEY，请检查 搭建agent/.env');
      return true;
    } catch {
      const wasOnline = state.backendOnline;
      state.backendOnline = false;
      setStatus('bad', '后端未启动');
      if (!silent) toast('后端没启动：在 搭建agent 目录运行 python web/api.py', 5000);
      else if (wasOnline) toast('后端连接断开了：启动窗口是不是被关掉了？', 5000);
      return false;
    }
  }

  let healthTimer = null;
  function startHealthWatch() {
    clearInterval(healthTimer);
    healthTimer = setInterval(() => {
      if (document.visibilityState === 'visible') ping(true);
    }, 20000);
  }

  /* ---------------- 启动 ---------------- */

  function boot() {
    if (DEMO) {
      const rail = $('#railToggle');
      if (rail) rail.addEventListener('click', () => document.body.classList.toggle('rail-open'));
      return;
    }
    // 清掉设计稿里的示例历史，避免真实数据到达前闪一下假报告
    const historyList = $('#historyList');
    if (historyList) historyList.innerHTML = '';
    restoreProfile();
    restoreMode();
    watchProfileInputs();
    bindUpload();
    bindEvents();
    ping();
    startHealthWatch();
    refreshHistory();
    setView('home');

    // 可分享的深链：/?q=高校专职辅导员 预填，加上 &run=1 直接开始
    const params = new URLSearchParams(location.search);
    const preset = (params.get('q') || '').trim();
    if (preset) {
      const input = $('#industryInput');
      if (input) input.value = preset;
      if (params.get('run') === '1') {
        history.replaceState(null, '', location.pathname);
        startRun(preset, readProfile());
        return;
      }
    }

    const mapMatch = location.hash.match(/^#\/map(?:\/(.+))?$/);
    if (mapMatch) {
      openMap(mapMatch[1] ? decodeURIComponent(mapMatch[1]) : '');
      return;
    }
    const match = location.hash.match(/^#\/report\/(.+)$/);
    if (match) openReport(decodeURIComponent(match[1]));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
