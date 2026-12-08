/**
 * AI Studio Plus - Main Orchestrator
 * ISOLATED 世界的入口 (document_start)：读取 AIPSettings 并按各功能开关动态启停模块、
 * 管理关键跨域 preconnect 预热与主世界脚本兜底注入，确保任意功能关闭后零残留影响。
 */
(() => {
  const MARKER = 'data-aip-interceptor';
  const settings = globalThis.AIPSettings || null;
  const PRECONNECT_ORIGINS = [
    { origin: 'https://alkalimakersuite-pa.clients6.google.com', credentials: true },
    { origin: 'https://waa-pa.clients6.google.com', credentials: false },
    { origin: 'https://apis.google.com', credentials: false },
    { origin: 'https://people-pa.clients6.google.com', credentials: false }
  ];

  const isOn = key => (settings ? settings.isEnabled(key) : true);

  // 在 document_start 并行预热页面缺失的关键跨域 TLS/代理隧道，按凭据模式对齐连接池（避开 .google.cn 域无效 .com 预热）
  function syncPreconnects() {
    let skipCom = false;
    try { skipCom = /\.google\.cn$/i.test(location?.hostname || ''); } catch (_) {}
    if (!isOn('performance') || skipCom) {
      document.querySelectorAll('link[data-aip-preconnect]').forEach(el => el.remove());
      return;
    }
    const parent = document.head || document.documentElement;
    if (!parent) return;
    const existing = new Set();
    document.querySelectorAll('link[rel~="preconnect"][href]').forEach(el => {
      try {
        const co = typeof el.getAttribute === 'function' ? el.getAttribute('crossorigin') : (el.crossOrigin || null);
        existing.add(`${new URL(el.href, location.href).origin}|${co !== null && co !== 'use-credentials' ? 'anon' : 'cred'}`);
      } catch (_) {}
    });
    for (const { origin, credentials } of PRECONNECT_ORIGINS) {
      const key = `${origin}|${credentials ? 'cred' : 'anon'}`;
      if (existing.has(key)) continue;
      existing.add(key);
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      if (!credentials) link.crossOrigin = 'anonymous';
      link.dataset.aipPreconnect = '1';
      parent.appendChild(link);
    }
  }

  let bodyReady = false;
  let settingsReady = !settings;

  function applyFeatures() {
    if (!settingsReady) return;
    if (isOn('enabled')) ensureInterceptor();
    syncPreconnects();
    if (!bodyReady) return;
    const store = globalThis.AIPHistoryStore;
    if (store && typeof store.setActive === 'function') store.setActive(isOn('sidebar'));
    const guard = globalThis.AIPGenerationGuard;
    if (guard) {
      if (isOn('generationGuard')) { guard.init(); guard.setEnabled?.(true); }
      else {
        if (isOn('turnActions')) guard.init();
        guard.setEnabled?.(false);
      }
    }
    const bubbles = globalThis.AIPBubbles;
    if (bubbles) { if (isOn('bubbles')) bubbles.init(); else bubbles.destroy?.(); }
    const turnActions = globalThis.AIPTurnActions;
    if (turnActions) { if (isOn('turnActions')) { turnActions.init(); turnActions.refreshLabels?.(); } else turnActions.destroy?.(); }
    const sidebar = globalThis.AIPSidebarUI;
    if (sidebar) { if (isOn('sidebar')) sidebar.mount(); else sidebar.unmount?.(); }
    const navCollapse = globalThis.AIPNavCollapse;
    if (navCollapse) { if (isOn('navCollapse')) navCollapse.start(); else navCollapse.stop?.(); }
    const runPeek = globalThis.AIPRunSettingsPeek;
    if (runPeek) { if (isOn('runSettingsPeek')) runPeek.start(); else runPeek.stop?.(); }
  }

  if (settings) {
    settings.subscribe(applyFeatures);
    settings.init().then(() => { settingsReady = true; applyFeatures(); });
  } else {
    syncPreconnects();
  }

  function start() {
    bodyReady = true;
    applyFeatures();
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });

  // 拦截器若已由 manifest 以 MAIN 世界注入，会在 document_start 第一时间在 <html> 上留标记；
  // DOM 就绪时还没有标记，说明浏览器不认 world: "MAIN"，改用 <script src> 注入。
  function ensureInterceptor() {
    if (!settingsReady || !isOn('enabled')) return;
    if (document.documentElement.hasAttribute(MARKER)) return;
    let url = '';
    try { url = chrome.runtime.getURL('interceptor.js'); } catch (_) { return; }
    const script = document.createElement('script');
    try {
      script.src = url; // aip-lint-allow: trusted-script-fallback
    } catch (_) {
      return;
    }
    script.async = false;
    script.addEventListener('load', () => {
      script.remove();
      if (isOn('sidebar')) globalThis.AIPHistoryStore?.hello();
    });
    script.addEventListener('error', () => script.remove());
    (document.head || document.documentElement).appendChild(script);
  }
  if (!settings) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensureInterceptor, { once: true });
    else ensureInterceptor();
  }
})();
