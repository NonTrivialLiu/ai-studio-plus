/**
 * AI Studio Plus - Generation Cross-Tab Transport & SW Bridge
 * ISOLATED 世界。封装零权限 Service Worker 消息通道 (who-am-i / verify-tab / focus-tab)、
 * BroadcastChannel、每标签独立 localStorage 键及 Web Locks 存活校验，供 generation-guard 复用。
 */
globalThis.AIPGenerationTransport = (() => {
  const CHANNEL_NAME = 'aistudio-plus:gen:v1';
  const SW_CHANNEL = 'aistudio-plus:sw:v1';
  const KEY_PREFIX = 'aistudio-plus:gen-tab:';
  const LOCK_PREFIX = 'aip-tab-alive:';
  const STALE_MS = 90000;
  const LOCK_GRACE_MS = 5000;
  const SW_TIMEOUT_MS = 2500;
  const MAX_REMOTE_TABS = 32;
  const TAB_ID_RE = /^t[a-z0-9]{4,32}$/;
  const PROMPT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

  const storageOf = () => { try { return globalThis.localStorage || null; } catch (_) { return null; } };

  function sanitizeRemoteEntry(raw, fallbackTitle) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.tabId !== 'string' || !TAB_ID_RE.test(raw.tabId)) return null;
    if (raw.phase !== 'streaming' && raw.phase !== 'pending-save') return null;
    const promptId = typeof raw.promptId === 'string' && PROMPT_ID_RE.test(raw.promptId) ? raw.promptId : null;
    const rawTitle = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const now = Date.now();
    return {
      tabId: raw.tabId,
      phase: raw.phase,
      promptId,
      title: rawTitle || fallbackTitle || 'New chat',
      startedAt: Number.isFinite(raw.startedAt) && raw.startedAt > 0 ? raw.startedAt : now,
      updatedAt: Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : now,
      lockSeenAt: Number.isFinite(raw.lockSeenAt) && raw.lockSeenAt > 0 ? raw.lockSeenAt : 0,
      chromeTabId: Number.isInteger(raw.chromeTabId) && raw.chromeTabId > 0 ? raw.chromeTabId : null,
      windowId: Number.isInteger(raw.windowId) && raw.windowId >= 0 ? raw.windowId : null,
      windowName: typeof raw.windowName === 'string' ? raw.windowName.slice(0, 64) : ''
    };
  }

  function sendSw(payload) {
    const send = globalThis.chrome?.runtime?.sendMessage;
    if (typeof send !== 'function') return Promise.resolve(null);
    return new Promise(resolve => {
      let settled = false;
      const done = val => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), SW_TIMEOUT_MS);
      try {
        const ret = send.call(chrome.runtime, Object.assign({ channel: SW_CHANNEL }, payload), res => {
          done(chrome.runtime?.lastError ? null : (res || null));
        });
        if (ret && typeof ret.then === 'function') ret.then(res => done(res || null), () => done(null));
      } catch (_) { done(null); }
    });
  }

  function registerVerifyListener(tabId) {
    const onMsg = globalThis.chrome?.runtime?.onMessage;
    if (!onMsg || typeof onMsg.addListener !== 'function') return;
    onMsg.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.channel !== SW_CHANNEL || msg.type !== 'verify-tab') return false;
      sendResponse({ ok: msg.tabId === tabId, reason: msg.tabId === tabId ? null : 'mismatch' });
      return false;
    });
  }

  function acquireAliveLock(tabId) {
    try {
      const locks = globalThis.navigator && navigator.locks;
      if (locks && typeof locks.request === 'function') {
        locks.request(LOCK_PREFIX + tabId, () => new Promise(() => {})).catch(() => {});
      }
    } catch (_) {}
  }

  function writeOwnRecord(tabId, record) {
    const s = storageOf();
    if (!s) return;
    const key = KEY_PREFIX + tabId;
    try { record ? s.setItem(key, JSON.stringify(record)) : s.removeItem(key); } catch (_) {}
  }

  function listStorageKeys(s) {
    try {
      if (typeof s.length === 'number' && typeof s.key === 'function') {
        const keys = [];
        for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k && k.startsWith(KEY_PREFIX)) keys.push(k); }
        return keys;
      }
      return Object.keys(s).filter(k => k.startsWith(KEY_PREFIX));
    } catch (_) { return []; }
  }

  function isEntryFresh(entry, now) {
    const lastSeen = Math.max(entry.updatedAt || 0, entry.lockSeenAt || 0);
    return now - lastSeen <= STALE_MS;
  }

  function loadInitialRemoteTabs(ownTabId, remoteTabs) {
    const s = storageOf();
    if (!s) return;
    const now = Date.now();
    const ownKey = KEY_PREFIX + ownTabId;
    for (const key of listStorageKeys(s)) {
      if (key === ownKey) continue;
      let raw = null;
      try { raw = JSON.parse(s.getItem(key) || 'null'); } catch (_) {}
      const entry = sanitizeRemoteEntry(raw);
      if (!entry || now - entry.updatedAt > STALE_MS) {
        try { s.removeItem(key); } catch (_) {}
        continue;
      }
      if (remoteTabs.size < MAX_REMOTE_TABS) remoteTabs.set(entry.tabId, entry);
    }
  }

  function pruneByLocks(remoteTabs, onEvict) {
    try {
      const locks = globalThis.navigator && navigator.locks;
      if (!locks || typeof locks.query !== 'function') return;
      locks.query().then(info => {
        const alive = new Set([
          ...((info && info.held) || []).map(item => item.name),
          ...((info && info.pending) || []).map(item => item.name)
        ]);
        const now = Date.now();
        let changed = false;
        const s = storageOf();
        for (const [id, entry] of Array.from(remoteTabs.entries())) {
          if (alive.has(LOCK_PREFIX + id)) { entry.lockSeenAt = now; continue; }
          if (now - (entry.updatedAt || 0) < LOCK_GRACE_MS) continue;
          remoteTabs.delete(id);
          if (onEvict) onEvict(id);
          try { s && s.removeItem(KEY_PREFIX + id); } catch (_) {}
          changed = true;
        }
        if (changed && onEvict) onEvict(null);
      }, () => {});
    } catch (_) {}
  }

  function openChannel(onMessage) {
    if (typeof BroadcastChannel !== 'function') return null;
    try {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.addEventListener('message', onMessage);
      return ch;
    } catch (_) { return null; }
  }

  return {
    CHANNEL_NAME, SW_CHANNEL, KEY_PREFIX, STALE_MS, MAX_REMOTE_TABS,
    sanitizeRemoteEntry, sendSw, registerVerifyListener, acquireAliveLock, writeOwnRecord,
    isEntryFresh, loadInitialRemoteTabs, pruneByLocks, openChannel
  };
})();
