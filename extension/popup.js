/* 由 scripts/build.mjs 生成，请勿手改：修改 extension/src 或 extension/styles 后运行 npm run build。 */
/* popup.js ← src/settings-store.js + src/popup.js */
/**
 * AI Studio Plus - Feature Settings Store & DOM Gate Controller
 * ISOLATED 世界与 Popup 弹窗共用：
 *   1. 统一维护所有功能模块的开关默认值与 chrome.storage.local 持久化；
 *   2. 在内容脚本中通过 html[data-aip-feat-*="1"] 实时门控 CSS 规则，并通过 localStorage 布尔镜像消除 document_start 闪烁；
 *   3. 监听 chrome.storage.onChanged 实现弹窗切换开关后的零刷新即时启停与彻底卸载。
 */
globalThis.AIPSettings = (() => {
  const STORAGE_KEY = 'aip_settings_v1';
  const CACHE_KEY = 'aistudio-plus:feat-cache:v1';
  const VALID_LOCALES = new Set(['auto', 'zh', 'en']);
  const DEFAULTS = Object.freeze({
    enabled: true,
    locale: 'auto',
    sidebar: true,
    navCollapse: true,
    runSettingsPeek: true,
    generationGuard: true,
    bubbles: true,
    turnActions: true,
    performance: true
  });
  const DOM_FLAGS = Object.freeze({
    sidebar: 'data-aip-feat-sidebar',
    navCollapse: 'data-aip-feat-nav-collapse',
    runSettingsPeek: 'data-aip-feat-run-peek',
    bubbles: 'data-aip-feat-bubbles',
    turnActions: 'data-aip-feat-turn-actions',
    performance: 'data-aip-feat-perf'
  });
  const KEYS = Object.keys(DEFAULTS);

  const listeners = new Set();
  let current = Object.assign({}, DEFAULTS);
  let initialized = false;
  let hydrated = false;
  let storageListenerBound = false;
  let rev = 0;
  let lastWriteOk = true;

  function normalize(raw) {
    const out = Object.assign({}, DEFAULTS);
    if (!raw || typeof raw !== 'object') return out;
    for (const key of KEYS) {
      if (key === 'locale') {
        if (typeof raw.locale === 'string' && VALID_LOCALES.has(raw.locale)) out.locale = raw.locale;
      } else if (typeof raw[key] === 'boolean') {
        out[key] = raw[key];
      }
    }
    return out;
  }

  function resolveLocale(state = current) {
    if (state.locale === 'zh' || state.locale === 'en') return state.locale;
    try { return String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'; }
    catch (_) { return 'en'; }
  }

  function sameState(a, b) {
    return KEYS.every(k => a[k] === b[k]);
  }

  function isContentContext() {
    try {
      return typeof location !== 'undefined' && /^(https?|file):$/.test(location.protocol);
    } catch (_) { return false; }
  }

  function writeLocalCache(state) {
    if (!isContentContext()) return;
    try { globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(state)); } catch (_) {}
  }

  function applyDomFlags(state) {
    if (!isContentContext() || typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    root.setAttribute('data-aip-master', state.enabled ? '1' : '0');
    for (const [key, attr] of Object.entries(DOM_FLAGS)) {
      root.setAttribute(attr, state.enabled && state[key] ? '1' : '0');
    }
  }

  function notify() {
    const snap = Object.assign({}, current);
    listeners.forEach(fn => { try { fn(snap); } catch (_) {} });
  }

  function commit(next, persistCache = true) {
    const normalized = normalize(next);
    const changed = !sameState(current, normalized);
    rev += 1;
    current = normalized;
    if (persistCache) writeLocalCache(current);
    applyDomFlags(current);
    if (changed) notify();
    return Object.assign({}, current);
  }

  function storageLocal() {
    return globalThis.chrome?.storage?.local || null;
  }

  function readStorage() {
    const area = storageLocal();
    if (!area || typeof area.get !== 'function') return Promise.resolve(null);
    return new Promise(resolve => {
      try {
        const ret = area.get(STORAGE_KEY, res => {
          resolve(globalThis.chrome?.runtime?.lastError ? null : (res && res[STORAGE_KEY]) || null);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(res => resolve((res && res[STORAGE_KEY]) || null), () => resolve(null));
        }
      } catch (_) { resolve(null); }
    });
  }

  function writeStorage(state) {
    const area = storageLocal();
    if (!area || typeof area.set !== 'function') return Promise.resolve(false);
    return new Promise(resolve => {
      try {
        const payload = { [STORAGE_KEY]: state };
        const ret = area.set(payload, () => resolve(!globalThis.chrome?.runtime?.lastError));
        if (ret && typeof ret.then === 'function') ret.then(() => resolve(true), () => resolve(false));
      } catch (_) { resolve(false); }
    });
  }

  function bindStorageChanges() {
    if (storageListenerBound) return;
    const onChanged = globalThis.chrome?.storage?.onChanged;
    if (!onChanged || typeof onChanged.addListener !== 'function') return;
    storageListenerBound = true;
    onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes || !changes[STORAGE_KEY]) return;
      commit(changes[STORAGE_KEY].newValue || DEFAULTS, true);
    });
  }

  function init() {
    if (!initialized) {
      initialized = true;
      bindStorageChanges();
      if (!storageLocal()) {
        hydrated = true;
        applyDomFlags(current);
        return Promise.resolve(Object.assign({}, current));
      }
    }
    const startRev = rev;
    return readStorage().then(stored => {
      hydrated = true;
      if (rev === startRev) {
        if (stored) commit(stored, true);
        else { writeLocalCache(current); applyDomFlags(current); }
      }
      return Object.assign({}, current);
    });
  }

  async function update(patch) {
    const prev = Object.assign({}, current);
    const next = normalize(Object.assign({}, current, patch || null));
    commit(next, true);
    const ok = await writeStorage(next);
    lastWriteOk = ok;
    if (!ok) commit(prev, true);
    return Object.assign({}, current);
  }

  function reset() {
    return update(DEFAULTS);
  }

  function get() {
    return Object.assign({}, current);
  }

  function isEnabled(key) {
    if (!current.enabled) return false;
    return key === 'enabled' ? true : !!current[key];
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    STORAGE_KEY, CACHE_KEY, DEFAULTS, DOM_FLAGS, init, get, isEnabled, resolveLocale, update, reset, subscribe, applyDomFlags,
    isHydrated: () => hydrated,
    wasWriteOk: () => lastWriteOk
  };
})();

/**
 * AI Studio Plus - Toolbar Popup UI Controller
 * 运行在扩展 popup.html 页面，通过 AIPSettings 与 chrome.storage.local 实时控制全部功能开关与中英双语切换。
 * 纯 DOM API 构建，无 innerHTML，无内联脚本。
 */
(() => {
  const settings = globalThis.AIPSettings;
  const root = document.getElementById('app');
  if (!settings || !root) return;

  const DICT = {
    zh: {
      masterTitle: '总开关',
      langSwitch: '切换为 English',
      langBadge: '中 / EN',
      secNav: '侧栏与布局',
      secChat: '并发与对话增强',
      secPerf: '性能加速',
      liveHint: '更改即时生效，无需刷新页面',
      pausedHint: '已暂停全部增强，原网页零影响',
      saveError: '保存失败，已恢复先前状态',
      reset: '恢复默认',
      items: {
        sidebar: ['历史会话侧栏', '左侧时间分组列表、搜索、置顶、多选与并发区'],
        navCollapse: ['左栏自动收起与悬浮预览', '折叠时移入左缘悬浮展开，不挤压正文'],
        runSettingsPeek: ['右栏 Run settings 悬浮预览', '关闭右侧设置栏时移入右缘快速查看'],
        generationGuard: ['后台生成防中断与并发切换', '生成中切会话自动分流，左栏 Running 一键秒切'],
        turnActions: ['消息快捷操作', '用户消息复制 / 撤回（可选保留附件），AI 回复复制 / Fork'],
        bubbles: ['长用户消息自动折叠', '超长提示词无损圆角折叠为预览，支持展开'],
        performance: ['渲染优化与连接预热', '精简动效开销并在启动时预热核心接口连接']
      }
    },
    en: {
      masterTitle: 'Master Switch',
      langSwitch: 'Switch to 中文',
      langBadge: 'EN / 中',
      secNav: 'Sidebar & Layout',
      secChat: 'Concurrency & Chat',
      secPerf: 'Performance',
      liveHint: 'Changes apply immediately without reload',
      pausedHint: 'All enhancements paused — zero page impact',
      saveError: 'Failed to save — previous state restored',
      reset: 'Reset defaults',
      items: {
        sidebar: ['Chat History Sidebar', 'Grouped history list, search, pins, multi-select & Running section'],
        navCollapse: ['Left Sidebar Hover Peek', 'Reveal collapsed navigation on hover without shifting chat'],
        runSettingsPeek: ['Run Settings Hover Peek', 'Reveal collapsed Run settings panel on right-edge hover'],
        generationGuard: ['Background Generation Continuity', 'Prevent mid-stream aborts & switch active concurrent tabs'],
        turnActions: ['Turn Quick Actions', 'User Copy / Recall (optional keep attachments), AI Copy / Fork'],
        bubbles: ['Long Prompt Folding', 'Auto-fold long user bubbles with rounded preview'],
        performance: ['Render & Preconnect Boost', 'Trim animation cost and preconnect key API origins']
      }
    }
  };

  const GROUPS = [
    { titleKey: 'secNav', keys: ['sidebar', 'navCollapse', 'runSettingsPeek'] },
    { titleKey: 'secChat', keys: ['generationGuard', 'turnActions', 'bubbles'] },
    { titleKey: 'secPerf', keys: ['performance'] }
  ];

  const el = (tag, cls, text, attrs, kids) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'role' || k.includes('-')) node.setAttribute(k, v);
        else node[k] = v;
      }
    }
    if (kids) node.append(...kids);
    return node;
  };

  const inputs = new Map();
  const rows = new Map();
  let statusEl = null;
  let resetBtn = null;
  let langBtn = null;
  let renderedLocale = '';
  let ready = false;

  async function applyChange(promise) {
    const next = await promise;
    sync(next, !settings.wasWriteOk());
  }

  function makeSwitch(key, labelText) {
    const input = el('input', '', null, { type: 'checkbox', role: 'switch', 'aria-label': labelText, disabled: !ready });
    input.addEventListener('change', () => {
      if (!ready) return;
      applyChange(settings.update({ [key]: input.checked }));
    });
    inputs.set(key, input);
    return el('span', 'aip-switch', null, null, [input, el('span', 'aip-switch-track', null, { 'aria-hidden': 'true' })]);
  }

  function renderUI(locale) {
    renderedLocale = locale;
    const T = DICT[locale] || DICT.en;
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    inputs.clear();
    rows.clear();

    const version = globalThis.chrome?.runtime?.getManifest?.()?.version || '';
    const logo = el('img', 'aip-pop-logo', null, { alt: '' });
    logo.src = 'icons/icon-48.png'; // aip-lint-allow: trusted-script-fallback

    langBtn = el('button', 'aip-pop-lang', T.langBadge, {
      type: 'button', 'aria-label': T.langSwitch, title: T.langSwitch, disabled: !ready
    });
    langBtn.addEventListener('click', () => {
      if (!ready) return;
      const nextLocale = settings.resolveLocale() === 'zh' ? 'en' : 'zh';
      applyChange(settings.update({ locale: nextLocale }));
    });

    const header = el('header', 'aip-pop-header', null, null, [
      el('div', 'aip-pop-brand', null, null, [
        logo,
        el('div', 'aip-pop-title-wrap', null, null, [
          el('h1', 'aip-pop-title', 'AI Studio Plus'),
          version ? el('span', 'aip-pop-version', `v${version}`) : el('span')
        ])
      ]),
      el('div', 'aip-pop-controls', null, null, [langBtn, makeSwitch('enabled', T.masterTitle)])
    ]);

    const sections = GROUPS.map(group => {
      const list = [el('div', 'aip-pop-section-head', T[group.titleKey])];
      for (const key of group.keys) {
        const [label, desc] = T.items[key];
        const row = el('label', 'aip-pop-row', null, null, [
          el('span', 'aip-pop-copy', null, null, [
            el('span', 'aip-pop-label', label),
            el('span', 'aip-pop-desc', desc)
          ]),
          makeSwitch(key, label)
        ]);
        rows.set(key, row);
        list.push(row);
      }
      return el('section', 'aip-pop-section', null, null, list);
    });

    statusEl = el('span', 'aip-pop-status', T.liveHint);
    resetBtn = el('button', 'aip-pop-reset', T.reset, { type: 'button', disabled: !ready });
    resetBtn.addEventListener('click', () => { if (ready) applyChange(settings.reset()); });
    const footer = el('footer', 'aip-pop-footer', null, null, [statusEl, resetBtn]);

    root.replaceChildren(header, ...sections, footer);
  }

  function sync(state, saveFailed = false) {
    const locale = settings.resolveLocale(state);
    if (locale !== renderedLocale) renderUI(locale);
    const T = DICT[locale] || DICT.en;
    const masterOn = !!state.enabled;
    root.classList.toggle('is-paused', !masterOn);
    for (const [key, input] of inputs) {
      input.checked = !!state[key];
      input.disabled = !ready || (key !== 'enabled' && !masterOn);
      if (key !== 'enabled') rows.get(key)?.classList.toggle('is-disabled', !ready || !masterOn);
    }
    if (langBtn) langBtn.disabled = !ready;
    if (resetBtn) resetBtn.disabled = !ready;
    if (statusEl) {
      statusEl.classList.toggle('is-error', !!saveFailed);
      statusEl.textContent = saveFailed ? T.saveError : (masterOn ? T.liveHint : T.pausedHint);
    }
  }

  renderUI(settings.resolveLocale());
  settings.subscribe(state => { if (ready) sync(state, false); });
  settings.init().then(state => { ready = true; sync(state, false); });
})();
