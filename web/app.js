/* ============================================================
   期末同行 · 网页版交互
   这一层只做三件事：把话发出去、把回复显示出来、处理报错。
   它不知道 .env 里有什么，也不可能拿到 API key。
   ============================================================ */

(() => {
  'use strict';

  const API = '/api/chat';
  const RESET_API = '/api/reset';
  const SID_KEY = 'qmtx_session_id';
  const LOG_KEY = 'qmtx_transcript';

  const chatEl = document.getElementById('chat');
  const welcomeEl = document.getElementById('welcome');
  const form = document.getElementById('composer');
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const resetBtn = document.getElementById('resetBtn');
  const statusEl = document.getElementById('status');
  const toastEl = document.getElementById('toast');

  // 会话 id 存在 sessionStorage：同一标签页刷新还在，关掉标签页就没了
  let sessionId = sessionStorage.getItem(SID_KEY);
  if (!sessionId) {
    sessionId = (crypto.randomUUID ? crypto.randomUUID() : 's-' + Date.now() + '-' + Math.random().toString(16).slice(2));
    sessionStorage.setItem(SID_KEY, sessionId);
  }

  let busy = false;
  let transcript = loadTranscript();

  /* ---------------- 小工具 ---------------- */

  function loadTranscript() {
    try {
      const raw = sessionStorage.getItem(LOG_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveTranscript() {
    try {
      sessionStorage.setItem(LOG_KEY, JSON.stringify(transcript.slice(-80)));
    } catch { /* 存不下就算了，不影响对话 */ }
  }

  function toast(text, ms = 2600) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  function setStatus(state, text) {
    statusEl.classList.remove('ok', 'bad');
    if (state) statusEl.classList.add(state);
    statusEl.querySelector('em').textContent = text;
  }

  function scrollToEnd() {
    chatEl.scrollTop = chatEl.scrollHeight;
  }

  function hideWelcome() {
    if (welcomeEl && welcomeEl.parentNode) welcomeEl.remove();
  }

  // 模型回复常带 Markdown（加粗、分隔线、代码块）。
  // 先整体转义，再只放行几个已知标签，所以不会有 XSS。
  function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function formatText(raw) {
    let html = escapeHtml(raw || '');
    html = html.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, (m, code) =>
      '<pre>' + code.replace(/\n$/, '') + '</pre>');
    html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/^\s*(?:-{3,}|\*{3,})\s*$/gm, '<hr>');
    // <hr> 是块级元素，前后保留的换行会在气泡里多出空白，收掉
    html = html.replace(/\n*(?:<hr>)\n*/g, '<hr>');
    html = html.replace(/^#{2,4}\s+(.+)$/gm, '<span class="h">$1</span>');
    return html;
  }

  function badgeFor(route, routeLabel) {
    const map = {
      study: 'badge-study',
      support: 'badge-support',
      safety: 'badge-safety',
      crisis: 'badge-crisis',
    };
    const span = document.createElement('span');
    span.className = 'badge ' + (map[route] || 'badge-study');
    span.textContent = routeLabel || '学习';
    return span;
  }

  /* ---------------- 渲染 ---------------- */

  function renderRow(item) {
    const row = document.createElement('div');
    row.className = 'row ' + (item.role === 'user' ? 'user' : 'bot');

    if (item.role === 'user') {
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.textContent = item.text;
      row.appendChild(bubble);
      return row;
    }

    if (item.route === 'crisis') row.classList.add('is-crisis');
    if (item.route === 'safety') row.classList.add('is-safety');
    if (item.route === 'error') row.classList.add('is-error');

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = '同';

    const stack = document.createElement('div');
    stack.className = 'stack';

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.appendChild(badgeFor(item.route, item.routeLabel));
    if (item.labels && item.labels.length) {
      const tags = document.createElement('span');
      tags.className = 'tags';
      tags.textContent = item.labels.join(' · ');
      meta.appendChild(tags);
    }
    stack.appendChild(meta);

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    // 只有机器人回复走 Markdown；用户输入一律纯文本
    bubble.innerHTML = formatText(item.text);
    stack.appendChild(bubble);

    row.appendChild(avatar);
    row.appendChild(stack);
    return row;
  }

  function pushRow(item) {
    hideWelcome();
    chatEl.appendChild(renderRow(item));
    scrollToEnd();
  }

  function showTyping() {
    const row = document.createElement('div');
    row.className = 'row bot';
    row.id = 'typing-row';
    row.innerHTML =
      '<div class="avatar">同</div>' +
      '<div class="stack"><div class="meta"><span class="badge badge-study">正在想</span></div>' +
      '<div class="bubble"><span class="typing"><span></span><span></span><span></span></span></div></div>';
    hideWelcome();
    chatEl.appendChild(row);
    scrollToEnd();
    return row;
  }

  function removeTyping() {
    const row = document.getElementById('typing-row');
    if (row) row.remove();
  }

  /* ---------------- 发送 ---------------- */

  async function send(text) {
    if (busy) { toast('上一条还在生成，稍等一下'); return; }
    const message = text.trim();
    if (!message) return;

    busy = true;
    sendBtn.disabled = true;
    input.value = '';
    resizeInput();

    transcript.push({ role: 'user', text: message });
    saveTranscript();
    pushRow({ role: 'user', text: message });

    showTyping();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);

    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, session_id: sessionId }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      removeTyping();

      if (!res.ok) {
        const detail = data.error || data.detail || `HTTP ${res.status}`;
        throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
      }

      const item = {
        role: 'bot',
        text: data.reply || '（没有收到内容）',
        route: data.route || 'study',
        routeLabel: data.route_label || '学习',
        labels: data.labels || [],
      };
      transcript.push(item);
      saveTranscript();
      pushRow(item);
      setStatus('ok', '已连接');

      if (item.route === 'crisis') {
        toast('已显示安全指引：请优先联系现实中的人与急救电话', 5000);
      }
    } catch (error) {
      removeTyping();
      const aborted = error.name === 'AbortError';
      const msg = aborted
        ? '等了 2 分钟还没回应，可能网络太慢或模型服务忙。可以再发一次。'
        : `连不上后端：${error.message}。检查一下 python web/api.py 是否还在运行。`;
      pushRow({ role: 'bot', text: msg, route: 'error', routeLabel: '出错了' });
      setStatus('bad', '连接异常');
    } finally {
      clearTimeout(timer);
      busy = false;
      sendBtn.disabled = false;
      input.focus();
    }
  }

  /* ---------------- 输入框 ---------------- */

  function resizeInput() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
  }

  input.addEventListener('input', resizeInput);

  input.addEventListener('keydown', (event) => {
    // Enter 发送，Shift + Enter 换行；输入法组字时不拦截
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send(input.value);
  });

  /* ---------------- 快捷提问 ---------------- */

  document.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    send(chip.dataset.fill || chip.textContent);
  });

  /* ---------------- 重新开始 ---------------- */

  resetBtn.addEventListener('click', async () => {
    if (busy) { toast('等这一条回复结束再重开'); return; }
    try {
      await fetch(RESET_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '', session_id: sessionId }),
      });
    } catch { /* 后端不通也算清空本地 */ }

    transcript = [];
    saveTranscript();
    chatEl.querySelectorAll('.row').forEach((row) => row.remove());
    chatEl.appendChild(welcomeEl);
    chatEl.scrollTop = 0;
    input.value = '';
    resizeInput();
    input.focus();
    toast('已清空上下文，可以重新开始');
  });

  /* ---------------- 启动：恢复上次记录 + 探活 ---------------- */

  function restore() {
    if (!transcript.length) return;
    transcript.forEach((item) => chatEl.appendChild(renderRow(item)));
    scrollToEnd();
  }

  async function ping() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) throw new Error('bad status');
      const data = await res.json();
      setStatus(data.key_loaded ? 'ok' : 'bad', data.key_loaded ? '已连接' : '缺少 key');
      if (!data.key_loaded) toast('后端没读到 DEEPSEEK_API_KEY，请检查 .env');
    } catch {
      setStatus('bad', '后端未启动');
      toast('后端没启动：先在项目目录运行 python web/api.py');
    }
  }

  restore();
  ping();
  resizeInput();
  input.focus();
})();
