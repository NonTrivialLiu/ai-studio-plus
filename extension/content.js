/* 由 scripts/build.mjs 生成，请勿手改：修改 extension/src 或 extension/styles 后运行 npm run build。 */
/* content.js ← src/settings-store.js + src/protocol.js + src/pin-store.js + src/history-store.js + src/generation-title.js + src/generation-transport.js + src/generation-guard.js + src/sidebar-shared.js + src/sidebar-active.js + src/sidebar-edit.js + src/sidebar-selection.js + src/sidebar-menu.js + src/sidebar.js + src/sidebar-space.js + src/nav-collapse.js + src/run-settings-peek.js + src/bubbles.js + src/turn-dom.js + src/turn-actions.js + src/main.js */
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
 * AI Studio Plus - Protocol
 * MAIN 世界 (interceptor.js) 与 ISOLATED 世界 (content.js) 之间的消息信封。
 * 两个世界只共享 DOM、不共享 JavaScript 对象：CustomEvent.detail 跨世界读取时为 null，
 * 所以统一走 window.postMessage（结构化克隆），并用固定频道名互相辨认。
 */
globalThis.AIPProtocol = (() => {
  const CHANNEL = 'aistudio-plus:v1';

  // 页面自己刚送来一页数据后，先等这么久再决定要不要由扩展代取下一页：
  // 页面多半正在连续翻页 (如 History 页)，抢着发只会得到重复的一页。
  const PAGE_PACING_MS = 4000;
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

  // MAIN → ISOLATED
  const PAGE = 'prompts:page';              // { mode: 'replace' | 'append', items, hasMore, unrecognized, requestId }
  const ERROR = 'prompts:error';            // { code, requestId }
  const INVALIDATED = 'prompts:invalidated';  // { reason?, deletedId?, skipRefresh? } 有会话被新建、改名或删除
  const ROUTE = 'route:changed';            // { path }
  const RESULT = 'action:result';           // { requestId, action, ok, code? }  改名 / 复制 / 删除的结果
  const GENERATION = 'generation:state';    // { phase: 'idle'|'streaming'|'pending-save', promptId, saved?, reason? }

  // ISOLATED → MAIN
  const HELLO = 'hello';                    // {} ISOLATED 世界已就绪
  const REQUEST = 'prompts:request';        // { requestId, kind: 'next' | 'first' }
  const ACTION = 'action:request';          // { requestId, action: 'rename' | 'copy' | 'delete', id, title? }

  function collapseSpaces(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function isImeComposing(event) {
    return !!(event && (event.isComposing || event.keyCode === 229));
  }

  function send(type, payload) {
    window.postMessage({ channel: CHANNEL, type, payload: payload || {} }, location.origin);
  }

  // 只接收本窗口、同源、频道匹配的消息；payload 统一成普通对象，字段由使用方各自校验。
  function receive(type, handler) {
    const listener = event => {
      const data = event.data;
      if (event.source !== window || event.origin !== location.origin || !data || data.channel !== CHANNEL || data.type !== type) return;
      if (!data.payload || typeof data.payload !== 'object') return;
      handler(data.payload);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }

  return Object.freeze({
    PAGE, ERROR, INVALIDATED, ROUTE, RESULT, GENERATION, HELLO, REQUEST, ACTION,
    PAGE_PACING_MS, ID_PATTERN, collapseSpaces, isImeComposing, send, receive
  });
})();

/**
 * AI Studio Plus - Pin Store
 * ISOLATED 世界。无后端、零额外权限前提下的会话置顶持久化层：
 *   - 使用同源 localStorage（aistudio-plus:pins:v1）保存精简快照 { id, title, updatedAt, pinnedAt }，
 *     兼顾跨重启保留、冷启动首屏 0ms 同步呈现与跨页旧会话不丢失；
 *   - 监听同源 storage 事件实现多标签实时同步；
 *   - 只在真实元数据变化或增删置顶时落盘，隐私模式 / 配额异常安全降级。
 */
globalThis.AIPPinStore = (() => {
  const protocol = globalThis.AIPProtocol;
  const ID = protocol.ID_PATTERN;
  const STORAGE_KEY = 'aistudio-plus:pins:v1';
  const PIN_LIMIT = 50;

  const pins = new Map();           // id → { id, title, updatedAt, pinnedAt }
  const listeners = new Set();
  let storageBound = false;

  function sanitize(raw) {
    if (!raw || typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
    return {
      id: raw.id,
      title: typeof raw.title === 'string' ? protocol.collapseSpaces(raw.title) : '',
      updatedAt: Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : null,
      pinnedAt: Number.isFinite(raw.pinnedAt) && raw.pinnedAt > 0 ? raw.pinnedAt : Date.now()
    };
  }

  function storageOf() {
    try {
      return globalThis.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  function load() {
    pins.clear();
    const store = storageOf();
    if (!store) return;
    let raw = null;
    try {
      raw = store.getItem(STORAGE_KEY);
    } catch (_) {
      return;
    }
    if (!raw) return;
    let saved = null;
    try {
      saved = JSON.parse(raw);
    } catch (_) {
      return;
    }
    if (!saved || saved.v !== 1 || !Array.isArray(saved.items)) return;
    for (const entry of saved.items) {
      if (pins.size >= PIN_LIMIT) break;
      const clean = sanitize(entry);
      if (clean && !pins.has(clean.id)) pins.set(clean.id, clean);
    }
  }

  function persist() {
    const store = storageOf();
    if (!store) return false;
    try {
      store.setItem(STORAGE_KEY, JSON.stringify({
        v: 1,
        items: Array.from(pins.values())
      }));
      return true;
    } catch (_) {
      return false;
    }
  }

  function bindStorage() {
    if (storageBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    storageBound = true;
    window.addEventListener('storage', event => {
      const store = storageOf();
      if (event.storageArea && store && event.storageArea !== store) return;
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      load();
      listeners.forEach(listener => listener());
    });
  }

  function has(id) {
    return typeof id === 'string' && pins.has(id);
  }

  function list() {
    return Array.from(pins.values(), item => Object.assign({}, item));
  }

  function pin(raw) {
    const item = sanitize(raw);
    if (!item) return { ok: false, reason: 'invalid' };
    // 写入前先读最新快照合并，避免双标签并发置顶互相覆盖
    load();
    if (pins.has(item.id)) return { ok: true, changed: false };
    if (pins.size >= PIN_LIMIT) return { ok: false, reason: 'limit' };
    pins.set(item.id, item);
    if (!persist()) {
      pins.delete(item.id);
      return { ok: false, reason: 'storage' };
    }
    return { ok: true, changed: true };
  }

  function unpin(id) {
    if (typeof id !== 'string') return false;
    load();
    if (!pins.delete(id)) return false;
    persist();
    return true;
  }

  function syncMeta(entries) {
    if (!Array.isArray(entries) || !pins.size) return false;
    load();
    if (!pins.size) return false;
    let changed = false;
    for (const raw of entries) {
      if (!raw || typeof raw.id !== 'string') continue;
      const existing = pins.get(raw.id);
      if (!existing) continue;
      const nextTitle = typeof raw.title === 'string' ? protocol.collapseSpaces(raw.title) : existing.title;
      const nextUpdatedAt = Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : existing.updatedAt;
      if (existing.title !== nextTitle || existing.updatedAt !== nextUpdatedAt) {
        existing.title = nextTitle;
        existing.updatedAt = nextUpdatedAt;
        changed = true;
      }
    }
    if (changed) persist();
    return changed;
  }

  function subscribeExternal(listener) {
    bindStorage();
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  load();

  return {
    STORAGE_KEY,
    PIN_LIMIT,
    has,
    list,
    pin,
    unpin,
    syncMeta,
    subscribeExternal
  };
})();

/**
 * AI Studio Plus - History Store
 * ISOLATED 世界。会话状态的唯一来源：接收拦截器推送的页面数据并去重对账、按本地日历日分桶
 * (Today / Yesterday / Previous 7 days / Previous 30 days / Earlier)、管理分页状态与会话级缓存。
 * 只保留 { id, title, updatedAt } 三个字段，不接触作者、头像等其余信息。
 */
globalThis.AIPHistoryStore = (() => {
  const protocol = globalThis.AIPProtocol;
  const pinStore = globalThis.AIPPinStore || null;
  const PAGE_PACING_MS = protocol.PAGE_PACING_MS;
  const ID = protocol.ID_PATTERN;
  const DAY_MS = 86400000;

  const CACHE_KEY = 'aistudio-plus:history:v1';
  const CACHE_LIMIT = 1000;          // 只缓存最近的一批，够"打开即呈现"即可
  const CACHE_DELAY_MS = 400;
  const REFRESH_COOLDOWN_MS = 3000;
  const STALE_AFTER_MS = 10 * 60 * 1000;

  const BUCKETS = [
    { key: 'today', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'week', label: 'Previous 7 days' },
    { key: 'month', label: 'Previous 30 days' },
    { key: 'earlier', label: 'Earlier' }
  ];

  const items = new Map();           // id → { id, title, updatedAt }
  const sequence = new Map();        // id → 入库序号：时间相同时保持稳定次序
  const pinOnly = new Set();         // 仅来自本地置顶快照、尚未被本会话 ListPrompts 确认的条目
  const listeners = new Set();
  let order = [];                    // 按 updatedAt 降序的 id
  let counter = 0;
  let query = '';
  let hasMore = true;                // 是否还可能有更早的会话
  let loading = false;
  let live = false;                  // 是否收到过页面的真实数据 (而非缓存)
  let error = null;                  // { code }
  let pending = null;                // { requestId, kind }：在途的分页请求
  let refreshQueued = false;
  let lastPageEventAt = 0;
  let lastLiveAt = 0;
  let lastRefreshAt = 0;
  let requestCounter = 0;
  let paceTimer = 0;
  let refreshTimer = 0;
  let deferredRefreshAt = 0;     // 冷却期内被推迟的那次同步是什么时候触发的
  let firstRequestedAt = 0;      // 最近一次真正发出的首页同步请求的时间
  let lastReplaceAt = 0;         // 最近一份首页数据能覆盖到的时间点
  let cacheTimer = 0;
  let cacheDirty = false;
  let view = null;
  let active = !globalThis.AIPSettings;
  let helloSent = false;

  // 1. 时间分桶 ---------------------------------------------------------------------------------

  // 两个时刻相隔几个本地日历日。用本地的年月日构造，避开夏令时当天只有 23 / 25 小时的坑。
  function dayDistance(timestamp, now) {
    const a = new Date(timestamp);
    const b = new Date(now);
    return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY_MS);
  }

  // 按日历日判断，一条会话全天待在同一个分组里，不会随着时间流逝在组间漂移。
  function bucketOf(timestamp, now) {
    if (!timestamp) return 'earlier';
    const days = dayDistance(timestamp, now);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days <= 7) return 'week';
    if (days <= 30) return 'month';
    return 'earlier';
  }

  // 2. 合并对账 ---------------------------------------------------------------------------------

  function sanitize(raw) {
    if (!raw || typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
    return {
      id: raw.id,
      title: typeof raw.title === 'string' ? protocol.collapseSpaces(raw.title) : '',
      updatedAt: Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : null
    };
  }

  function compare(a, b) {
    return (b.updatedAt || 0) - (a.updatedAt || 0) || sequence.get(a.id) - sequence.get(b.id);
  }

  function merge(list, authoritative, fromCache = false) {
    const seen = new Set();
    const merged = [];
    let floor = Infinity;
    for (const raw of list) {
      const item = sanitize(raw);
      if (!item) continue;
      if (!fromCache) pinOnly.delete(item.id);
      const known = items.get(item.id);
      if (known) {
        known.title = item.title;
        known.updatedAt = item.updatedAt;
      } else {
        sequence.set(item.id, counter++);
        items.set(item.id, item);
      }
      merged.push(item);
      seen.add(item.id);
      if (item.updatedAt) floor = Math.min(floor, item.updatedAt);
    }
    if (!fromCache && pinStore && merged.length) pinStore.syncMeta(merged);
    if (authoritative) {
      // 首页是服务端按更新时间排好序的权威前缀：仅对账内存列表，不因首页缺席/解析波动清空持久置顶
      // (持久置顶只由显式取消置顶或已确认的会话删除清理)。
      if (!list.length) {
        for (const id of Array.from(items.keys())) {
          if (pinStore && pinStore.has(id)) continue;
          items.delete(id);
          sequence.delete(id);
          pinOnly.delete(id);
        }
      } else if (floor !== Infinity) {
        for (const [id, item] of items) {
          if (pinStore && pinStore.has(id)) continue;
          if (!seen.has(id) && item.updatedAt && item.updatedAt >= floor) {
            items.delete(id);
            sequence.delete(id);
            pinOnly.delete(id);
          }
        }
      }
    }
    order = Array.from(items.values()).sort(compare).map(item => item.id);
    cacheDirty = true;
  }

  function loadPins() {
    if (!pinStore) return;
    let changed = false;
    for (const snap of pinStore.list()) {
      const known = items.get(snap.id);
      if (!known) {
        sequence.set(snap.id, counter++);
        items.set(snap.id, { id: snap.id, title: snap.title, updatedAt: snap.updatedAt });
        pinOnly.add(snap.id);
        changed = true;
      } else if (pinOnly.has(snap.id) && (known.title !== snap.title || known.updatedAt !== snap.updatedAt)) {
        known.title = snap.title;
        known.updatedAt = snap.updatedAt;
        changed = true;
      }
    }
    if (changed) order = Array.from(items.values()).sort(compare).map(item => item.id);
  }

  // 3. 派生视图 ---------------------------------------------------------------------------------

  function buildView() {
    const now = Date.now();
    const pinned = [];
    const groups = [];
    let shown = 0;
    let group = null;
    for (let i = 0; i < order.length; i++) {
      const item = items.get(order[i]);
      if (query && !item.title.toLowerCase().includes(query)) continue;
      shown += 1;
      if (pinStore && pinStore.has(item.id)) {
        pinned.push(item);
        continue;
      }
      const key = bucketOf(item.updatedAt, now);
      if (!group || group.key !== key) {
        group = { key, label: BUCKETS.find(bucket => bucket.key === key).label, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }
    if (pinned.length) groups.unshift({ key: 'pinned', label: 'Pinned', items: pinned });
    // ids：当前全部会话 (含被搜索过滤掉的)。侧栏靠它分辨"被过滤"与"已删除"。
    // pageEventAt：页面自己最近一次送来分页数据的时刻，侧栏据此判断它是否还在连续翻页。
    return {
      groups, total: items.size, shown, query, hasMore, loading, error, live,
      ids: new Set(items.keys()), pageEventAt: lastPageEventAt
    };
  }

  function getView() {
    if (!view) view = buildView();
    return view;
  }

  function notify() {
    view = null;
    const next = getView();
    scheduleSave();
    listeners.forEach(listener => listener(next));
    autoload();
  }

  // 搜索要覆盖全部历史：有关键字而列表还没取完时，在后台继续往下取。
  function autoload() {
    clearTimeout(paceTimer);
    if (!live || !query || !hasMore || loading || error) return;
    const wait = PAGE_PACING_MS - (Date.now() - lastPageEventAt);
    if (wait > 0) paceTimer = setTimeout(autoload, wait);
    else request('next');
  }

  // 4. 分页状态机 -------------------------------------------------------------------------------

  function request(kind) {
    if (pending) {
      if (kind === 'first') refreshQueued = true;
      return false;
    }
    const requestId = 'r' + (++requestCounter);
    pending = { requestId, kind };
    loading = true;
    error = null;
    if (kind === 'first') firstRequestedAt = Date.now();
    notify();
    protocol.send(protocol.REQUEST, { requestId, kind });
    return true;
  }

  function canLoad() {
    return live && hasMore && !loading && !error;
  }

  // 立即取下一页。"要不要取" (用户是否滚到了底部、页面是否正在自己翻页) 由调用方判断：
  // 仓库不知道滚动位置，替它猜就会在每次打开页面时多发一次请求。
  function loadMore() {
    return canLoad() && request('next');
  }

  // 重新同步首页。短时间内多次触发合并成一次；冷却期内又来了变更，就等冷却结束再补一次，
  // 而不是把它丢掉。
  function refresh() {
    const wait = REFRESH_COOLDOWN_MS - (Date.now() - lastRefreshAt);
    if (wait > 0) {
      deferredRefreshAt = Date.now();
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, wait);
      return false;
    }
    lastRefreshAt = Date.now();
    return request('first');
  }

  // 一次首页同步覆盖的是它发出之前的全部变更。被推迟的那次同步如果已经被更新的首页数据覆盖
  // (自己发出的看发出时间，页面自己送来的看到达时间)，就没有必要再补。
  function coverDeferredRefresh() {
    if (!deferredRefreshAt || lastReplaceAt < deferredRefreshAt) return;
    deferredRefreshAt = 0;
    clearTimeout(refreshTimer);
  }

  function flushQueued() {
    if (refreshQueued && !pending) {
      refreshQueued = false;
      request('first');
    }
  }

  function onPage(payload) {
    const reply = pending && payload.requestId === pending.requestId;
    if (reply) {
      pending = null;
      loading = false;
    }
    if (payload.requestId == null) lastPageEventAt = Date.now();
    lastLiveAt = Date.now();
    live = true;
    error = null;
    if (payload.mode === 'replace') {
      lastReplaceAt = reply ? firstRequestedAt : lastPageEventAt;
      coverDeferredRefresh();
    }
    const incoming = Array.isArray(payload.items) ? payload.items : [];
    const unrecognizedAll = payload.mode === 'replace' && payload.unrecognized > 0 && !incoming.length;
    if (!unrecognizedAll) merge(incoming, payload.mode === 'replace', false);
    if (typeof payload.hasMore === 'boolean') hasMore = payload.hasMore;
    if (unrecognizedAll) error = { code: 'unrecognized' };
    notify();
    flushQueued();
  }

  function onError(payload) {
    const reply = pending && payload.requestId === pending.requestId;
    if (reply) {
      pending = null;
      loading = false;
      refreshQueued = false;
    }
    // 手里已有会话时，页面侧的解析失败不打扰使用；只在还什么都没显示出来时提示。
    if (!reply && items.size) return;
    error = { code: typeof payload.code === 'string' ? payload.code : 'unknown' };
    notify();
  }

  function onInvalidated(payload) {
    if (payload && typeof payload.deletedId === 'string' && ID.test(payload.deletedId)) {
      const id = payload.deletedId;
      if (pinOnly.has(id)) remove(id);
      else if (pinStore && pinStore.unpin(id)) notify();
    }
    if (!payload || !payload.skipRefresh) refresh();
  }

  protocol.receive(protocol.PAGE, onPage);
  protocol.receive(protocol.ERROR, onError);
  protocol.receive(protocol.INVALIDATED, onInvalidated);

  // 5. 会话级缓存 -------------------------------------------------------------------------------

  function loadCache() {
    let raw = null;
    try {
      raw = sessionStorage.getItem(CACHE_KEY);
    } catch (_) {
      return;
    }
    let saved = null;
    try {
      saved = JSON.parse(raw);
    } catch (_) {}
    if (saved && saved.v === 1 && Array.isArray(saved.items)) merge(saved.items, false, true);
  }

  function scheduleSave() {
    if (!cacheDirty || cacheTimer) return;
    cacheTimer = setTimeout(() => {
      cacheTimer = 0;
      if (!cacheDirty) return;
      cacheDirty = false;
      try {
        sessionStorage.setItem(CACHE_KEY, JSON.stringify({
          v: 1,
          savedAt: Date.now(),
          items: order.filter(id => !pinOnly.has(id)).slice(0, CACHE_LIMIT).map(id => items.get(id))
        }));
      } catch (_) {
        cacheDirty = true;   // 写不进去 (配额、隐私模式) 下次再试
      }
    }, CACHE_DELAY_MS);
  }

  function remove(id) {
    const unpinned = !!(pinStore && pinStore.unpin(id));
    pinOnly.delete(id);
    const existed = items.delete(id);
    if (!existed && !unpinned) return false;
    if (existed) {
      sequence.delete(id);
      order = order.filter(key => key !== id);
      cacheDirty = true;
    }
    notify();
    return true;
  }

  // 6. 对外接口 ---------------------------------------------------------------------------------

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !active) return;
    view = null;             // 页面挂了一夜，跨过零点后要重新分桶
    notify();
    if (live && Date.now() - lastLiveAt > STALE_AFTER_MS) refresh();
  });

  function sendHello() {
    helloSent = true;
    protocol.send(protocol.HELLO, {});
  }

  function setActive(on) {
    const next = !!on;
    if (next === active) {
      if (active && !helloSent) sendHello();
      return;
    }
    active = next;
    if (!active) {
      clearTimeout(paceTimer); paceTimer = 0;
      clearTimeout(refreshTimer); refreshTimer = 0;
      return;
    }
    if (!helloSent || !live) sendHello();
    else if (Date.now() - lastLiveAt > STALE_AFTER_MS) refresh();
  }

  loadCache();
  loadPins();
  cacheDirty = false;        // 缓存读出来是什么样就还是什么样，不必原样写回去
  if (pinStore) pinStore.subscribeExternal(() => { loadPins(); notify(); });
  if (active) sendHello();

  return {
    subscribe(listener) {
      listeners.add(listener);
      listener(getView());
      return () => listeners.delete(listener);
    },
    setActive,
    getView,
    // 某个会话此刻的标题 (没有标题的是空串)；不在列表里时返回 null。
    titleOf(id) {
      const item = items.get(id);
      return item ? item.title : null;
    },
    setQuery(value) {
      const next = protocol.collapseSpaces(value).toLowerCase();
      if (next === query) return;
      query = next;
      notify();
    },
    loadMore,
    retry() {
      error = null;
      notify();
    },
    refresh,
    // 当前打开的会话不在列表里 (多半是刚新建的)：请拦截器重新同步首页。
    noteCurrentPrompt(id) {
      if (id && live && !items.has(id)) refresh();
    },
    // 改名后先在本地立即生效，随后拦截器会送来权威的首页数据。
    rename(id, title) {
      const item = items.get(id);
      if (!item || item.title === title) return false;
      item.title = title;
      if (pinStore) pinStore.syncMeta([item]);
      cacheDirty = true;
      notify();
      return true;
    },
    isPinned(id) {
      return !!(pinStore && pinStore.has(id));
    },
    pin(id) {
      const item = items.get(id);
      if (!item) return { ok: false, reason: 'not-found' };
      if (!pinStore) return { ok: false, reason: 'storage' };
      const outcome = pinStore.pin(item);
      if (outcome.ok && outcome.changed) notify();
      return outcome;
    },
    unpin(id) {
      if (!pinStore || !pinStore.unpin(id)) return false;
      notify();
      return true;
    },
    // 删除成功后立即移除。
    remove,
    // 兜底注入完成后调用：让主世界知道这边已经就绪，补发错过的首页。
    hello() {
      protocol.send(protocol.HELLO, {});
    }
  };
})();

/**
 * AI Studio Plus - Generation Title & Draft Preview Helper
 * ISOLATED 世界。为未落盘的 /prompts/new_chat 并发标签提取首条用户提示词短预览，
 * 并在不干扰 Angular 正式标题的前提下同步 Chrome 标签标题与状态前缀。
 */
globalThis.AIPGenerationTitle = (() => {
  const TITLE_PREFIX = /^(?:● |◐ |✓ )/;
  const GENERIC_TITLE = /^(?:Google AI Studio|AI Studio|MakerSuite|New chat)?$/i;
  const USER_TURN_SEL = 'ms-chat-turn.user-turn, .chat-turn-container.user';
  const USER_CHUNK_SEL = 'ms-prompt-chunk.text-chunk.user-prompt, ms-prompt-chunk.text-chunk, ms-text-chunk';
  const MEDIA_SEL = 'img, video, audio, ms-file-chunk, ms-image-chunk, [class*="attachment"], [class*="file-chip"]';
  const BLOCK_TAGS = new Set(['BR', 'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE']);
  const MAX_CHARS = 44;
  const FALLBACK_ATTACHMENT = 'Attachment chat';
  const FALLBACK_NEW = 'New chat';

  let draftObserver = null;
  let draftFrame = 0;
  let titleObserver = null;
  let lastWritten = null;
  let nativeTitle = '';
  let lastSyncArgs = null;

  function truncate(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const chars = Array.from(clean);
    return chars.length > MAX_CHARS ? chars.slice(0, MAX_CHARS).join('').trimEnd() + '…' : clean;
  }

  function extractTextWithBreaks(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const tag = node.tagName || '';
    if (tag === 'BR') return '\n';
    if (tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SCRIPT' || tag === 'STYLE') return '';
    let out = '';
    const kids = node.childNodes || [];
    for (let i = 0; i < kids.length; i++) out += extractTextWithBreaks(kids[i]);
    return BLOCK_TAGS.has(tag) ? `\n${out}\n` : out;
  }

  function firstLogicalLine(el) {
    if (!el) return '';
    const raw = el.childNodes && el.childNodes.length
      ? extractTextWithBreaks(el)
      : (typeof el.innerText === 'string' && el.innerText.trim() ? el.innerText : (el.textContent || ''));
    for (const part of String(raw).split(/\r?\n/)) {
      const candidate = truncate(part);
      if (candidate) return candidate;
    }
    return '';
  }

  function isNewChatPath() {
    try { return location.pathname === '/prompts/new_chat'; } catch (_) { return false; }
  }

  function extractDraftTitle() {
    if (!isNewChatPath() || typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
    const all = typeof document.querySelectorAll === 'function' ? Array.from(document.querySelectorAll('ms-chat-turn')) : [];
    const leading = [];
    for (const node of all) {
      const box = typeof node.querySelector === 'function' ? node.querySelector(USER_TURN_SEL) : null;
      if (box) leading.push(box);
      else if (leading.length) break;
    }
    if (!leading.length) {
      const single = document.querySelector(USER_TURN_SEL);
      if (single) leading.push(single);
    }
    if (!leading.length) return null;
    let hasMedia = false;
    for (const turn of leading) {
      if (turn.classList && turn.classList.contains('edit')) return null;
      const chunk = typeof turn.querySelector === 'function' ? turn.querySelector(USER_CHUNK_SEL) : null;
      if (chunk) {
        const line = firstLogicalLine(chunk);
        if (line) return line;
      }
      if (typeof turn.querySelector === 'function' && turn.querySelector(MEDIA_SEL)) hasMedia = true;
    }
    return hasMedia ? FALLBACK_ATTACHMENT : null;
  }

  function stopWatchingDraft() {
    if (draftFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(draftFrame);
    draftFrame = 0;
    if (draftObserver) { draftObserver.disconnect(); draftObserver = null; }
  }

  function watchDraftTitle(onTitle) {
    stopWatchingDraft();
    if (!isNewChatPath() || typeof onTitle !== 'function') return;
    let lastReported = null;
    const check = () => {
      if (!isNewChatPath()) { stopWatchingDraft(); return; }
      const found = extractDraftTitle();
      if (found && found !== lastReported) {
        lastReported = found;
        onTitle(found);
      }
      if (found && found !== FALLBACK_ATTACHMENT) stopWatchingDraft();
    };
    check();
    if (lastReported && lastReported !== FALLBACK_ATTACHMENT) return;
    if (typeof MutationObserver !== 'function') return;
    const scope = (typeof document.querySelector === 'function' && document.querySelector('ms-autoscroll-container, main')) || document.body;
    if (!scope) return;
    draftObserver = new MutationObserver(() => {
      if (draftFrame) return;
      if (typeof requestAnimationFrame === 'function') {
        draftFrame = requestAnimationFrame(() => { draftFrame = 0; check(); });
      } else {
        check();
      }
    });
    draftObserver.observe(scope, { childList: true, subtree: true });
  }

  function stopTitleObserver() {
    if (titleObserver) { titleObserver.disconnect(); titleObserver = null; }
  }

  function ensureTitleObserver() {
    if (titleObserver || typeof MutationObserver !== 'function' || typeof document === 'undefined') return;
    // 观察 document.head 以同时捕获原地修改 <title> 文本与整节点替换 <title>
    const target = document.head || (typeof document.querySelector === 'function' && document.querySelector('title'));
    if (!target) return;
    titleObserver = new MutationObserver(() => {
      if (!lastSyncArgs) return;
      if (lastWritten !== null && document.title === lastWritten) return;
      syncDocumentTitle(lastSyncArgs);
    });
    titleObserver.observe(target, { childList: true, characterData: true, subtree: true });
  }

  function isGenericTitle(title) {
    const cleaned = String(title || '').replace(TITLE_PREFIX, '').replace(/\s*\|\s*Google AI Studio\s*$/i, '').trim();
    return GENERIC_TITLE.test(cleaned);
  }

  function syncDocumentTitle(opts) {
    if (typeof document === 'undefined' || typeof document.title !== 'string') return;
    const { phase, unreadDone, customTitle } = opts || {};
    const cur = document.title;
    if (lastWritten === null || cur !== lastWritten) {
      nativeTitle = cur.replace(TITLE_PREFIX, '').trim();
    }
    const prefix = phase === 'streaming' ? '● ' : phase === 'pending-save' ? '◐ ' : (unreadDone && document.hidden ? '✓ ' : '');
    if (!prefix) {
      lastSyncArgs = null;
      stopTitleObserver();
      if (lastWritten !== null && cur === lastWritten) {
        document.title = nativeTitle || 'Google AI Studio';
      }
      lastWritten = null;
      return;
    }
    lastSyncArgs = { phase, unreadDone, customTitle };
    const useCustom = !!(customTitle && isNewChatPath() && isGenericTitle(nativeTitle));
    const base = useCustom ? customTitle : (nativeTitle || 'Google AI Studio');
    const next = prefix + base;
    if (document.title !== next) document.title = next;
    lastWritten = next;
    ensureTitleObserver();
  }

  function getNativeBaseTitle() {
    if (typeof document !== 'undefined' && typeof document.title === 'string') {
      if (lastWritten === null || document.title !== lastWritten) {
        nativeTitle = document.title.replace(TITLE_PREFIX, '').trim();
      }
    }
    return nativeTitle.replace(/\s*\|\s*Google AI Studio\s*$/i, '').trim();
  }

  return {
    FALLBACK_NEW, FALLBACK_ATTACHMENT,
    isGenericTitle, extractDraftTitle, watchDraftTitle, stopWatchingDraft,
    syncDocumentTitle, getNativeBaseTitle
  };
})();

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

/**
 * AI Studio Plus - Generation Guard (Route B: Zero-Permission Multi-Tab Continuity)
 * ISOLATED 世界。在零额外权限约束下防止切会话打断思考/生成与 3 秒落盘，并支持多路并发一键切标签：
 *   1. 结合主世界网络状态机 (streaming / pending-save) 与 DOM Stop 态兜底判断当前页是否忙碌；
 *   2. 忙碌期点击侧栏历史 / New chat / History 时优先对空闲工作区发同源 postMessage SPA 热切，否则分流新标签；
 *   3. 借助 generation-transport 与零权限 Service Worker (who-am-i / verify-tab / focus-tab) 同步状态并精准切标签。
 */
globalThis.AIPGenerationGuard = (() => {
  const protocol = globalThis.AIPProtocol, store = globalThis.AIPHistoryStore || null;
  const titleHelper = globalThis.AIPGenerationTitle, tx = globalThis.AIPGenerationTransport;
  const { CHANNEL_NAME, SW_CHANNEL, KEY_PREFIX } = tx;
  const WS_SESSION_KEY = 'aistudio-plus:is-workspace', WORKSPACE_NAME = 'aip-workspace';
  const ROUTE = /^\/prompts\/(?!new_chat(?:\/|$))([A-Za-z0-9_-]{1,128})(?:[/?#]|$)/;
  const HEARTBEAT_MS = 25000, PENDING_OPEN_TTL_MS = 15000;
  const HOT_REUSE_TTL_MS = 400, HOT_ACK_TIMEOUT_MS = 450, CONFIRM_BYPASS_MS = 5000;

  const tabId = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const listeners = new Set(), remoteTabs = new Map(), donePrompts = new Set();
  const childHandles = new Map(), pendingOpens = new Map(), pendingHot = new Map();

  let initialized = false, enabled = true, channel = null, localPhase = 'idle', localPromptId = null;
  let localStartedAt = 0, localDraftTitle = null, ownChromeTabId = null, ownWindowId = null;
  let isWorkspaceTab = false, workspaceWin = null, workspaceTabId = null, openSeq = 0, hotSeq = 0;
  let unreadLocalDone = false, pendingStoreRefresh = false, openerTabId = null, heartbeatTimer = 0;
  let confirmBypassId = null, confirmBypassAt = 0;

  const safeParseUrl = url => { try { return new URL(url, location.href); } catch (_) { return null; } };
  const promptIdOf = path => (ROUTE.exec(typeof path === 'string' ? path.split(/[?#]/)[0] : location.pathname) || [])[1] || null;
  const ownWindowName = () => { try { return window.name || ''; } catch (_) { return ''; } };
  const postChannel = msg => { if (channel) try { channel.postMessage(msg); } catch (_) {} };
  const notify = detail => listeners.forEach(fn => fn(detail || null));

  function resolveOwnChromeTab() {
    return tx.sendSw({ type: 'who-am-i' }).then(res => {
      if (!res || !res.ok || !Number.isInteger(res.chromeTabId)) return false;
      const changed = ownChromeTabId !== res.chromeTabId || ownWindowId !== res.windowId;
      ownChromeTabId = res.chromeTabId;
      ownWindowId = Number.isInteger(res.windowId) ? res.windowId : null;
      if (changed && localPhase !== 'idle') publishLocalState();
      return true;
    });
  }

  function currentTitle(id) {
    const pid = id || localPromptId || promptIdOf();
    const fromStore = pid && store ? store.titleOf(pid) : null;
    if (fromStore) return fromStore;
    if (!pid && localDraftTitle) return localDraftTitle;
    const nativeBase = titleHelper ? titleHelper.getNativeBaseTitle() : '';
    if (nativeBase && !titleHelper.isGenericTitle(nativeBase)) return nativeBase;
    return pid ? 'Chat' : (titleHelper ? titleHelper.FALLBACK_NEW : 'New chat');
  }

  function isDomGenerating() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return false;
    for (const btn of document.querySelectorAll('ms-run-button button')) {
      if (btn.disabled) continue;
      if (btn.getAttribute('aria-label') === 'Stop') return true;
      const text = (btn.textContent || '').trim();
      if (text === 'Stop' || text.startsWith('Stop\n') || text.endsWith('Stop')) return true;
    }
    return false;
  }

  const effectiveLocalPhase = () => (localPhase !== 'idle' ? localPhase : (isDomGenerating() ? 'streaming' : 'idle'));
  const isLocalBusy = () => effectiveLocalPhase() !== 'idle';

  function pruneLocks() {
    tx.pruneByLocks(remoteTabs, evictedId => {
      if (evictedId === null) { notify(); return; }
      childHandles.delete(evictedId);
      if (workspaceTabId === evictedId) workspaceTabId = null;
    });
  }

  function helloPayload() {
    let hasOpener = false;
    try { hasOpener = !!(window.opener && !window.opener.closed); } catch (_) {}
    return { type: 'hello', tabId, windowName: ownWindowName(), hasOpener };
  }

  function syncWindowName() {
    if (!enabled) return;
    try {
      const busy = isLocalBusy();
      if (busy && window.name === WORKSPACE_NAME) window.name = `aip-busy-${tabId}`;
      else if (!busy && isWorkspaceTab && window.name !== WORKSPACE_NAME) window.name = WORKSPACE_NAME;
    } catch (_) {}
  }

  function syncDocumentTitle() {
    if (!enabled) return;
    titleHelper?.syncDocumentTitle({ phase: localPhase, unreadDone: unreadLocalDone, customTitle: !localPromptId ? localDraftTitle : null });
  }

  function buildLocalSnapshot(forStorage) {
    const title = currentTitle(localPromptId);
    return {
      tabId, phase: localPhase, promptId: localPromptId,
      // 未保存草稿短预览仅在内存与 BroadcastChannel 间流转，不持久化写入 localStorage
      title: forStorage && !localPromptId ? (titleHelper ? titleHelper.FALLBACK_NEW : 'New chat') : title,
      startedAt: localStartedAt || Date.now(),
      chromeTabId: ownChromeTabId, windowId: ownWindowId,
      windowName: ownWindowName(), updatedAt: Date.now()
    };
  }

  function publishLocalState() {
    if (!enabled) return;
    syncWindowName();
    syncDocumentTitle();
    clearInterval(heartbeatTimer);
    heartbeatTimer = 0;
    if (localPhase === 'idle') {
      tx.writeOwnRecord(tabId, null);
      postChannel({ type: 'state', tabId, phase: 'idle', promptId: null });
      return;
    }
    tx.writeOwnRecord(tabId, buildLocalSnapshot(true));
    postChannel(Object.assign({ type: 'state' }, buildLocalSnapshot(false)));
    heartbeatTimer = setInterval(() => {
      if (localPhase === 'idle') return clearInterval(heartbeatTimer);
      tx.writeOwnRecord(tabId, buildLocalSnapshot(true));
      postChannel(Object.assign({ type: 'state' }, buildLocalSnapshot(false)));
    }, HEARTBEAT_MS);
  }

  function onGenerationMessage(payload) {
    const prevPhase = localPhase, nextPhase = payload.phase === 'streaming' || payload.phase === 'pending-save' ? payload.phase : 'idle';
    const nextPromptId = typeof payload.promptId === 'string' && payload.promptId ? payload.promptId : null;
    localPhase = nextPhase; localPromptId = nextPhase === 'idle' ? null : nextPromptId;
    if (!enabled) {
      if (nextPhase === 'idle') { localStartedAt = 0; localDraftTitle = null; }
      else if (prevPhase === 'idle') localStartedAt = Date.now();
      notify({ localPhase: nextPhase, reason: payload.reason || null });
      return;
    }
    if (nextPhase !== 'idle') {
      if (prevPhase === 'idle') localStartedAt = Date.now();
      unreadLocalDone = false;
      if (localPromptId) donePrompts.delete(localPromptId);
      if (ownChromeTabId === null) resolveOwnChromeTab();
      if (!localPromptId && titleHelper) {
        titleHelper.watchDraftTitle(found => {
          if (found === localDraftTitle || localPhase === 'idle' || localPromptId) return;
          localDraftTitle = found; publishLocalState(); notify();
        });
      } else titleHelper?.stopWatchingDraft();
    } else {
      localStartedAt = 0; localDraftTitle = null; titleHelper?.stopWatchingDraft();
    }
    if (nextPhase === 'idle' && payload.saved && nextPromptId) {
      const title = currentTitle(nextPromptId);
      if (document.hidden) unreadLocalDone = true;
      postChannel({ type: 'completed', tabId, promptId: nextPromptId, title });
    }
    publishLocalState(); notify();
  }

  function prunePendingOpens() {
    const now = Date.now();
    for (const [name, item] of pendingOpens) {
      if (!item || item.win.closed || now - item.openedAt > PENDING_OPEN_TTL_MS) pendingOpens.delete(name);
    }
  }

  function sameRemoteEntry(a, b) {
    return !!a && a.phase === b.phase && a.promptId === b.promptId && a.title === b.title &&
      a.chromeTabId === b.chromeTabId && a.windowId === b.windowId;
  }

  function onChannelMessage(event) {
    if (!enabled) return;
    const data = event && event.data;
    if (!data || typeof data !== 'object' || data.tabId === tabId) return;
    if (data.type === 'hello') {
      prunePendingOpens();
      if (data.hasOpener && data.windowName && pendingOpens.has(data.windowName)) {
        const matched = pendingOpens.get(data.windowName);
        pendingOpens.delete(data.windowName);
        if (matched && !matched.win.closed) {
          childHandles.set(data.tabId, matched.win);
          if (data.windowName === WORKSPACE_NAME) workspaceTabId = data.tabId;
          postChannel({ type: 'opener-ack', from: tabId, to: data.tabId });
        }
      }
      if (localPhase !== 'idle') publishLocalState();
      return;
    }
    if (data.type === 'opener-ack' && data.to === tabId) { openerTabId = data.from; return; }
    if (data.type === 'bye') {
      if (workspaceTabId === data.tabId) workspaceTabId = null;
      if (remoteTabs.delete(data.tabId)) { childHandles.delete(data.tabId); notify(); }
      return;
    }
    if (data.type === 'state') {
      if (data.phase === 'streaming' || data.phase === 'pending-save') {
        const clean = tx.sanitizeRemoteEntry(data, titleHelper ? titleHelper.FALLBACK_NEW : 'New chat');
        if (!clean) return;
        const prev = remoteTabs.get(clean.tabId);
        if (!prev && remoteTabs.size >= tx.MAX_REMOTE_TABS) return;
        clean.startedAt = prev?.startedAt || clean.startedAt;
        clean.lockSeenAt = prev?.lockSeenAt || 0;
        remoteTabs.set(clean.tabId, clean);
        if (clean.promptId) donePrompts.delete(clean.promptId);
        if (!sameRemoteEntry(prev, clean)) notify();
      } else if (typeof data.tabId === 'string' && remoteTabs.delete(data.tabId)) {
        notify();
      }
      return;
    }
    if (data.type === 'completed' && data.promptId) {
      remoteTabs.delete(data.tabId);
      if (promptIdOf() !== data.promptId) donePrompts.add(data.promptId);
      if (store && typeof store.refresh === 'function') {
        if (document.hidden) pendingStoreRefresh = true;
        else store.refresh();
      }
      notify({ completed: { promptId: data.promptId, title: data.title || 'Chat' } });
    }
  }

  function navigateInPlace(href) {
    try {
      history.pushState(history.state, '', href);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    } catch (_) { location.href = href; }
  }

  // 接收同源工作区 SPA 热切指令：由接收页终审忙碌态，避免冷重载 Angular 且绝不误杀生成
  function onWindowMessage(event) {
    if (!enabled) return;
    const data = event && event.data;
    if (event.origin !== location.origin || !data || data.channel !== CHANNEL_NAME) return;
    if (data.type === 'workspace:open' && typeof data.url === 'string' && typeof data.reqId === 'string') {
      const parsed = safeParseUrl(data.url);
      const valid = parsed && parsed.origin === location.origin && Date.now() <= (data.expiresAt || 0);
      const accepted = !!valid && !isLocalBusy();
      if (accepted) {
        const pid = promptIdOf(parsed.pathname);
        if (pid) donePrompts.delete(pid);
        navigateInPlace(parsed.href);
      }
      try { event.source && event.source.postMessage({ channel: CHANNEL_NAME, type: 'workspace:ack', reqId: data.reqId, ok: accepted }, location.origin); } catch (_) {}
      return;
    }
    if (data.type === 'workspace:ack' && pendingHot.has(data.reqId)) {
      const pending = pendingHot.get(data.reqId);
      pendingHot.delete(data.reqId);
      clearTimeout(pending.timer);
      if (!data.ok) notifyHotFallback(pending.url);
    }
  }

  function openFreshTab(url, preferredName) {
    const targetName = preferredName || `aip-workspace-${tabId}-${++openSeq}`;
    let opened = null;
    try { opened = window.open(url, targetName); } catch (_) { opened = null; }
    if (!opened) return null;
    if (targetName === WORKSPACE_NAME) { workspaceWin = opened; workspaceTabId = null; }
    prunePendingOpens();
    pendingOpens.set(targetName, { win: opened, openedAt: Date.now() });
    try { opened.focus(); } catch (_) {}
    return opened;
  }

  function notifyHotFallback(url) {
    notify({
      notice: {
        text: 'Workspace tab is busy — open in a new tab?', kind: 'ok',
        action: {
          label: 'Open',
          onClick: () => { if (!openFreshTab(url)) notify({ notice: { text: 'Popup blocked — allow popups for AI Studio, or use Alt+click to force switch', kind: 'error' } }); }
        }
      }
    });
  }

  function tryHotReuseWorkspace(url) {
    if (!workspaceWin || workspaceWin.closed) { workspaceWin = null; workspaceTabId = null; return false; }
    if (workspaceTabId && remoteTabs.has(workspaceTabId)) return false;
    try {
      if (!workspaceWin.location || workspaceWin.location.origin !== location.origin) {
        workspaceWin = null; workspaceTabId = null; return false;
      }
      const reqId = `h${++hotSeq}`;
      const timer = setTimeout(() => {
        if (!pendingHot.delete(reqId)) return;
        workspaceWin = null; workspaceTabId = null;
        notifyHotFallback(url);
      }, HOT_ACK_TIMEOUT_MS);
      pendingHot.set(reqId, { url, timer });
      workspaceWin.postMessage({ channel: CHANNEL_NAME, type: 'workspace:open', reqId, url, expiresAt: Date.now() + HOT_REUSE_TTL_MS }, location.origin);
      workspaceWin.focus();
      return true;
    } catch (_) { workspaceWin = null; workspaceTabId = null; return false; }
  }

  function busyRemoteTabFor(promptId) {
    if (!promptId) return null;
    const now = Date.now();
    for (const [id, entry] of remoteTabs) {
      if (!tx.isEntryFresh(entry, now)) { remoteTabs.delete(id); continue; }
      if (entry.promptId === promptId && (entry.phase === 'streaming' || entry.phase === 'pending-save')) return entry;
    }
    return null;
  }

  function tryFocusDirectHandle(remoteTabId) {
    try {
      const child = childHandles.get(remoteTabId);
      if (child && !child.closed) { child.focus(); return true; }
      if (openerTabId && openerTabId === remoteTabId && window.opener && !window.opener.closed) {
        window.opener.focus();
        return true;
      }
    } catch (_) {}
    return false;
  }

  async function focusTab(targetTabId) {
    if (targetTabId === tabId) return { ok: true, self: true };
    const entry = remoteTabs.get(targetTabId);
    if (!entry) return { ok: false, reason: 'ended' };
    if (Number.isInteger(entry.chromeTabId) && entry.chromeTabId > 0) {
      const res = await tx.sendSw({ type: 'focus-tab', chromeTabId: entry.chromeTabId, tabId: targetTabId });
      if (res && res.ok) return { ok: true };
      if (res && (res.reason === 'not-found' || res.reason === 'mismatch')) {
        remoteTabs.delete(targetTabId);
        childHandles.delete(targetTabId);
        notify();
        return { ok: false, reason: 'ended', title: entry.title };
      }
      if (res && res.reason === 'discarded') return { ok: false, reason: 'discarded', title: entry.title };
    }
    if (tryFocusDirectHandle(targetTabId)) return { ok: true, bestEffort: true };
    return { ok: false, reason: 'manual', title: entry.title };
  }

  function listActiveTabs() {
    if (!enabled) return [];
    const now = Date.now();
    const list = [];
    const local = effectiveLocalPhase();
    if (local !== 'idle') {
      const pid = localPromptId || promptIdOf();
      list.push({
        tabId, isSelf: true, phase: local, promptId: pid, title: currentTitle(pid),
        startedAt: localStartedAt || now, chromeTabId: ownChromeTabId, windowId: ownWindowId
      });
    }
    for (const [id, entry] of Array.from(remoteTabs.entries())) {
      if (!tx.isEntryFresh(entry, now)) { remoteTabs.delete(id); continue; }
      if (entry.phase !== 'streaming' && entry.phase !== 'pending-save') continue;
      list.push({
        tabId: id, isSelf: false, phase: entry.phase, promptId: entry.promptId || null,
        title: entry.title || (titleHelper ? titleHelper.FALLBACK_NEW : 'New chat'),
        startedAt: entry.startedAt || entry.updatedAt || now,
        chromeTabId: Number.isInteger(entry.chromeTabId) ? entry.chromeTabId : null,
        windowId: Number.isInteger(entry.windowId) ? entry.windowId : null
      });
    }
    list.sort((a, b) => (a.startedAt - b.startedAt) || a.tabId.localeCompare(b.tabId));
    return list;
  }

  function canUsePrimaryWorkspaceName() {
    if (ownWindowName() === WORKSPACE_NAME) return false;
    for (const entry of remoteTabs.values()) {
      if (entry.windowName === WORKSPACE_NAME && (entry.phase === 'streaming' || entry.phase === 'pending-save')) return false;
    }
    return true;
  }

  function interceptNavigation(url, targetPromptId, event) {
    if (!enabled) return { handled: false };
    if (event && (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.button > 0)) return { handled: false };
    const parsed = safeParseUrl(url);
    const targetId = targetPromptId || (parsed ? promptIdOf(parsed.pathname) : null);
    const currentId = promptIdOf();

    const owner = busyRemoteTabFor(targetId);
    if (owner) {
      const now = Date.now();
      if (confirmBypassId === targetId && now - confirmBypassAt < CONFIRM_BYPASS_MS) {
        confirmBypassId = null;
      } else if (Number.isInteger(owner.chromeTabId) && owner.chromeTabId > 0) {
        focusTab(owner.tabId).then(res => {
          if (res && res.ok) return;
          confirmBypassId = targetId;
          confirmBypassAt = Date.now();
          notify({ notice: { text: 'Generating in another tab — switch there, or click again to open here', kind: 'ok' } });
        });
        return { handled: true };
      } else if (tryFocusDirectHandle(owner.tabId)) {
        return { handled: true };
      } else {
        confirmBypassId = targetId;
        confirmBypassAt = now;
        return { handled: true, notice: 'Generating in another tab — switch there, or click again to open here', kind: 'ok' };
      }
    }

    if (!isLocalBusy()) return { handled: false };
    if (targetId && targetId === currentId) return { handled: true };

    syncWindowName();
    if (tryHotReuseWorkspace(parsed ? parsed.href : url)) {
      return { handled: true, notice: 'Switched in workspace tab so this chat keeps generating', kind: 'ok' };
    }
    const opened = openFreshTab(parsed ? parsed.href : url, canUsePrimaryWorkspaceName() ? WORKSPACE_NAME : null);
    if (!opened) {
      return { handled: true, notice: 'Popup blocked — allow popups for AI Studio, or use Alt+click to force switch', kind: 'error' };
    }
    return { handled: true, notice: 'Opened in another tab so this chat keeps generating', kind: 'ok' };
  }

  function statusOf(promptId, localPhaseSnapshot) {
    if (!promptId) return null;
    const local = localPhaseSnapshot !== undefined ? localPhaseSnapshot : effectiveLocalPhase();
    const curId = localPromptId || promptIdOf();
    if (local !== 'idle' && curId === promptId) return local;
    const owner = busyRemoteTabFor(promptId);
    if (owner) return owner.phase;
    return donePrompts.has(promptId) ? 'done' : null;
  }

  function clearDone(promptId) { if (promptId && donePrompts.delete(promptId)) notify(); }

  function onNativeNavClick(event) {
    if (!enabled || !isLocalBusy() || event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('.aip-row-link') || target.closest('.aip-drawer-history') || target.closest('.aip-active-btn')) return;
    const link = target.closest('ms-navbar-v2 a[href]');
    if (!link || link.target === '_blank') return;
    const href = link.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    const parsed = safeParseUrl(link.href);
    if (!parsed || parsed.origin !== location.origin) return;
    if (event.altKey) {
      event.preventDefault(); event.stopImmediatePropagation(); navigateInPlace(parsed.href); return;
    }
    const outcome = interceptNavigation(parsed.href, promptIdOf(parsed.pathname), event);
    if (!outcome.handled) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (outcome.notice) notify({ notice: { text: outcome.notice, kind: outcome.kind || 'ok' } });
  }

  function init() {
    if (initialized) return;
    initialized = true;
    try {
      isWorkspaceTab = ownWindowName() === WORKSPACE_NAME || sessionStorage.getItem(WS_SESSION_KEY) === '1';
      if (isWorkspaceTab) sessionStorage.setItem(WS_SESSION_KEY, '1');
    } catch (_) {}
    tx.acquireAliveLock(tabId); tx.loadInitialRemoteTabs(tabId, remoteTabs); pruneLocks();
    tx.registerVerifyListener(tabId); resolveOwnChromeTab();
    protocol.receive(protocol.GENERATION, onGenerationMessage);
    window.addEventListener('message', onWindowMessage);
    channel = tx.openChannel(onChannelMessage);
    if (channel) postChannel(helloPayload());
    window.addEventListener('beforeunload', event => { if (enabled && isLocalBusy()) { event.preventDefault(); event.returnValue = ''; } });
    window.addEventListener('pagehide', () => { clearInterval(heartbeatTimer); tx.writeOwnRecord(tabId, null); postChannel({ type: 'bye', tabId }); });
    window.addEventListener('pageshow', event => { if (!event?.persisted || !enabled) return; tx.loadInitialRemoteTabs(tabId, remoteTabs); pruneLocks(); postChannel(helloPayload()); if (localPhase !== 'idle') publishLocalState(); });
    document.addEventListener('visibilitychange', () => {
      if (!enabled || document.hidden) return;
      if (unreadLocalDone) { unreadLocalDone = false; syncDocumentTitle(); }
      if (pendingStoreRefresh) { pendingStoreRefresh = false; store?.refresh?.(); }
      pruneLocks();
    });
    document.addEventListener('click', onNativeNavClick, true);
  }

  function setEnabled(on) {
    const next = !!on;
    if (next === enabled) { if (next && !initialized) init(); return; }
    enabled = next;
    if (!enabled) {
      clearInterval(heartbeatTimer); heartbeatTimer = 0;
      tx.writeOwnRecord(tabId, null); postChannel({ type: 'bye', tabId });
      titleHelper?.stopWatchingDraft(); titleHelper?.syncDocumentTitle({ phase: 'idle', unreadDone: false, customTitle: null });
    } else if (!initialized) { init(); }
    else { postChannel(helloPayload()); localPhase !== 'idle' ? publishLocalState() : syncDocumentTitle(); }
    notify();
  }

  return {
    KEY_PREFIX, WORKSPACE_NAME, SW_CHANNEL, init, setEnabled, getLocalPhase: effectiveLocalPhase, isLocalBusy,
    statusOf, clearDone, listActiveTabs, focusTab, interceptNavigation,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  };
})();

/**
 * AI Studio Plus - Sidebar Shared
 * ISOLATED 世界。侧栏模块共用的常量、文案字典、DOM/路由/状态辅助与拦截器 RPC 工具。
 * 挂载到 globalThis.__AIPSidebarParts.shared，由 sidebar.js 组装后统一清理。
 */
globalThis.__AIPSidebarParts = globalThis.__AIPSidebarParts || {};

globalThis.__AIPSidebarParts.shared = (() => {
  const protocol = globalThis.AIPProtocol;
  const NAV = 'ms-navbar-v2', LIST = 'ms-nav-items-main-v2';
  const ROUTE = /^\/prompts\/(?!new_chat(?:\/|$))([A-Za-z0-9_-]{1,128})(?:[/?#]|$)/;
  const PAGE_PACING_MS = protocol.PAGE_PACING_MS;
  const PREFETCH_PX = 480, SEARCH_DEBOUNCE_MS = 120, LONG_PRESS_MS = 500, LONG_PRESS_DISTANCE = 8;
  const NOTICE_MS = 4500, ACTION_TIMEOUT_MS = 45000, SHARE_WAIT_MS = 15000, STICKY_TITLE_PX = 24;
  const NATIVE_ITEM = 'ms-button-borderless';
  const FOREIGN = '[class*="gv-"], [id^="gv-"], [data-gv-component], [data-gv-layer], [data-gv-plugin]';
  const EDIT_TITLE_BUTTON = 'button[aria-label="Edit prompt title and description"]';
  const HEADER_BAND_PX = 64;

  const TEXT = {
    history: 'Chat history', chatList: 'Chat list', search: 'Search', clear: 'Clear',
    newChat: 'New chat', drawer: 'Explore & Build & Manage', drawerExplore: 'Explore', drawerHistory: 'History',
    untitled: 'Untitled chat', loading: 'Loading chats…', loadingMore: 'Loading more…',
    searching: 'Searching older chats…', done: 'End of history', empty: 'No chats yet',
    noMatch: 'No matching chats', retry: 'Retry', rename: 'Rename chat', emptyTitle: 'Enter a title',
    more: 'More options', menu: 'Chat actions', busy: 'Working — try again in a moment',
    confirmTitle: 'Move to trash?', confirmBody: 'It will be permanently deleted after 30 days.',
    confirmBodies: 'They will be permanently deleted after 30 days.', confirmCancel: 'Cancel', confirmDelete: 'Delete',
    renamed: 'Renamed', copied: 'Copy created', copyPrefix: 'Copy of ',
    pin: 'Pin', unpin: 'Unpin', pinned: 'Pinned', unpinned: 'Unpinned',
    activeGroup: 'Running', activeGenerating: 'Generating', activeSaving: 'Saving',
    activeHere: 'Here', activeUntitled: 'New chat',
    activeEnded: 'That chat already finished or closed',
    activeManual: title => `Switch to "${title}" in your browser tab bar`,
    pinLimit: limit => `Pin limit reached (${limit})`,
    pinFailed: "Couldn't save pinned chats",
    copyUnknown: 'Copy status is unknown — check your chats before trying again',
    deleted: 'Moved to trash. Restore it from Google Drive within 30 days.',
    selectChats: 'Select chats', exitSelection: 'Exit selection',
    selectRow: title => `Select ${title}`,
    selectedCount: (count, hidden) => (hidden ? `${count} selected (${hidden} hidden)` : `${count} selected`),
    uncertainTitle: 'Refresh History or deselect chats with unknown results before retrying.',
    batchTitle: count => `Move ${count} ${count === 1 ? 'chat' : 'chats'} to trash?`,
    batchHidden: hidden => `${hidden} selected ${hidden === 1 ? 'chat is' : 'chats are'} hidden by search.`,
    batchOpenIncluded: 'The open chat is included.',
    deletingProgress: (index, total) => `Deleting ${index}/${total}…`,
    batchDeleted: count => `${count} ${count === 1 ? 'chat' : 'chats'} moved to trash.`,
    batchPartialUnknown: count => `${count} moved to trash. Some results are unknown; refresh History before retrying.`,
    batchPartialFailed: (removed, failed) => `${removed} moved to trash; ${failed} failed. Select Delete to retry.`,
    errors: {
      network: "Couldn't load chats — check your connection", http: "Couldn't load chats",
      unauthorized: 'Your session expired — refresh the page', 'rate-limited': 'Too many requests — try again shortly',
      unrecognized: 'AI Studio changed its chat list — this extension needs an update', unknown: "Couldn't load chats"
    },
    failed: {
      rename: "Couldn't rename this chat", copy: "Couldn't make a copy",
      delete: "Couldn't delete this chat", share: "Couldn't open Share — use the History menu"
    },
    reason: {
      network: 'check your connection and try again', timeout: 'it took too long, so try again',
      unauthorized: 'your session expired, so refresh the page', 'rate-limited': 'too many requests, so try again shortly',
      'not-found': 'it no longer exists', unparseable: "AI Studio's response wasn't recognized",
      invalid: "that title can't be used", unknown: 'try again'
    }
  };

  const MENU = [
    { action: 'rename', label: 'Rename', icon: 'edit' },
    { action: 'pin', label: 'Pin', icon: 'keep' },
    { action: 'share', label: 'Share', icon: 'share' },
    { action: 'copy', label: 'Make a copy', icon: 'content_copy' },
    { action: 'select', label: 'Select', icon: 'checklist' },
    { action: 'delete', label: 'Delete', icon: 'delete' }
  ];

  function element(tag, className, text, attrs, children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'role' || key.includes('-')) node.setAttribute(key, value);
        else node[key] = value;
      }
    }
    if (children) node.append(...children);
    return node;
  }

  const icon = (name, className) => element(
    'span', className ? `material-symbols-outlined notranslate ${className}` : 'material-symbols-outlined notranslate',
    name, { 'aria-hidden': 'true' }
  );
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rowOf = (target, selector) => (target instanceof Element ? target.closest(selector) : null);
  const linkOf = row => row?.querySelector('.aip-row-link') || null;
  const menuButtonOf = row => row?.querySelector('.aip-row-menu') || null;
  const checkboxOf = row => row?.querySelector('.aip-row-checkbox') || null;
  const rowTitle = row => linkOf(row)?.title || '';
  const isComposing = event => (protocol.isImeComposing ? protocol.isImeComposing(event) : !!(event && (event.isComposing || event.keyCode === 229)));

  function place(parent, node, previous) {
    const target = previous ? previous.nextSibling : parent.firstChild;
    if (target !== node) parent.insertBefore(node, target);
  }

  function exploreAnchor(list) {
    const link = list.querySelector('a[href="/prompts/new_chat"], a[href="/library"]');
    for (let node = link; node; node = node.parentElement) if (node.parentElement === list) return node;
    return null;
  }

  function captureAnchor(scroll, skipId) {
    if (scroll.scrollTop <= 0) return null;
    const top = scroll.getBoundingClientRect().top;
    for (const row of scroll.querySelectorAll('.aip-row')) {
      if (row.hidden || (skipId && row.dataset.id === skipId)) continue;
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) return { row, offset: rect.top - top };
    }
    return null;
  }

  function restoreAnchor(scroll, anchor) {
    if (!anchor || !anchor.row.isConnected || anchor.row.hidden) return;
    const shift = anchor.row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - anchor.offset;
    if (shift) scroll.scrollTop += shift;
  }

  function reveal(scroll, row) {
    const box = scroll.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (rect.top < box.top + STICKY_TITLE_PX) scroll.scrollTop += rect.top - box.top - STICKY_TITLE_PX;
    else if (rect.bottom > box.bottom) scroll.scrollTop += rect.bottom - box.bottom;
  }

  function statusFor(view) {
    if (view.error) {
      const text = TEXT.errors[view.error.code] || TEXT.errors.unknown;
      return view.error.code === 'no-template' ? { kind: 'waiting', text: TEXT.loading, spinner: true } : { kind: 'error', text, retry: true };
    }
    if (!view.live) return { kind: 'waiting', text: TEXT.loading, spinner: true };
    if (view.loading) return { kind: 'loading', text: view.query ? TEXT.searching : TEXT.loadingMore, spinner: true };
    if (!view.shown) return { kind: 'empty', text: view.total ? TEXT.noMatch : TEXT.empty };
    return view.hasMore ? { kind: 'idle', text: '' } : { kind: 'done', text: TEXT.done };
  }

  function navigate(url) {
    const target = new URL(url, location.href);
    if (target.pathname === location.pathname && target.search === location.search) return;
    try {
      history.pushState(history.state, '', target.href);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    } catch (_) { location.href = target.href; }
  }

  function currentPromptId() {
    const match = ROUTE.exec(location.pathname);
    return match ? match[1] : null;
  }

  // 优先在触发点右侧展开，空间不足时切到左侧并限制在可视区域内。
  function positionPopup(panel, anchor) {
    const width = panel.offsetWidth, height = panel.offsetHeight, margin = 4;
    const right = anchor.right + margin;
    const left = right + width <= window.innerWidth - margin ? right : anchor.left - width - margin;
    panel.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
    panel.style.top = `${Math.max(margin, Math.min(anchor.top, window.innerHeight - height - margin))}px`;
  }

  function requestAction(state, action, extra) {
    return new Promise(resolve => {
      const requestId = `a${++state.actionSeq}`;
      let settled = false;
      const stop = protocol.receive(protocol.RESULT, payload => {
        if (payload.requestId !== requestId || settled) return;
        settled = true; clearTimeout(timer); stop();
        resolve({ ok: payload.ok === true, code: payload.ok === true ? null : (payload.code || 'unknown') });
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true; stop();
        resolve({ ok: false, code: 'timeout' });
      }, ACTION_TIMEOUT_MS);
      protocol.send(protocol.ACTION, Object.assign({ requestId, action }, extra));
    });
  }

  function failure(action, code) {
    if (action === 'copy' && (code === 'timeout' || code === 'network')) return TEXT.copyUnknown;
    return `${TEXT.failed[action]} — ${TEXT.reason[code] || TEXT.reason.unknown}.`;
  }

  function notice(state, text, kind, action) {
    clearTimeout(state.noticeTimer);
    state.notice.dataset.kind = kind;
    state.notice.classList.toggle('is-interactive', !!action);
    if (action && action.label && typeof action.onClick === 'function') {
      const btn = element('button', 'aip-notice-action', action.label, { type: 'button' });
      btn.addEventListener('click', event => {
        clearTimeout(state.noticeTimer);
        state.notice.hidden = true;
        action.onClick(event);
      });
      state.notice.replaceChildren(element('span', 'aip-notice-text', text), btn);
    } else {
      state.notice.textContent = text;
    }
    state.notice.hidden = false;
    state.noticeTimer = setTimeout(() => { state.notice.hidden = true; }, action ? 8000 : NOTICE_MS);
  }

  function patchPageTitle(from, to) {
    const header = document.querySelector('ms-header') || document.querySelector('ms-app');
    if (header) {
      const nav = document.querySelector(NAV);
      const navRight = nav ? Math.max(0, nav.getBoundingClientRect().right) : 0;
      const edit = document.querySelector(EDIT_TITLE_BUTTON);
      const edge = edit ? edit.getBoundingClientRect().left : Infinity;
      for (const node of header.querySelectorAll('*')) {
        if (node.children.length || node.textContent !== from) continue;
        const rect = node.getBoundingClientRect();
        if (rect.top >= 0 && rect.bottom <= HEADER_BAND_PX && rect.left >= navRight && rect.right <= edge) node.textContent = to;
      }
    }
    if (from && document.title.startsWith(from)) document.title = to + document.title.slice(from.length);
  }

  return {
    NAV, LIST, ROUTE, PAGE_PACING_MS, PREFETCH_PX, SEARCH_DEBOUNCE_MS, LONG_PRESS_MS, LONG_PRESS_DISTANCE,
    NOTICE_MS, ACTION_TIMEOUT_MS, SHARE_WAIT_MS, STICKY_TITLE_PX, NATIVE_ITEM, FOREIGN, EDIT_TITLE_BUTTON,
    HEADER_BAND_PX, TEXT, MENU, element, icon, delay, rowOf, linkOf, menuButtonOf,
    checkboxOf, rowTitle, isComposing, place, exploreAnchor, captureAnchor, restoreAnchor, reveal,
    statusFor, navigate, currentPromptId, positionPopup, requestAction, failure, notice, patchPageTitle
  };
})();

/**
 * AI Studio Plus - Sidebar Active (Running) Sessions Group
 * ISOLATED 世界。在侧栏顶部（Pinned 之上）按 tabId 渲染所有并发生成 / 待落盘会话，
 * 点击远端行通过零权限 Service Worker 精准切标签，零导航、零重载、零干扰在途生成。
 */
globalThis.__AIPSidebarParts = globalThis.__AIPSidebarParts || {};

globalThis.__AIPSidebarParts.createActive = function createActive(ctx) {
  const { TEXT, element, place } = globalThis.__AIPSidebarParts.shared;
  const { state } = ctx;
  const guard = globalThis.AIPGenerationGuard || null;

  const rows = new Map(); // tabId -> row element
  let groupEl = null;

  function ensureGroup() {
    if (groupEl && groupEl.isConnected) return groupEl;
    rows.clear();
    const titleId = 'aip-group-active';
    groupEl = element('div', 'aip-group aip-active-group', null, { role: 'group', 'aria-labelledby': titleId }, [
      element('div', 'aip-group-title', TEXT.activeGroup, { id: titleId })
    ]);
    groupEl.dataset.group = 'active';
    groupEl.hidden = true;
    return groupEl;
  }

  function statusLabel(phase) {
    return phase === 'pending-save' ? TEXT.activeSaving : TEXT.activeGenerating;
  }

  function onRowClick(event) {
    if (event && event.isTrusted === false) return;
    const btn = event.currentTarget;
    const row = btn.closest('.aip-active-row');
    const targetTabId = row?.dataset.tabId;
    if (!targetTabId || !guard) return;
    if (row.dataset.self === 'true') return;
    btn.disabled = true;
    Promise.resolve(guard.focusTab(targetTabId)).then(res => {
      btn.disabled = false;
      if (res && res.ok) return;
      render();
      if (res && res.reason === 'ended') {
        ctx.notice(TEXT.activeEnded, 'ok');
      } else if (res && res.reason === 'discarded') {
        ctx.notice(TEXT.activeManual(res.title || row.dataset.title || TEXT.activeUntitled), 'ok');
      } else {
        ctx.notice(TEXT.activeManual((res && res.title) || row.dataset.title || TEXT.activeUntitled), 'ok');
      }
    }, () => { btn.disabled = false; });
  }

  function buildRow(entry) {
    const titleEl = element('span', 'aip-active-title');
    const badgeEl = element('span', 'aip-active-here', TEXT.activeHere);
    const dotEl = element('span', 'aip-active-dot', null, { 'aria-hidden': 'true' });
    const btn = element('button', 'aip-active-btn', null, { type: 'button' }, [dotEl, titleEl, badgeEl]);
    btn.addEventListener('click', onRowClick);
    const row = element('div', 'aip-active-row', null, null, [btn]);
    row.dataset.tabId = entry.tabId;
    return syncRow(row, entry);
  }

  function syncRow(row, entry) {
    const label = entry.title || TEXT.activeUntitled;
    const phaseText = statusLabel(entry.phase);
    const isSelf = !!entry.isSelf;
    row.dataset.phase = entry.phase;
    row.dataset.self = String(isSelf);
    row.dataset.title = label;
    if (entry.promptId) row.dataset.promptId = entry.promptId;
    else delete row.dataset.promptId;
    row.classList.toggle('is-current', isSelf);
    const btn = row.firstElementChild;
    const titleEl = btn.querySelector('.aip-active-title');
    const badgeEl = btn.querySelector('.aip-active-here');
    if (titleEl.textContent !== label) titleEl.textContent = label;
    badgeEl.hidden = !isSelf;
    const fullTip = isSelf ? `${label} (${phaseText}, ${TEXT.activeHere})` : `${label} (${phaseText})`;
    if (btn.title !== fullTip) btn.title = fullTip;
    btn.setAttribute('aria-label', fullTip);
    if (isSelf) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
    return row;
  }

  function getActiveEntries() {
    if (!guard || typeof guard.listActiveTabs !== 'function') return [];
    return guard.listActiveTabs();
  }

  function getVisibleEntries() {
    if (state.selecting) return [];
    const all = getActiveEntries();
    const query = (state.view?.query || '').trim().toLowerCase();
    return query ? all.filter(e => String(e.title || '').toLowerCase().includes(query)) : all;
  }

  function getActivePromptIds() {
    const ids = new Set();
    for (const entry of getVisibleEntries()) {
      if (entry.promptId) ids.add(entry.promptId);
    }
    return ids;
  }

  function render() {
    if (!state.scroll || !state.scroll.isConnected) return null;
    const group = ensureGroup();
    const visible = getVisibleEntries();

    if (!visible.length) {
      const hadFocus = group.contains(document.activeElement);
      group.hidden = true;
      for (const row of rows.values()) row.remove();
      rows.clear();
      if (hadFocus && state.scroll.isConnected) state.scroll.focus({ preventScroll: true });
      return null;
    }

    const focusedRow = group.contains(document.activeElement) ? document.activeElement.closest('.aip-active-row') : null;
    const focusedTabId = focusedRow?.dataset.tabId || null;
    const prevOrder = Array.from(rows.keys());

    place(state.scroll, group, null);
    group.hidden = false;

    const seen = new Set();
    let previous = group.firstChild;
    for (const entry of visible) {
      seen.add(entry.tabId);
      const row = rows.has(entry.tabId) ? syncRow(rows.get(entry.tabId), entry) : buildRow(entry);
      rows.set(entry.tabId, row);
      place(group, row, previous);
      previous = row;
    }
    for (const [id, row] of rows) {
      if (!seen.has(id)) {
        row.remove();
        rows.delete(id);
      }
    }

    if (focusedTabId && !seen.has(focusedTabId)) {
      const oldIdx = prevOrder.indexOf(focusedTabId);
      const nextEntry = visible[Math.min(Math.max(oldIdx, 0), visible.length - 1)];
      const nextBtn = nextEntry ? rows.get(nextEntry.tabId)?.firstElementChild : null;
      (nextBtn || state.scroll).focus({ preventScroll: true });
    }
    return group;
  }

  function reset() {
    rows.clear();
    groupEl = null;
  }

  return { render, reset, getActivePromptIds };
};

/**
 * AI Studio Plus - Sidebar Inline Rename
 * ISOLATED 世界。负责历史会话行的原位重命名：双击 / F2 / 菜单触发，
 * Enter 提交、Esc 取消、失焦保存，并处理 IME 组字态与无标题会话重命名。
 */
globalThis.__AIPSidebarParts = globalThis.__AIPSidebarParts || {};

globalThis.__AIPSidebarParts.createEdit = function createEdit(ctx) {
  const {
    TEXT, element, linkOf, isComposing, currentPromptId, requestAction, failure, patchPageTitle
  } = globalThis.__AIPSidebarParts.shared;
  const { state, store } = ctx;

  function startEdit(row, select) {
    if (state.edit) {
      if (state.edit.row === row) return;
      commitEdit(state.edit);
      return;
    }
    ctx.menu.closeMenu();
    const id = row.dataset.id;
    const link = linkOf(row);
    if (!link) return;
    const input = element('input', 'aip-row-edit');
    input.type = 'text';
    input.value = link.title;
    input.setAttribute('aria-label', TEXT.rename);
    input.autocomplete = 'off';
    input.spellcheck = false;
    row.classList.add('is-editing');
    link.hidden = true;
    row.appendChild(input);
    const original = store.titleOf(id) ?? '';
    state.edit = { id, row, input, original, before: link.title, hadTitle: original !== '', saving: false };
    input.addEventListener('keydown', onEditKeydown);
    input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
    input.focus({ preventScroll: true });
    if (select) input.select();
  }

  // 把一行恢复成普通行。之前它是否在保存不受影响：请求的结果回来后由 commitEdit 收尾。
  function teardownEdit(edit) {
    edit.input.remove();
    edit.row.classList.remove('is-editing');
    const link = linkOf(edit.row);
    if (link) link.hidden = false;
    ctx.syncRow(edit.row, { title: store.titleOf(edit.id) ?? edit.before });
  }

  function endEdit() {
    const edit = state.edit;
    if (!edit) return;
    const refocus = document.activeElement === edit.input;   // 只有焦点还在输入框里 (Enter / Esc) 才归还焦点
    state.edit = null;
    teardownEdit(edit);
    if (refocus) linkOf(edit.row)?.focus({ preventScroll: true });
  }

  function cancelEdit() {
    const edit = state.edit;
    if (!edit) return;
    store.rename(edit.id, edit.original);
    endEdit();
  }

  function onEditKeydown(event) {
    if (isComposing(event)) return;                          // 输入法组字选词：保持编辑状态
    if (state.edit?.saving) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commitEdit(state.edit);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelEdit();
    }
  }

  function onEditBlur(event) {
    const edit = state.edit;
    if (edit && edit.input === event.target && !edit.saving) commitEdit(edit);
  }

  async function commitEdit(edit) {
    if (!edit || state.edit !== edit || edit.saving) return;
    const title = edit.input.value.replace(/\s+/g, ' ').trim();
    if (!title) {
      edit.input.setAttribute('aria-invalid', 'true');
      ctx.notice(TEXT.emptyTitle, 'error');
      return;
    }
    if (title === edit.before && edit.hadTitle) return endEdit();
    const wasOpen = currentPromptId() === edit.id;
    edit.saving = true;
    state.busy = true;
    edit.input.readOnly = true;
    edit.input.setAttribute('aria-busy', 'true');
    store.rename(edit.id, title);                              // 先按新标题显示
    const outcome = await requestAction(state, 'rename', { id: edit.id, title });
    state.busy = false;
    if (!outcome.ok) store.rename(edit.id, edit.original);     // 没保存成功：列表里改回原名
    if (state.edit !== edit) return;                           // 期间这一行已经退出了编辑
    edit.saving = false;
    edit.input.readOnly = false;
    edit.input.removeAttribute('aria-busy');
    if (outcome.ok) {
      if (wasOpen) patchPageTitle(edit.before, title);
      endEdit();
      ctx.notice(TEXT.renamed, 'ok');
    } else {
      ctx.notice(failure('rename', outcome.code), 'error');
    }
  }

  return { startEdit, teardownEdit, endEdit, cancelEdit, onEditKeydown, onEditBlur, commitEdit };
};

/**
 * AI Studio Plus - Sidebar Multi-Select & Batch Delete
 * ISOLATED 世界。负责长按进入多选、选中状态渲染、键盘快捷键与批量删除确认流，
 * 包括搜索隐藏项计数与网络超时后的不确定项隔离。
 */
globalThis.__AIPSidebarParts = globalThis.__AIPSidebarParts || {};

globalThis.__AIPSidebarParts.createSelection = function createSelection(ctx) {
  const {
    LONG_PRESS_MS, LONG_PRESS_DISTANCE, TEXT, element, rowOf, linkOf, checkboxOf,
    isComposing, navigate, currentPromptId, positionPopup, requestAction
  } = globalThis.__AIPSidebarParts.shared;
  const { state, store } = ctx;
  const guard = globalThis.AIPGenerationGuard || null;
  const isGenerating = id => {
    const st = guard && id ? guard.statusOf(id) : null;
    return st === 'streaming' || st === 'pending-save';
  };

  function hiddenSelectedCount() {
    if (!state.selected.size || !state.view) return 0;
    const shown = new Set(state.view.groups.flatMap(group => group.items.map(item => item.id)));
    let hidden = 0;
    for (const id of state.selected) {
      if (!shown.has(id)) hidden += 1;
    }
    return hidden;
  }

  // 多选状态独立于当前会话；搜索只过滤显示，不改变选中的 ID。
  function renderSelection() {
    if (!state.root) return;
    for (const id of Array.from(state.selected)) {
      if (isGenerating(id)) state.selected.delete(id);
    }
    state.root.classList.toggle('is-selecting', state.selecting);
    state.selectStart.hidden = state.selecting;
    state.selectStart.disabled = !state.view?.shown;
    state.selectionBar.hidden = !state.selecting;
    state.selectionCount.textContent = TEXT.selectedCount(state.selected.size, hiddenSelectedCount());
    state.selectionDelete.disabled = !state.selected.size || state.busy || state.uncertain.size > 0;
    state.selectionDelete.title = state.uncertain.size ? TEXT.uncertainTitle : '';
    state.selectionExit.disabled = state.busy;
    for (const [id, row] of state.rows) {
      const busyRow = isGenerating(id);
      const checkbox = checkboxOf(row);
      if (checkbox) {
        checkbox.checked = state.selected.has(id);
        checkbox.disabled = state.busy || busyRow;
        checkbox.tabIndex = state.selecting && !busyRow ? 0 : -1;
      }
      const link = linkOf(row);
      if (link) link.tabIndex = state.selecting ? -1 : 0;
      if (state.uncertain.has(id)) row.dataset.uncertain = 'true';
      else delete row.dataset.uncertain;
    }
  }

  function enterSelection(id) {
    if (state.busy) return ctx.notice(TEXT.busy, 'error');
    if (state.edit) {
      ctx.edit.commitEdit(state.edit);
      return;
    }
    ctx.menu.closeMenu();
    state.selecting = true;
    if (id && !isGenerating(id)) state.selected.add(id);
    ctx.reconcile?.();
    renderSelection();
    (id && !isGenerating(id) ? checkboxOf(state.rows.get(id)) : state.selectionExit)?.focus({ preventScroll: true });
  }

  function exitSelection() {
    if (state.busy) return;
    closeBatchDialog(false);
    state.selecting = false;
    state.selected.clear();
    state.uncertain.clear();
    ctx.reconcile?.();
    renderSelection();
    (state.selectStart.disabled ? state.input : state.selectStart).focus({ preventScroll: true });
  }

  function setSelected(id, selected) {
    if (state.busy || (selected && isGenerating(id))) return;
    if (selected) state.selected.add(id);
    else {
      state.selected.delete(id);
      state.uncertain.delete(id);
    }
    renderSelection();
  }

  // 长按达到阈值即选中；保留这次指针序列，直到松手或取消。
  function onPressStart(event) {
    if (state.selecting || state.edit || state.busy || event.button !== 0 || event.isPrimary === false ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !rowOf(event.target, '.aip-row-link')) return;
    cancelPress();
    const row = rowOf(event.target, '.aip-row');
    if (!row) return;
    const gesture = { row, pointerId: event.pointerId, x: event.clientX, y: event.clientY, activated: false };
    state.root.classList.add('is-pressing');
    row.classList.add('is-pressing');
    gesture.timer = setTimeout(() => {
      if (state.gesture !== gesture || !row.isConnected || state.selecting || state.edit || state.busy) return cancelPress();
      gesture.activated = true;
      state.root?.classList.remove('is-pressing');
      row.classList.remove('is-pressing');
      enterSelection(row.dataset.id);
    }, LONG_PRESS_MS);
    state.gesture = gesture;
  }

  function cancelPress() {
    const gesture = state.gesture;
    if (!gesture) return;
    clearTimeout(gesture.timer);
    gesture.row?.classList.remove('is-pressing');
    state.root?.classList.remove('is-pressing');
    state.gesture = null;
  }

  function onPressMove(event) {
    const gesture = state.gesture;
    if (gesture && !gesture.activated && event.pointerId === gesture.pointerId &&
        Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > LONG_PRESS_DISTANCE) cancelPress();
  }

  function onPressScroll() {
    if (state.gesture && !state.gesture.activated) cancelPress();
  }

  function onPressEnd(event) {
    const gesture = state.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (event.type === 'pointerup' && gesture.activated) {
      const suppressed = { pointerId: gesture.pointerId, row: gesture.row };
      state.suppressClick = suppressed;
      setTimeout(() => { if (state.suppressClick === suppressed) state.suppressClick = null; }, 700);
    }
    cancelPress();
  }

  function suppressLongPressClick(event) {
    const suppressed = state.suppressClick;
    if (!suppressed || event.detail === 0) return;
    const samePointer = typeof event.pointerId === 'number' && event.pointerId >= 0
      ? event.pointerId === suppressed.pointerId
      : event.composedPath().includes(suppressed.row);
    if (!samePointer) return;
    state.suppressClick = null;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onSelectionKeydown(event) {
    if (!state.selecting || isComposing(event)) return;
    if (event.key === 'Escape' && !state.busy) {
      event.preventDefault();
      exitSelection();
    } else if (event.key === 'Delete' && !event.target.matches('input:not([type="checkbox"]), textarea, [contenteditable="true"]') && !state.selectionDelete.disabled) {
      event.preventDefault();
      confirmBatchDelete();
    }
  }

  function closeBatchDialog(restoreFocus = true) {
    const dialog = state.batchDialog;
    if (!dialog) return;
    state.batchDialog = null;
    const refocus = restoreFocus && dialog.contains(document.activeElement) && state.selectionDelete?.isConnected;
    dialog.remove();
    if (refocus) state.selectionDelete.focus({ preventScroll: true });
  }

  // 确认框沿用单项删除的面板和按钮样式，明确包含被搜索隐藏的选择。
  function confirmBatchDelete() {
    if (!state.selecting || !state.selected.size || state.busy || state.uncertain.size || state.batchDialog) return;
    ctx.menu.closeMenu(undefined, false);
    const count = state.selected.size;
    const hidden = hiddenSelectedCount();
    const panel = element('div', 'aip-menu aip-batch-dialog');
    const title = element('div', 'aip-menu-confirm-title', TEXT.batchTitle(count));
    title.id = 'aip-batch-dialog-title';
    const desc = element('div', 'aip-menu-confirm-desc');
    desc.id = 'aip-batch-dialog-desc';
    desc.appendChild(element('div', 'aip-menu-confirm-text', count === 1 ? TEXT.confirmBody : TEXT.confirmBodies));
    if (hidden) desc.appendChild(element('div', 'aip-menu-confirm-text', TEXT.batchHidden(hidden)));
    if (state.selected.has(currentPromptId())) desc.appendChild(element('div', 'aip-menu-confirm-text', TEXT.batchOpenIncluded));

    panel.setAttribute('role', 'alertdialog');
    panel.setAttribute('aria-labelledby', title.id);
    panel.setAttribute('aria-describedby', desc.id);

    const box = element('div', 'aip-menu-confirm');
    const actions = element('div', 'aip-menu-confirm-actions');
    const cancel = element('button', 'aip-menu-button', TEXT.confirmCancel);
    const remove = element('button', 'aip-menu-button aip-menu-button-danger', TEXT.confirmDelete);
    cancel.type = remove.type = 'button';
    cancel.dataset.action = 'cancel';
    remove.dataset.action = 'confirm';
    cancel.addEventListener('click', () => closeBatchDialog(true));
    remove.addEventListener('click', deleteSelected);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeBatchDialog(true);
      } else if (event.key === 'Tab' && (document.activeElement === cancel || document.activeElement === remove)) {
        event.preventDefault();
        (document.activeElement === cancel ? remove : cancel).focus();
      }
    });
    actions.append(cancel, remove);
    box.append(title, desc, actions);
    panel.appendChild(box);
    document.body.appendChild(panel);
    state.batchDialog = panel;
    positionPopup(panel, state.selectionDelete.getBoundingClientRect());
    cancel.focus({ preventScroll: true });
  }

  async function deleteSelected() {
    if (state.busy || !state.batchDialog) return;
    const ids = Array.from(state.selected).filter(id => !isGenerating(id));
    if (!ids.length) { closeBatchDialog(true); renderSelection(); return; }
    const active = currentPromptId();
    let removed = 0;
    let failed = 0;
    let removedActive = false;
    closeBatchDialog(false);
    state.busy = true;
    renderSelection();
    for (const [index, id] of ids.entries()) {
      // 批删途中若某会话进入生成态，跳过删除，绝不破坏在途生成
      if (isGenerating(id)) {
        state.selected.delete(id);
        continue;
      }
      state.selectionCount.textContent = TEXT.deletingProgress(index + 1, ids.length);
      const outcome = await requestAction(state, 'delete', { id });
      if (outcome.ok) {
        state.selected.delete(id);
        state.uncertain.delete(id);
        removed += 1;
        removedActive ||= id === active;
        store.remove(id);
      } else {
        failed += 1;
        if (outcome.code === 'timeout' || outcome.code === 'network') state.uncertain.add(id);
      }
    }
    state.busy = false;
    if (state.uncertain.size) store.refresh();
    if (removedActive) navigate('/library');
    if (!failed) {
      exitSelection();
      ctx.notice(TEXT.batchDeleted(removed), 'ok');
    } else {
      renderSelection();
      state.selectionExit.focus({ preventScroll: true });
      ctx.notice(
        state.uncertain.size ? TEXT.batchPartialUnknown(removed) : TEXT.batchPartialFailed(removed, failed),
        'error'
      );
    }
  }

  return {
    renderSelection, enterSelection, exitSelection, setSelected,
    onPressStart, onPressMove, cancelPress, onPressEnd, onPressScroll,
    suppressLongPressClick, onSelectionKeydown, closeBatchDialog, confirmBatchDelete, deleteSelected
  };
};

/**
 * AI Studio Plus - Sidebar Context Menu
 * ISOLATED 世界。负责行尾三点菜单、菜单定位、单项删除确认弹窗、
 * 焦点迁移以及复用 History 页的分享动作。
 */
globalThis.__AIPSidebarParts = globalThis.__AIPSidebarParts || {};

globalThis.__AIPSidebarParts.createMenu = function createMenu(ctx) {
  const {
    MENU, SHARE_WAIT_MS, TEXT, element, icon, delay, rowOf, linkOf, menuButtonOf, rowTitle,
    navigate, currentPromptId, positionPopup, requestAction, failure
  } = globalThis.__AIPSidebarParts.shared;
  const { state, store } = ctx;

  function openMenu(row, anchor) {
    if (state.menu && state.menu.row === row) return closeMenu();
    closeMenu();
    ctx.selection.closeBatchDialog(false);
    const button = menuButtonOf(row);
    if (!button) return;
    const panel = element('div', 'aip-menu');
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', TEXT.menu);
    const pinned = store.isPinned(row.dataset.id);
    for (const base of MENU) {
      const item = base.action === 'pin' && pinned
        ? { action: 'unpin', label: TEXT.unpin, icon: 'keep_off' }
        : base;
      const entry = element('button', 'aip-menu-item');
      entry.type = 'button';
      entry.tabIndex = -1;               // 菜单内用方向键移动，见下面的 keydown
      entry.setAttribute('role', 'menuitem');
      entry.dataset.action = item.action;
      entry.append(icon(item.icon, 'aip-menu-icon'), element('span', 'aip-menu-text', item.label));
      panel.appendChild(entry);
    }
    panel.addEventListener('click', event => {
      const entry = rowOf(event.target, '[data-action]');
      if (!entry) return;
      const action = entry.dataset.action;
      if (action === 'delete') return renderConfirm();
      if (action === 'cancel') return closeMenu(undefined, true);
      runMenuAction(action === 'confirm' ? 'delete' : action);
    });
    panel.addEventListener('keydown', event => {
      const isConfirm = panel.getAttribute('role') === 'alertdialog';
      const entries = Array.from(panel.querySelectorAll('[data-action]'));
      const index = entries.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(undefined, true);
      } else if (!isConfirm && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        entries[(index + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length]?.focus();
      } else if (event.key === 'Tab') {
        if (isConfirm && entries.length >= 2) {
          event.preventDefault();
          const next = event.shiftKey ? (index <= 0 ? entries.length - 1 : index - 1) : (index + 1) % entries.length;
          entries[next]?.focus();
        } else {
          closeMenu(undefined, false);  // 焦点就要移出面板：收起菜单，不拦 Tab
        }
      }
    });
    document.body.appendChild(panel);
    state.menu = { panel, row, button, id: row.dataset.id, title: rowTitle(row), anchor };
    button.setAttribute('aria-expanded', 'true');
    positionMenu();
    panel.firstElementChild.focus({ preventScroll: true });
  }

  function positionMenu() {
    if (!state.menu) return;
    positionPopup(state.menu.panel, state.menu.anchor);
  }

  // 关闭菜单。row 给定时只关这一行的菜单；focus=false 用于焦点本来就要去别处的情况。
  function closeMenu(row, focus = true) {
    const menu = state.menu;
    if (!menu || (row && menu.row !== row)) return;
    state.menu = null;
    const refocus = focus && menu.panel.contains(document.activeElement) && menu.button.isConnected;
    menu.button.setAttribute('aria-expanded', 'false');
    menu.panel.remove();
    if (refocus) menu.button.focus({ preventScroll: true });
  }

  // 删除要确认：面板切换为 alertdialog，焦点默认落在"取消"上，回车不会误删。
  function renderConfirm() {
    const menu = state.menu;
    if (!menu) return;
    const title = element('div', 'aip-menu-confirm-title', TEXT.confirmTitle);
    title.id = 'aip-menu-confirm-title';
    const body = element('div', 'aip-menu-confirm-text', TEXT.confirmBody);
    body.id = 'aip-menu-confirm-desc';
    menu.panel.setAttribute('role', 'alertdialog');
    menu.panel.removeAttribute('aria-label');
    menu.panel.setAttribute('aria-labelledby', title.id);
    menu.panel.setAttribute('aria-describedby', body.id);

    const box = element('div', 'aip-menu-confirm');
    const actions = element('div', 'aip-menu-confirm-actions');
    const cancel = element('button', 'aip-menu-button', TEXT.confirmCancel);
    const remove = element('button', 'aip-menu-button aip-menu-button-danger', TEXT.confirmDelete);
    cancel.type = remove.type = 'button';
    cancel.dataset.action = 'cancel';
    remove.dataset.action = 'confirm';
    actions.append(cancel, remove);
    box.append(title, element('div', 'aip-menu-confirm-name', menu.title), body, actions);
    menu.panel.replaceChildren(box);
    positionMenu();
    cancel.focus({ preventScroll: true });
  }

  async function runMenuAction(action) {
    const menu = state.menu;
    if (!menu) return;
    const { id, row, title } = menu;
    closeMenu();                         // 焦点回到行尾的三点按钮
    if (action === 'rename') return ctx.edit.startEdit(row, true);
    if (action === 'pin' || action === 'unpin') {
      state.anchorSkipId = id;
      if (action === 'pin') {
        const outcome = store.pin(id);
        if (!outcome.ok) {
          const limit = globalThis.AIPPinStore ? globalThis.AIPPinStore.PIN_LIMIT : 50;
          return ctx.notice(outcome.reason === 'limit' ? TEXT.pinLimit(limit) : TEXT.pinFailed, 'error');
        }
        return ctx.notice(TEXT.pinned, 'ok');
      }
      store.unpin(id);
      return ctx.notice(TEXT.unpinned, 'ok');
    }
    if (action === 'share') return shareChat(row);
    if (action === 'select') return ctx.selection.enterSelection(id);
    if (action !== 'copy' && action !== 'delete') return;
    const genStatus = action === 'delete' && globalThis.AIPGenerationGuard ? globalThis.AIPGenerationGuard.statusOf(id) : null;
    if (genStatus === 'streaming' || genStatus === 'pending-save') return ctx.notice('Wait for generation to finish before deleting', 'ok');
    if (state.busy) return ctx.notice(TEXT.busy, 'error');
    state.busy = true;
    const outcome = action === 'copy'
      ? await requestAction(state, 'copy', { id, title: `${TEXT.copyPrefix}${title}` })
      : await requestAction(state, 'delete', { id });
    state.busy = false;
    if (!outcome.ok) return ctx.notice(failure(action, outcome.code), 'error');
    if (action === 'copy') return ctx.notice(TEXT.copied, 'ok');
    focusNeighbor(row);
    store.remove(id);
    ctx.notice(TEXT.deleted, 'ok');
    if (currentPromptId() === id) navigate('/library');     // 官方行为：删掉当前会话后回到 History 页
  }

  // 某一行要消失时，把键盘焦点挪到相邻的一行上。
  function focusNeighbor(row) {
    const rows = Array.from(state.scroll.querySelectorAll('.aip-row:not([hidden])'));
    const index = rows.indexOf(row);
    linkOf(rows[index + 1] || rows[index - 1])?.focus({ preventScroll: true });
  }

  // 复用 History 中目标会话的分享入口，打开 Google Drive 的共享对话框。
  async function shareChat(row) {
    if (globalThis.AIPGenerationGuard?.isLocalBusy()) {
      return ctx.notice('Wait for generation to finish before sharing', 'error');
    }
    const id = row.dataset.id;
    navigate('/library');
    const deadline = Date.now() + SHARE_WAIT_MS;
    while (Date.now() < deadline) {
      if (location.pathname !== '/library') break;
      const link = document.querySelector(`tr a[href="/prompts/${id}"]`);
      const more = link?.closest('tr')?.querySelector('button[aria-label="More options"]');
      if (more) {
        more.click();
        await delay(100);
        if (location.pathname !== '/library') break;
        const entry = Array.from(document.querySelectorAll('[role="menuitem"]'))
          .find(node => node.textContent.trim().replace(/\s+/g, ' ').endsWith('Share') && node.getBoundingClientRect().width);
        if (entry && !entry.disabled && entry.getAttribute('aria-disabled') !== 'true') return entry.click();
        break;
      }
      await delay(200);
    }
    ctx.notice(TEXT.failed.share, 'error');
  }

  return { openMenu, closeMenu, positionMenu, renderConfirm, runMenuAction, focusNeighbor, shareChat };
};

/**
 * AI Studio Plus - Sidebar UI Coordinator
 * ISOLATED 世界。把时间分组的历史会话流嵌进原生导航 (ms-navbar-v2)，
 * 并协调内联重命名 (sidebar-edit)、多选批量删除 (sidebar-selection) 与三点菜单 (sidebar-menu)。
 * 所有节点都用 DOM API 构建，不用 innerHTML：站点启用了 Trusted Types，赋字符串会直接抛错。
 */
globalThis.AIPSidebarUI = (() => {
  const store = globalThis.AIPHistoryStore;
  const protocol = globalThis.AIPProtocol;
  const guard = globalThis.AIPGenerationGuard || null;
  const parts = globalThis.__AIPSidebarParts;
  const {
    NAV, LIST, PAGE_PACING_MS, PREFETCH_PX, SEARCH_DEBOUNCE_MS, NATIVE_ITEM, FOREIGN, TEXT,
    element, icon, rowOf, linkOf, checkboxOf, isComposing, place, exploreAnchor,
    captureAnchor, restoreAnchor, reveal, statusFor, navigate, currentPromptId, notice: showNotice
  } = parts.shared;

  const state = {
    nav: null, list: null, root: null, scroll: null, input: null, clear: null,
    selectStart: null, selectionBar: null, selectionCount: null, selectionDelete: null, selectionExit: null,
    notice: null, status: null, spinner: null, statusText: null, retry: null, handle: null, chevron: null,
    historyLink: null, open: false, rows: new Map(), groups: new Map(), marks: new WeakMap(), tick: 0,
    view: null, nearEnd: true, activeId: undefined, statusKind: '', revealed: false, edit: null, menu: null,
    busy: false, selecting: false, selected: new Set(), uncertain: new Set(), gesture: null, anchorSkipId: null,
    suppressClick: null, batchDialog: null, observer: null, ancestorObserver: null, io: null,
    frame: 0, searchTimer: 0, paceTimer: 0, noticeTimer: 0, actionSeq: 0, listening: false
  };

  const ctx = { state, store, syncRow, reconcile: () => state.view && reconcile(state.view), notice: (text, kind) => showNotice(state, text, kind) };
  Object.assign(ctx, {
    active: parts.createActive(ctx), edit: parts.createEdit(ctx),
    selection: parts.createSelection(ctx), menu: parts.createMenu(ctx)
  });
  const { active, edit, selection, menu } = ctx;
  delete globalThis.__AIPSidebarParts;

  const on = (target, map, opts) => {
    for (const [type, fn] of Object.entries(map)) target.addEventListener(type, fn, opts);
  };
  const stopEvent = event => { event.preventDefault(); event.stopPropagation(); };

  // 1. 挂载与全局监听 ---------------------------------------------------------------------------

  function mount() {
    state.unmounted = false;
    if (state.root && state.root.isConnected) return true;
    const nav = document.querySelector(NAV), list = nav && nav.querySelector(LIST);
    if (!list) { syncWatchScope(); return false; }
    const searchValue = state.input?.value || '';
    closePopups();
    selection.cancelPress();
    Object.assign(state, {
      nav, list, historyLink: null, rows: new Map(), groups: new Map(), marks: new WeakMap(),
      activeId: undefined, nearEnd: true, revealed: false, edit: null
    });
    active.reset();
    styleNewChat(list);
    buildRoot();
    state.input.value = searchValue;
    buildHandle();
    const anchor = exploreAnchor(list);
    if (anchor) anchor.after(state.root); else list.prepend(state.root);
    tagDrawer(list);
    placeHandle(list);
    setDrawer(list, false);
    wire();
    syncWatchScope();
    if (!state.listening) {
      state.listening = true;
      state.globalCtrl = new AbortController();
      const sig = { signal: state.globalCtrl.signal };
      const sigCap = { signal: state.globalCtrl.signal, capture: true };
      state.unsubs = [
        store.subscribe(render),
        guard ? guard.subscribe(onGenerationEvent) : null,
        protocol.receive(protocol.ROUTE, onRoute)
      ].filter(Boolean);
      on(window, {
        popstate: onRoute, pointermove: selection.onPressMove,
        pointerup: selection.onPressEnd, pointercancel: selection.onPressEnd, blur: selection.cancelPress
      }, sig);
      on(window, { scroll: closePopups, resize: closePopups }, sigCap);
      on(document, {
        pointerdown: event => { state.suppressClick = null; closePopupsOutside(event.target, true); },
        click: selection.suppressLongPressClick
      }, sigCap);
      document.addEventListener('focusin', event => closePopupsOutside(event.target, false), sig);
    } else render(store.getView());
    return true;
  }

  function scheduleEnsure() {
    if (!state.frame) state.frame = requestAnimationFrame(() => { state.frame = 0; ensure(); });
  }

  // 挂载完成后仅观察侧栏内部及其祖先直系子节点 (subtree: false)，完全屏蔽对话区流式吐字变更
  function syncWatchScope() {
    if (!state.observer) {
      state.observer = new MutationObserver(records => {
        if (state.nav?.isConnected && state.root?.isConnected &&
            !records.some(r => state.nav.contains(r.target) || r.target.contains(state.nav))) return;
        scheduleEnsure();
      });
    }
    if (!state.ancestorObserver) state.ancestorObserver = new MutationObserver(() => { if (!state.nav?.isConnected || !state.root?.isConnected) scheduleEnsure(); });
    state.observer.disconnect(); state.ancestorObserver.disconnect();
    if (state.nav?.isConnected && state.root?.isConnected) {
      state.observer.observe(state.nav, { childList: true, subtree: true });
      for (let el = state.nav.parentElement; el && el !== document.documentElement; el = el.parentElement) state.ancestorObserver.observe(el, { childList: true, subtree: false });
      return;
    }
    const fallback = document.body || document.documentElement;
    if (fallback) state.observer.observe(fallback, { childList: true, subtree: true });
  }

  function buildRoot() {
    const set = (k, tag, cls, text, attrs, kids) => (state[k] = element(tag, cls, text, attrs, kids));
    const btn = (k, cls, label, iconName, text, hidden) => set(
      k, 'button', cls, text ?? null,
      Object.assign({ type: 'button' }, label ? { 'aria-label': label } : null, hidden ? { hidden: true } : null),
      iconName ? [icon(iconName)] : null
    );
    const input = set('input', 'input', 'aip-search-input', null, { type: 'text', placeholder: TEXT.search, 'aria-label': TEXT.search, autocomplete: 'off', spellcheck: false });
    const status = set('status', 'div', 'aip-status', null, { 'aria-live': 'polite' }, [
      set('spinner', 'span', 'aip-spinner', null, { hidden: true, 'aria-hidden': 'true' }),
      set('statusText', 'span', 'aip-status-text'), btn('retry', 'aip-retry', null, null, TEXT.retry, true)
    ]);
    const scroll = set('scroll', 'div', 'aip-history-scroll', null, { tabIndex: 0, role: 'group', 'aria-label': TEXT.chatList }, [status]);
    const selectStart = btn('selectStart', 'aip-select-start', TEXT.selectChats, 'checklist');
    selectStart.title = TEXT.selectChats;
    set('root', 'div', 'aip-history', null, { id: 'aip-history', role: 'region', 'aria-label': TEXT.history }, [
      element('div', 'aip-search', null, null, [icon('search', 'aip-search-icon'), input, btn('clear', 'aip-search-clear', TEXT.clear, 'close', null, true)]),
      set('selectionBar', 'div', 'aip-selection-bar', null, { hidden: true }, [
        btn('selectionExit', 'aip-selection-exit', TEXT.exitSelection, 'close'),
        set('selectionCount', 'span', 'aip-selection-count', null, { 'aria-live': 'polite' }),
        btn('selectionDelete', 'aip-selection-delete', null, null, TEXT.confirmDelete)
      ]),
      element('div', 'aip-list-frame', null, null, [scroll, selectStart]),
      set('notice', 'div', 'aip-notice', null, { role: 'status', hidden: true })
    ]);
  }

  function buildHandle() {
    state.chevron = icon('expand_more', 'aip-drawer-chevron');
    state.handle = element('button', 'aip-drawer', null, { type: 'button', 'aria-expanded': 'false', title: TEXT.drawer }, [
      icon('apps', 'aip-drawer-icon'), element('span', 'aip-drawer-label', TEXT.drawer), state.chevron
    ]);
    state.handle.addEventListener('click', () => setDrawer(state.list, !state.open));
  }

  function wire() {
    const { scroll, input } = state;
    on(input, { input: onSearchInput, compositionend: applySearch });
    for (const [el, fn] of [
      [state.clear, () => { input.value = ''; applySearch(); input.focus(); }], [state.retry, () => store.retry()],
      [state.selectStart, () => selection.enterSelection()], [state.selectionExit, selection.exitSelection],
      [state.selectionDelete, selection.confirmBatchDelete]
    ]) el.addEventListener('click', fn);
    state.root.addEventListener('keydown', selection.onSelectionKeydown);
    on(scroll, {
      click: onRowClick, dblclick: onRowDoubleClick, contextmenu: onRowContextMenu,
      keydown: onListKeydown, focusout: edit.onEditBlur, pointerdown: selection.onPressStart, dragstart: selection.onPressScroll
    });
    scroll.addEventListener('scroll', selection.onPressScroll, { passive: true });
    if (typeof IntersectionObserver === 'function') {
      state.io?.disconnect();
      state.io = new IntersectionObserver(onSentinel, { root: scroll, rootMargin: `0px 0px ${PREFETCH_PX}px 0px` });
      state.io.observe(state.status);
    }
  }

  // 2. 原生入口与抽屉 ---------------------------------------------------------------------------

  function styleNewChat(scope) {
    for (const link of scope.querySelectorAll('a[href="/prompts/new_chat"]:not(.aip-new-chat)')) {
      link.classList.add('aip-new-chat');
      const label = link.querySelector('.nav-item-main-text');
      if (label) { if (!('aipOrigText' in label.dataset)) label.dataset.aipOrigText = label.textContent || ''; label.textContent = TEXT.newChat; }
      if (!('aipOrigAria' in link.dataset)) link.dataset.aipOrigAria = link.getAttribute('aria-label') || '';
      link.setAttribute('aria-label', TEXT.newChat);
    }
    scope.querySelector('ms-nav-items-playground-v2 a[href="/library"]')?.classList.add('aip-native-history');
    const header = scope.querySelector('ms-nav-items-playground-v2')?.previousElementSibling;
    if (header?.classList.contains('section-header')) header.classList.add('aip-explore-heading');
  }

  function isNativeGroup(node) {
    if (node === state.handle || node.matches(FOREIGN) || node.querySelector(FOREIGN)) return false;
    if (node.classList.contains('section-header')) return true;
    const controls = Array.from(node.querySelectorAll('a[href], button'));
    if (node.matches('a[href], button')) controls.unshift(node);
    return controls.length > 0 && controls.every(control => control.classList.contains(NATIVE_ITEM));
  }

  function tagDrawer(list) {
    if (!list.querySelector(':scope > .aip-drawer-explore')) {
      const historyLink = element('a', 'aip-drawer-history', null, { href: '/library' }, [icon('history'), element('span', '', TEXT.drawerHistory)]);
      historyLink.addEventListener('click', event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        const routed = guard ? guard.interceptNavigation(historyLink.href, null, event) : null;
        if (routed && routed.handled) {
          if (routed.notice) showNotice(state, routed.notice, routed.kind || 'ok');
          return;
        }
        navigate(historyLink.href);
      });
      state.historyLink = historyLink;
      state.root.after(element('div', 'aip-drawer-item aip-drawer-explore', null, null, [
        element('div', 'aip-drawer-explore-title', TEXT.drawerExplore), historyLink
      ]));
    } else state.historyLink = list.querySelector(':scope > .aip-drawer-explore > .aip-drawer-history');
    syncDrawerHistoryCurrent();
    for (let node = state.root.nextElementSibling; node; node = node.nextElementSibling) {
      if (node === state.handle || !isNativeGroup(node)) continue;
      node.classList.add('aip-drawer-item');
      if (node.classList.contains('section-header')) node.classList.add('aip-drawer-title');
    }
  }

  function syncDrawerHistoryCurrent() {
    if (!state.historyLink) return;
    if (location.pathname === '/library') state.historyLink.setAttribute('aria-current', 'page');
    else state.historyLink.removeAttribute('aria-current');
  }

  function placeHandle(list) {
    const items = list.querySelectorAll(':scope > .aip-drawer-item');
    const last = items.length ? items[items.length - 1] : state.root;
    if (last.nextSibling !== state.handle) list.insertBefore(state.handle, last.nextSibling);
  }

  function setDrawer(list, open) {
    state.open = open;
    list.classList.toggle('aip-drawer-open', open);
    state.handle.setAttribute('aria-expanded', String(open));
    state.chevron.textContent = open ? 'expand_more' : 'expand_less';
  }

  // 3. 列表渲染与增量对账 -----------------------------------------------------------------------

  function render(view) {
    state.view = view;
    if (!state.root || !state.root.isConnected) return;
    for (const id of state.selected) if (!view.ids.has(id)) { state.selected.delete(id); state.uncertain.delete(id); }
    const skipId = state.anchorSkipId;
    state.anchorSkipId = null;
    const anchor = captureAnchor(state.scroll, skipId);
    reconcile(view);
    selection.renderSelection();
    restoreAnchor(state.scroll, anchor);
    renderStatus(view);
    if (state.clear.hidden === !!view.query) state.clear.hidden = !view.query;
    updateActive(true);
    maybeLoadMore();
  }

  function maybeLoadMore() {
    clearTimeout(state.paceTimer);
    if (!state.nearEnd || !state.view) return;
    const wait = PAGE_PACING_MS - (Date.now() - state.view.pageEventAt);
    if (wait > 0) state.paceTimer = setTimeout(maybeLoadMore, wait);
    else store.loadMore();
  }

  function reconcile(view) {
    const tick = ++state.tick;
    const focused = state.scroll.contains(document.activeElement) ? document.activeElement : null;
    const activePromptIds = active.getActivePromptIds();
    let previousGroup = active.render();
    for (const group of view.groups) {
      const items = activePromptIds.size ? group.items.filter(item => !activePromptIds.has(item.id)) : group.items;
      if (!items.length) continue;
      let groupEl = state.groups.get(group.key);
      if (!groupEl) {
        const titleId = `aip-group-${group.key}`;
        groupEl = element('div', 'aip-group', null, { role: 'group', 'aria-labelledby': titleId }, [
          element('div', 'aip-group-title', group.label, { id: titleId })
        ]);
        groupEl.dataset.group = group.key;
        state.groups.set(group.key, groupEl);
      }
      state.marks.set(groupEl, tick);
      groupEl.hidden = false;
      place(state.scroll, groupEl, previousGroup);
      let previous = groupEl.firstChild;
      for (const item of items) {
        const row = state.rows.get(item.id) ? syncRow(state.rows.get(item.id), item) : buildRow(item);
        state.rows.set(item.id, row);
        state.marks.set(row, tick);
        if (row.hidden) row.hidden = false;
        place(groupEl, row, previous);
        previous = row;
      }
      previousGroup = groupEl;
    }
    for (const [id, row] of state.rows) {
      if (state.marks.get(row) === tick) continue;
      if (state.edit?.row === row) edit.cancelEdit();
      menu.closeMenu(row);
      if (view.ids.has(id)) row.hidden = true; else { row.remove(); state.rows.delete(id); }
    }
    for (const [key, groupEl] of state.groups) {
      if (state.marks.get(groupEl) !== tick) {
        if (groupEl.childNodes.length > 1) groupEl.hidden = true; else { groupEl.remove(); state.groups.delete(key); }
      }
    }
    // Chromium 对已连接节点执行 insertBefore 会重置焦点到 body，跨组移动后恢复原焦点
    if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  function buildRow(item) {
    const row = element('div', 'aip-row');
    row.dataset.id = item.id;
    const checkbox = element('input', 'aip-row-checkbox', null, { type: 'checkbox', tabIndex: -1 });
    checkbox.addEventListener('change', () => selection.setSelected(row.dataset.id, checkbox.checked));
    row.append(
      element('a', 'aip-row-link', null, { href: `/prompts/${item.id}` }, [element('span', 'aip-row-title')]), checkbox,
      element('button', 'aip-row-menu', null, { type: 'button', tabIndex: -1, 'aria-label': TEXT.more, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, [icon('more_vert', 'aip-row-menu-icon')])
    );
    return syncRow(row, item);
  }

  function syncGenBadge(row, id, localPhase) {
    const status = guard ? guard.statusOf(id, localPhase) : null;
    if (status) row.dataset.gen = status;
    else delete row.dataset.gen;
  }

  function onGenerationEvent(detail) {
    const localPhase = guard ? guard.getLocalPhase() : 'idle';
    for (const [id, row] of state.rows) syncGenBadge(row, id, localPhase);
    if (!state.root || !state.root.isConnected) return;
    if (state.view) reconcile(state.view); else active.render();
    if (state.selecting) selection.renderSelection();
    if (detail?.notice) showNotice(state, detail.notice.text, detail.notice.kind || 'ok', detail.notice.action);
    if (detail?.completed) {
      const { promptId, title } = detail.completed;
      showNotice(state, `${title} finished & saved`, 'ok', {
        label: 'View',
        onClick: event => {
          const url = `/prompts/${promptId}`, routed = guard.interceptNavigation(url, promptId, event);
          if (routed?.handled) { if (routed.notice) showNotice(state, routed.notice, routed.kind || 'ok'); return; }
          guard.clearDone(promptId); navigate(url);
        }
      });
    }
  }

  function syncRow(row, item) {
    const title = item.title || TEXT.untitled;
    row.title = title;
    row.classList.toggle('is-pinned', store.isPinned(item.id));
    syncGenBadge(row, item.id);
    const link = linkOf(row);
    if (link && link.title !== title) link.title = title;
    checkboxOf(row)?.setAttribute('aria-label', TEXT.selectRow(title));
    if (state.edit?.row === row) return row;
    const text = link?.firstElementChild;
    if (text && text.textContent !== title) text.textContent = title;
    return row;
  }

  function renderStatus(view) {
    const status = statusFor(view);
    state.spinner.hidden = !status.spinner;
    state.retry.hidden = !status.retry;
    if (state.statusText.textContent !== status.text) state.statusText.textContent = status.text;
    if (state.statusKind !== status.kind) { state.statusKind = status.kind; state.root.dataset.state = status.kind; }
  }

  function onSentinel(entries) { state.nearEnd = entries.some(entry => entry.isIntersecting); maybeLoadMore(); }

  // 4. 搜索、路由与交互分发 ---------------------------------------------------------------------

  function onSearchInput(event) { if (isComposing(event)) return; clearTimeout(state.searchTimer); state.searchTimer = setTimeout(applySearch, SEARCH_DEBOUNCE_MS); }
  function applySearch() { clearTimeout(state.searchTimer); if (state.input.value) state.scroll.scrollTop = 0; store.setQuery(state.input.value); }

  function updateActive(force) {
    const id = currentPromptId();
    if (!force && id === state.activeId) return false;
    const before = state.rows.get(state.activeId), after = state.rows.get(id);
    if (before && before !== after) setActive(before, false);
    if (after) setActive(after, true);
    const navigated = state.activeId !== undefined && state.activeId !== id;
    state.activeId = id;
    if (id && guard) guard.clearDone(id);
    store.noteCurrentPrompt(id);
    if (after && !after.hidden && (navigated || !state.revealed)) { state.revealed = true; reveal(state.scroll, after); }
    return navigated;
  }
  function setActive(row, active) {
    row.classList.toggle('is-active', active);
    const link = linkOf(row);
    if (link) active ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
  }

  function onRoute() {
    if (!state.root || !state.root.isConnected) return;
    closePopups(); updateActive(false); syncDrawerHistoryCurrent();
  }

  function onRowClick(event) {
    const row = rowOf(event.target, '.aip-row');
    if (state.selecting && row) {
      if (event.target.matches('.aip-row-checkbox')) return;
      stopEvent(event);
      if (event.detail <= 1 && !state.busy) selection.setSelected(row.dataset.id, !state.selected.has(row.dataset.id));
      return;
    }
    const menuButton = rowOf(event.target, '.aip-row-menu');
    if (menuButton) { stopEvent(event); if (row) menu.openMenu(row, menuButton.getBoundingClientRect()); return; }
    const link = !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
      (rowOf(event.target, 'a.aip-row-link') || (row && !row.classList.contains('is-editing') && !rowOf(event.target, 'button, input') && linkOf(row)));
    if (link) {
      stopEvent(event);
      if (event.detail <= 1) {
        const routed = guard ? guard.interceptNavigation(link.href, row?.dataset.id || null, event) : null;
        if (routed && routed.handled) {
          if (routed.notice) showNotice(state, routed.notice, routed.kind || 'ok');
          return;
        }
        navigate(link.href);
      }
    }
  }

  function onRowDoubleClick(event) {
    if (state.selecting) return event.preventDefault();
    const row = rowOf(event.target, 'a.aip-row-link') && rowOf(event.target, '.aip-row');
    if (row) { stopEvent(event); edit.startEdit(row, true); }
  }
  function onRowContextMenu(event) {
    if (state.selecting || state.gesture?.activated) return event.preventDefault();
    const row = rowOf(event.target, '.aip-row');
    if (!row || state.edit?.row === row) return;
    stopEvent(event);
    const rect = row.getBoundingClientRect();
    const x = event.clientX || rect.right - 20, y = event.clientY || rect.top + rect.height / 2;
    menu.openMenu(row, { left: x, right: x, top: y, bottom: y });
  }
  function onListKeydown(event) {
    if ((state.edit && event.target === state.edit.input) || isComposing(event)) return;
    const row = rowOf(event.target, '.aip-row');
    if (state.selecting && row && (event.key === ' ' || event.key === 'Enter')) {
      event.preventDefault();
      if (!state.busy) selection.setSelected(row.dataset.id, !state.selected.has(row.dataset.id));
    } else if (!state.selecting && row && event.key === 'F2') { event.preventDefault(); edit.startEdit(row, true); }
  }

  function closePopupsOutside(target, containsTrigger) {
    if (!(target instanceof Node)) return;
    const m = state.menu;
    if (m && !m.panel.contains(target) && !(containsTrigger ? m.button.contains(target) : target === m.button)) menu.closeMenu(undefined, false);
    const d = state.batchDialog;
    if (d && !d.contains(target) && !(containsTrigger ? state.selectionDelete?.contains(target) : target === state.selectionDelete)) selection.closeBatchDialog(false);
  }
  function closePopups() { menu.closeMenu(undefined, false); selection.closeBatchDialog(false); }

  function ensure() {
    if (state.unmounted) return;
    if (!state.root || !state.root.isConnected) { if (mount()) onRoute(); else syncWatchScope(); return; }
    styleNewChat(state.list); tagDrawer(state.list); placeHandle(state.list); syncWatchScope();
  }

  function unmount() {
    state.unmounted = true;
    clearTimeout(state.searchTimer); clearTimeout(state.paceTimer); clearTimeout(state.noticeTimer);
    if (state.frame) { cancelAnimationFrame(state.frame); state.frame = 0; }
    closePopups(); selection.cancelPress();
    state.globalCtrl?.abort(); state.globalCtrl = null;
    (state.unsubs || []).forEach(fn => { try { fn(); } catch (_) {} });
    state.unsubs = []; state.listening = false;
    state.observer?.disconnect(); state.ancestorObserver?.disconnect(); state.io?.disconnect();
    state.root?.remove(); state.handle?.remove();
    state.list?.querySelector(':scope > .aip-drawer-explore')?.remove();
    state.list?.classList.remove('aip-drawer-open');
    state.list?.querySelectorAll('a.aip-new-chat').forEach(link => {
      const label = link.querySelector('.nav-item-main-text');
      if (label && 'aipOrigText' in label.dataset) { label.textContent = label.dataset.aipOrigText; delete label.dataset.aipOrigText; }
      if ('aipOrigAria' in link.dataset) {
        link.dataset.aipOrigAria ? link.setAttribute('aria-label', link.dataset.aipOrigAria) : link.removeAttribute('aria-label');
        delete link.dataset.aipOrigAria;
      }
    });
    const cls = ['aip-drawer-item', 'aip-drawer-title', 'aip-new-chat', 'aip-native-history', 'aip-explore-heading'];
    state.list?.querySelectorAll(cls.map(c => `.${c}`).join(',')).forEach(el => el.classList.remove(...cls));
    active.reset(); state.root = state.handle = state.historyLink = state.nav = state.list = null;
  }

  return { mount, unmount };
})();

/**
 * AI Studio Plus - Sidebar Space (ISOLATED)
 * 窄屏覆盖模式交给 AI Studio 的原生按钮，统一管理左右侧栏预览的可用空间判断、时延与指针命中计算。
 */
globalThis.AIPSidebarSpace = (() => {
  const COMPACT_WIDTH = 640;
  const MIN_EDITOR_WIDTH = 400;
  const OPEN_DELAY = 300;
  const CLOSE_DELAY = 250;

  function containsPointer(rect, x, y) {
    return !!rect && rect.width > 0 && rect.height > 0 && Number.isFinite(x) && Number.isFinite(y) &&
      x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
  }

  function canPreview(side, panelWidth) {
    const pageWidth = document.documentElement.clientWidth;
    if (pageWidth <= COMPACT_WIDTH) return false;

    const left = document.querySelector('ms-navbar-v2 .nav-content');
    const right = document.querySelector('ms-right-side-panel');
    if ((left && !left.classList.contains('aip-peek') && getComputedStyle(left).position === 'fixed') ||
        (right && getComputedStyle(right).position === 'fixed')) return false;

    const oppositePeek = side === 'left' ? '.aip-run-peek' : '.nav-content.aip-peek';
    if (document.querySelector(oppositePeek)) return false;

    const editor = document.querySelector('.layout-main');
    const opposite = side === 'left' ? right : left;
    const remaining = pageWidth - (opposite?.getBoundingClientRect().width ?? 0);
    const available = Math.min(remaining, editor?.getBoundingClientRect().width ?? pageWidth);
    return available - panelWidth >= MIN_EDITOR_WIDTH;
  }

  return { OPEN_DELAY, CLOSE_DELAY, canPreview, containsPointer };
})();

/**
 * AI Studio Plus - Nav Collapse Peek (ISOLATED)
 * 原生导航折叠时提供临时悬浮预览；固定状态仍由 AI Studio 的按钮管理。
 */
globalThis.AIPNavCollapse = (() => {
  const protocol = globalThis.AIPProtocol;
  const space = globalThis.AIPSidebarSpace;
  const NAV = 'ms-navbar-v2';
  const CONTENT = '.nav-content';
  const OPEN = 'button[aria-label="Open navigation menu"]';
  const CLOSE = 'button[aria-label="Collapse navigation menu"]';
  const LOCKED = '.aip-history.is-selecting, .aip-row.is-editing, .aip-history.is-pressing, .aip-menu';
  let nav = null;
  let content = null;
  let pin = null;
  let peek = false;
  let restoreInert = false;
  let suppressed = false;
  let keyboardFocus = false;
  let timer = 0;
  let width = 240;
  let started = false;
  let syncQueued = false;
  let syncFrame = 0;
  let pointer = null;
  let hostObserver = null;
  let ancestorObserver = null;
  let controller = null;
  const contentObserver = new MutationObserver(() => sync());

  function isCollapsed() {
    return !!content && content.classList.contains('collapsed');
  }

  function locked() {
    return !!document.querySelector(LOCKED);
  }

  function stopTimer() {
    clearTimeout(timer);
    timer = 0;
  }

  // 折叠时宿主宽度接近零，预览和菜单可能位于其盒子之外：按可见区域判断指针位置。
  function containsPointer(node) {
    if (!pointer || !node) return false;
    return space.containsPointer(node.getBoundingClientRect(), pointer.x, pointer.y);
  }

  function insidePreview() {
    return containsPointer(document.querySelector(OPEN)) || containsPointer(content) || containsPointer(pin) ||
      containsPointer(document.querySelector('.aip-menu'));
  }

  function positionPinFallback() {
    if (!pin || !content) return;
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('anchor-name', '--a')) return;
    const header = content.querySelector('.navbar-header');
    const rect = header ? header.getBoundingClientRect() : null;
    if (rect && rect.height > 0) {
      pin.style.setProperty('--aip-pin-top', `${Math.round(rect.top + (rect.height - 32) / 2)}px`);
      pin.style.setProperty('--aip-pin-left', `${Math.max(8, Math.round(rect.right - 32))}px`);
    } else {
      pin.style.setProperty('--aip-pin-top', '14px');
      pin.style.setProperty('--aip-pin-left', `${Math.max(8, Math.round(width - 40))}px`);
    }
  }

  function setPeek(open) {
    stopTimer();
    const next = open && isCollapsed();
    if (!content || next === peek) return;
    if (next) {
      nav.style.setProperty('--aip-collapsed-width', `${nav.getBoundingClientRect().width}px`);
      content.style.setProperty('--aip-peek-width', `${width}px`);
    }
    peek = next;
    content.classList.toggle('aip-peek', peek);
    if (peek) {
      enablePreviewInteraction();
      positionPinFallback();
      if (pin && pin.isConnected) {
        pin.classList.add('is-open');
        if (typeof pin.showPopover === 'function') {
          try { if (!pin.matches(':popover-open')) pin.showPopover(); } catch (_) {}
        }
      }
    } else {
      if (restoreInert && isCollapsed()) content.inert = true;
      restoreInert = false;
      if (pin && pin.isConnected) {
        pin.classList.remove('is-open');
        if (typeof pin.hidePopover === 'function') {
          try { if (pin.matches(':popover-open')) pin.hidePopover(); } catch (_) {}
        }
      }
      nav?.style.removeProperty('--aip-collapsed-width');
    }
  }

  // 原生折叠栏仍带 inert，即使 CSS 已经把预览画出来。
  function enablePreviewInteraction() {
    if (!content.inert) return;
    restoreInert = true;
    content.inert = false;
  }

  function laterClose() {
    stopTimer();
    if (!peek) return;
    timer = setTimeout(() => {
      timer = 0;
      const focused = document.activeElement;
      if (locked() || (keyboardFocus && (nav?.contains(focused) || focused === pin))) return;
      if (insidePreview()) return;
      setPeek(false);
    }, space.CLOSE_DELAY);
  }

  function scheduleOpen(trigger) {
    if (timer || !isCollapsed() || suppressed || peek || !space.canPreview('left', width)) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!trigger.isConnected || suppressed || !space.canPreview('left', width)) return;
      if (containsPointer(trigger) || (keyboardFocus && trigger.contains(document.activeElement))) {
        setPeek(true);
      }
    }, space.OPEN_DELAY);
  }

  function sync() {
    if (!started) return;
    const nextNav = document.querySelector(NAV);
    const nextContent = nextNav?.querySelector(CONTENT);
    if (!nextContent) {
      stopTimer();
      if (peek) setPeek(false);
      contentObserver.disconnect();
      pin?.remove();
      nav = null;
      content = null;
      pin = null;
      syncWatchScope();
      return;
    }
    if (nextContent !== content) {
      stopTimer();
      if (peek) setPeek(false);
      pin?.remove();
      nav = nextNav;
      content = nextContent;
      contentObserver.disconnect();
      contentObserver.observe(content, { attributes: true, attributeFilter: ['class', 'inert'] });
      pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'aip-peek-pin ms-button-borderless ms-button-icon';
      pin.setAttribute('ms-button', '');
      pin.setAttribute('variant', 'icon-borderless');
      pin.setAttribute('popover', 'manual');
      pin.setAttribute('aria-label', 'Pin navigation');
      pin.title = 'Pin navigation';
      const symbol = document.createElement('span');
      symbol.className = 'material-symbols-outlined notranslate ms-button-icon-symbol';
      symbol.setAttribute('aria-hidden', 'true');
      symbol.textContent = 'keep';
      pin.appendChild(symbol);
      pin.addEventListener('click', () => {
        if (!peek) return;
        stopTimer();
        document.querySelector(OPEN)?.click();
      });
      document.body.appendChild(pin);
      syncWatchScope();
    }
    if (!isCollapsed()) {
      const measured = content.getBoundingClientRect().width;
      if (measured > 100) width = measured;
      if (peek) setPeek(false);
    } else if (peek) {
      enablePreviewInteraction();
    }
  }

  function scheduleSync() {
    if (!started || syncQueued) return;
    syncQueued = true;
    syncFrame = requestAnimationFrame(() => {
      syncQueued = false;
      syncFrame = 0;
      if (started) sync();
    });
  }

  function onPointerOver(event) {
    if (event.pointerType === 'touch') return;
    pointer = { x: event.clientX, y: event.clientY };
    const target = event.target instanceof Element ? event.target : null;
    if (peek) {
      if (insidePreview()) stopTimer();
      return;
    }
    const trigger = document.querySelector(OPEN);
    if (!target || !trigger?.contains(target)) return;
    if (event.relatedTarget instanceof Node && trigger.contains(event.relatedTarget)) return;
    scheduleOpen(trigger);
  }

  function onPointerOut(event) {
    if (event.pointerType === 'touch') return;
    const leftWindow = !event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0 ||
      event.clientX >= window.innerWidth || event.clientY >= window.innerHeight);
    pointer = leftWindow ? null : { x: event.clientX, y: event.clientY };
    const target = event.target instanceof Element ? event.target : null;
    const trigger = document.querySelector(OPEN);
    if (!peek) {
      if (target && trigger?.contains(target) &&
          !(event.relatedTarget instanceof Node && trigger.contains(event.relatedTarget)) &&
          !(keyboardFocus && trigger.contains(document.activeElement))) stopTimer();
      return;
    }
    if (insidePreview()) stopTimer();
    else if (!timer) laterClose();
  }

  function editable(event) {
    return event.composedPath().some(node => node instanceof HTMLElement &&
      (node.isContentEditable || node.matches('input, textarea, select, [role="textbox"], [role="combobox"], [role="searchbox"], .monaco-editor, .cm-editor')));
  }

  function isComposing(event) {
    return protocol ? protocol.isImeComposing(event) : !!(event && (event.isComposing || event.keyCode === 229));
  }

  function onKey(event) {
    keyboardFocus = true;
    if (!event.isTrusted || event.defaultPrevented || event.repeat || isComposing(event)) return;
    if (event.key === 'Escape' && peek && !locked()) {
      suppressed = true;
      setPeek(false);
      document.querySelector(OPEN)?.focus({ preventScroll: true });
      return;
    }
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    if (event.key.toLowerCase() !== 'b' || event.altKey || event.shiftKey ||
        (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) || editable(event) || locked()) return;
    const button = document.querySelector(isCollapsed() ? OPEN : CLOSE);
    if (!button) return;
    event.preventDefault();
    if (!isCollapsed()) suppressed = true;
    button.click();
  }

  // 挂载完成后仅监听 nav 自身及祖先链直系子节点，屏蔽对话区虚拟滚动带来的全树抖动
  function syncWatchScope() {
    if (!hostObserver || !ancestorObserver) return;
    hostObserver.disconnect();
    ancestorObserver.disconnect();
    if (nav?.isConnected && content?.isConnected) {
      hostObserver.observe(nav, { childList: true, subtree: false });
      const watched = new Set();
      for (let el = nav.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        if (!watched.has(el)) { watched.add(el); ancestorObserver.observe(el, { childList: true, subtree: false }); }
      }
      if (pin?.parentElement && !watched.has(pin.parentElement)) {
        ancestorObserver.observe(pin.parentElement, { childList: true, subtree: false });
      }
      return;
    }
    const fallback = document.body || document.documentElement;
    if (fallback) hostObserver.observe(fallback, { subtree: true, childList: true });
  }

  function start() {
    if (started) return;
    started = true;
    controller = new AbortController();
    const sig = { signal: controller.signal };
    const sigCap = { signal: controller.signal, capture: true };
    const onWatch = () => {
      if (!content?.isConnected || !pin?.isConnected) {
        if (!nav) scheduleSync();
        else sync();
      }
    };
    hostObserver = new MutationObserver(onWatch);
    ancestorObserver = new MutationObserver(onWatch);
    sync();
    syncWatchScope();
    document.addEventListener('pointerover', onPointerOver, sig);
    document.addEventListener('pointerout', onPointerOut, sig);
    document.addEventListener('pointerdown', event => {
      keyboardFocus = false;
      if (event.target instanceof Element && event.target.closest(OPEN)) stopTimer();
    }, sigCap);
    document.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      pointer = { x: event.clientX, y: event.clientY };
      if (suppressed && !containsPointer(document.querySelector(OPEN))) suppressed = false;
      if (!peek) return;
      if (event.buttons !== 0) {
        stopTimer();
        return;
      }
      if (insidePreview()) stopTimer();
      else if (!timer) laterClose();
    }, sig);
    document.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(OPEN)) stopTimer();
      if (event.target.closest(CLOSE) && !peek) suppressed = true;
      if (peek) setTimeout(laterClose, 0);
    }, sigCap);
    document.addEventListener('focusin', event => {
      if (!keyboardFocus || !(event.target instanceof Element)) return;
      const trigger = event.target.closest(OPEN);
      if (trigger) scheduleOpen(trigger);
    }, sig);
    document.addEventListener('focusout', () => { if (peek) setTimeout(laterClose, 0); }, sig);
    window.addEventListener('scroll', () => { if (peek && !insidePreview()) laterClose(); }, sigCap);
    window.addEventListener('resize', () => {
      if ((!timer && !peek) || space.canPreview('left', width)) return;
      if (!peek) stopTimer();
      else if (!locked() && !nav?.contains(document.activeElement) && document.activeElement !== pin) setPeek(false);
    }, sig);
    document.addEventListener('keydown', onKey, sig);
  }

  function stop() {
    if (!started) return;
    started = false;
    if (syncFrame) { cancelAnimationFrame(syncFrame); syncFrame = 0; }
    syncQueued = false;
    stopTimer();
    if (peek) setPeek(false);
    controller?.abort();
    controller = null;
    hostObserver?.disconnect();
    ancestorObserver?.disconnect();
    contentObserver.disconnect();
    hostObserver = ancestorObserver = null;
    pin?.remove();
    pin = nav = content = null;
    suppressed = false;
  }

  return { start, stop };
})();

/**
 * AI Studio Plus - Run Settings Peek (ISOLATED)
 * Run settings 在悬浮时临时展开，固定状态交给站点原生控件管理。
 */
globalThis.AIPRunSettingsPeek = (() => {
  const space = globalThis.AIPSidebarSpace;
  const HOST = 'ms-right-side-panel';
  const PANEL = 'ms-run-settings';
  const OPEN = 'button.runsettings-toggle-button[aria-label="Toggle run settings panel"]';
  const CLOSE = 'button[aria-label="Close run settings panel"]';
  const PREVIEW_WIDTH = 300;
  let preview = false;
  let closing = false;
  let suppressed = false;
  let timer = 0;
  let pointer = null;
  let pin = null;
  let panelMounted = false;
  let started = false;
  let syncQueued = false;
  let syncFrame = 0;
  let observer = null;
  let controller = null;

  function stop() { clearTimeout(timer); timer = 0; }
  function within(node) {
    if (!pointer || !node) return false;
    return space.containsPointer(node.getBoundingClientRect(), pointer.x, pointer.y);
  }
  function inside() {
    const panel = document.querySelector(PANEL);
    const controls = panel && Array.from(panel.querySelectorAll('[aria-controls], [aria-owns]'));
    return within(panel) || within(document.querySelector(OPEN)) || (controls || []).some(control => {
      const ids = `${control.getAttribute('aria-controls') || ''} ${control.getAttribute('aria-owns') || ''}`.trim().split(/\s+/);
      return ids.some(id => id && within(document.getElementById(id)));
    });
  }
  function locked() {
    const panel = document.querySelector(PANEL);
    if (!panel) return false;
    if (panel.contains(document.activeElement) && document.activeElement.matches('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return true;
    return Array.from(panel.querySelectorAll('[aria-expanded="true"][aria-controls], [aria-expanded="true"][aria-owns]')).some(node => node.isConnected);
  }
  function cleanup() {
    preview = false;
    closing = false;
    panelMounted = false;
    document.querySelector(HOST)?.classList.remove('aip-run-peek');
    pin?.remove();
    pin = null;
  }
  function closePreview() {
    if (!preview || closing) return;
    const close = document.querySelector(`${PANEL} ${CLOSE}`);
    if (!close) { cleanup(); return; }
    closing = true;
    close.click();
  }
  function laterClose() {
    stop();
    if (!preview) return;
    timer = setTimeout(() => { timer = 0; if (!inside() && !locked()) closePreview(); }, space.CLOSE_DELAY);
  }
  function sync() {
    if (!started || !preview) return;
    const host = document.querySelector(HOST);
    const panel = host?.querySelector(PANEL);
    if (!host || !panel) {
      if (panelMounted) cleanup();
      return;
    }
    panelMounted = true;
    host.classList.add('aip-run-peek');
    const close = panel.querySelector(CLOSE);
    if (!close || pin?.isConnected) return;
    pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'aip-run-pin';
    pin.setAttribute('aria-label', 'Pin run settings');
    pin.title = 'Pin run settings';
    const symbol = document.createElement('span');
    symbol.className = 'material-symbols-outlined notranslate';
    symbol.setAttribute('aria-hidden', 'true');
    symbol.textContent = 'keep';
    pin.appendChild(symbol);
    pin.addEventListener('click', () => { stop(); cleanup(); });
    close.before(pin);
  }
  function scheduleSync() {
    if (!started || !preview || syncQueued) return;
    syncQueued = true;
    syncFrame = requestAnimationFrame(() => {
      syncQueued = false;
      syncFrame = 0;
      if (started) sync();
    });
  }
  function start() {
    if (started) return;
    started = true;
    controller = new AbortController();
    const sig = { signal: controller.signal };
    const sigCap = { signal: controller.signal, capture: true };
    observer = new MutationObserver(scheduleSync);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch') return;
      pointer = { x: event.clientX, y: event.clientY };
      if (preview) { if (inside()) stop(); return; }
      const trigger = document.querySelector(OPEN);
      if (!timer && !suppressed && trigger?.contains(event.target) && !document.querySelector(PANEL) &&
          space.canPreview('right', PREVIEW_WIDTH)) {
        timer = setTimeout(() => {
          timer = 0;
          const host = document.querySelector(HOST);
          if (!host || !trigger.isConnected || !within(trigger) || document.querySelector(PANEL) ||
              !space.canPreview('right', PREVIEW_WIDTH)) return;
          preview = true;
          host.classList.add('aip-run-peek');
          trigger.click();
          sync();
        }, space.OPEN_DELAY);
      }
    }, sig);
    document.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      pointer = { x: event.clientX, y: event.clientY };
      if (suppressed && !within(document.querySelector(OPEN))) suppressed = false;
      if (!preview) return;
      if (event.buttons !== 0) { stop(); return; }
      if (inside()) stop();
      else if (!timer) laterClose();
    }, sig);
    document.addEventListener('pointerout', event => {
      if (event.pointerType === 'touch') return;
      const leftWindow = !event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0 ||
        event.clientX >= window.innerWidth || event.clientY >= window.innerHeight);
      pointer = leftWindow ? null : { x: event.clientX, y: event.clientY };
      if (preview) { if (inside()) stop(); else if (!timer) laterClose(); }
      else if (!within(document.querySelector(OPEN))) stop();
    }, sig);
    document.addEventListener('pointerdown', event => {
      if (preview || !(event.target instanceof Element) || !event.target.closest(OPEN)) return;
      stop();
    }, sigCap);
    document.addEventListener('click', event => {
      if (!preview && event.target instanceof Element && event.target.closest(OPEN)) stop();
    }, sigCap);
    document.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(`${PANEL} ${CLOSE}`) && !closing) { if (event.isTrusted) suppressed = true; stop(); cleanup(); }
      if (preview) setTimeout(laterClose, 0);
    }, sig);
    document.addEventListener('focusout', () => { if (preview) setTimeout(laterClose, 0); }, sig);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && preview && !locked()) { suppressed = true; closePreview(); }
    }, sig);
    window.addEventListener('resize', () => {
      if ((!timer && !preview) || space.canPreview('right', PREVIEW_WIDTH) || locked()) return;
      stop();
      closePreview();
    }, sig);
  }
  function destroy() {
    if (!started) return;
    started = false;
    if (syncFrame) { cancelAnimationFrame(syncFrame); syncFrame = 0; }
    syncQueued = false;
    stop();
    if (preview) closePreview();
    cleanup();
    controller?.abort();
    controller = null;
    observer?.disconnect();
    observer = null;
    suppressed = false;
  }
  return { start, stop: destroy };
})();

/**
 * AI Studio Plus - Bubbles Module
 * ISOLATED 世界。复用官方 v4 原生用户气泡，仅负责长消息自动折叠 (>300px 折叠为 240px 预览)、
 * 气泡本体无损圆角裁剪标记、编辑态释放与 Anti-Layout Thrashing 缓存机制。
 * 增量脏集刷新 + 被动滚动让路 + 双层收窄观测器，避免超长对话高速滚动或流式吐字抢占主线程。
 */
globalThis.AIPBubbles = (() => {
  const COLLAPSE_THRESHOLD_PX = 300;
  const COLLAPSE_PREVIEW_PX = 240;
  const SCROLL_DELAY_MS = 100;
  const SCROLL_IDLE_MS = 120;
  const selector = 'ms-chat-turn > .chat-turn-container.user';
  const CHUNK_SELECTOR = ':scope > ms-prompt-chunk.text-chunk';
  const TURN_OBSERVE_OPTIONS = {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'contenteditable']
  };
  const states = new WeakMap();
  let observedTurns = new WeakSet();
  const dirtyTurns = new Set();
  const scrollTimers = new Set();
  let fullScan = false;
  let queued = false;
  let rafId = 0;
  let scrolling = false;
  let scrollIdleTimer = 0;
  let initialized = false;

  function observeTurn(container) {
    if (observedTurns.has(container)) return;
    observedTurns.add(container);
    turnObserver.observe(container, TURN_OBSERVE_OPTIONS);
  }

  function textChunksOf(content) {
    if (!content || typeof content.querySelectorAll !== 'function') return [];
    return Array.from(content.querySelectorAll(CHUNK_SELECTOR));
  }

  function measureContentHeight(content, chunks, clipped) {
    clipped.clear();
    if (chunks.length) {
      let sum = 0;
      for (const chunk of chunks) {
        const chunkHeight = chunk.scrollHeight || 0;
        sum += chunkHeight;
        if (chunkHeight > COLLAPSE_PREVIEW_PX) clipped.add(chunk);
      }
      // 仅含单/多纯文字块时用文字块求和排除 .author-label 占位；若混排了图片/文件等非文字块则兼顾总高
      const hasOtherChunk = typeof content?.querySelector === 'function' && !!content.querySelector('ms-prompt-chunk:not(.text-chunk)');
      return hasOtherChunk ? Math.max(sum, content?.scrollHeight || 0) : sum;
    }
    return content?.scrollHeight || 0;
  }

  function processContainer(container) {
    if (!container || container.isConnected === false) return;
    observeTurn(container);
    const prompt = container.querySelector('.user-prompt-container');
    if (!prompt) return;
    let state = states.get(container);
    if (!state) {
      container.querySelectorAll(':scope > .aib-toggle').forEach(button => button.remove());
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'aib-toggle';
      state = { button, expanded: false, prompt: null, measuredHeight: 0, dirty: true, clipped: new Set(), chunksMeasured: false };
      states.set(container, state);
      button.addEventListener('click', () => {
        state.expanded = !state.expanded;
        processContainer(container);
        // 等待 AI Studio 内部更新其缓存的 turn 高度后再进行平滑定位
        if (!state.expanded) {
          const id = setTimeout(() => {
            scrollTimers.delete(id);
            if (initialized && container.isConnected) container.scrollIntoView({ block: 'start' });
          }, SCROLL_DELAY_MS);
          scrollTimers.add(id);
        }
      });
    }
    if (state.prompt !== prompt) {
      if (state.prompt) resize.unobserve(state.prompt);
      state.prompt = prompt;
      state.dirty = true;
      state.chunksMeasured = false;
      state.lastWidth = undefined;
      resize.observe(prompt);
    }
    const content = prompt.querySelector('.turn-content');
    const chunks = textChunksOf(content);
    const editing = !!container.querySelector('textarea, [contenteditable="true"]') ||
      !container.classList.contains('render') ||
      container.classList.contains('edit');
    const ready = !editing && !!content && (content.textContent.trim().length > 0 ||
      !!content.querySelector('img, video, canvas, audio, textarea, [contenteditable="true"]'));
    container.toggleAttribute('data-aib-ready', ready);
    const placeholder = prompt.firstElementChild;

    // 读取内联样式高度 (不触发重排)；重测已折叠气泡时临时解除裁剪以读取真实展开高度
    const wasCollapsed = container.hasAttribute('data-aib-collapsed');
    const measureUnclipped = () => {
      if (wasCollapsed) container.toggleAttribute('data-aib-collapsed', false);
      const measured = measureContentHeight(content, chunks, state.clipped);
      if (wasCollapsed) container.toggleAttribute('data-aib-collapsed', true);
      return measured;
    };
    const placeholderHeight = parseFloat(placeholder?.style.height) || 0;
    let height = placeholderHeight;
    if (height <= COLLAPSE_THRESHOLD_PX && (state.dirty || !state.measuredHeight)) {
      state.measuredHeight = measureUnclipped();
      state.dirty = false;
      state.chunksMeasured = true;
    }
    height = Math.max(height, state.measuredHeight);

    const long = ready && height > COLLAPSE_THRESHOLD_PX;
    const collapsed = long && !state.expanded && !editing;
    if (collapsed && chunks.length && (state.dirty || !state.chunksMeasured)) {
      measureUnclipped();
      state.dirty = false;
      state.chunksMeasured = true;
    }
    for (const chunk of chunks) {
      chunk.toggleAttribute('data-aib-clip', collapsed && state.clipped.has(chunk));
    }
    container.toggleAttribute('data-aib-collapsed', collapsed);
    state.button.hidden = !long || editing;
    state.button.setAttribute('aria-expanded', String(!collapsed));
    const useEn = globalThis.AIPSettings?.resolveLocale?.() === 'en' && !String(document.documentElement?.lang || '').toLowerCase().startsWith('zh');
    const label = collapsed ? (useEn ? 'Show more' : '显示更多') : (useEn ? 'Show less' : '收起');
    if (state.button.textContent !== label) state.button.textContent = label;
    if (state.button.parentElement !== container) container.append(state.button);
  }

  function refresh() {
    queued = false;
    fullScan = false;
    dirtyTurns.clear();
    const containers = document.querySelectorAll(selector);
    if (!containers.length) return;
    containers.forEach(processContainer);
  }

  function flush() {
    queued = false;
    rafId = 0;
    if (!initialized || scrolling) return;
    if (fullScan) {
      refresh();
      return;
    }
    if (!dirtyTurns.size) return;
    const batch = Array.from(dirtyTurns);
    dirtyTurns.clear();
    for (const container of batch) processContainer(container);
  }

  function queueFlush() {
    if (!initialized || scrolling || queued || (!fullScan && !dirtyTurns.size)) return;
    queued = true;
    rafId = requestAnimationFrame(flush);
  }

  function schedule(container) {
    if (container) dirtyTurns.add(container);
    else fullScan = true;
    queueFlush();
  }

  function onScroll(event) {
    const target = event?.target;
    if (target?.closest?.('#aip-history')) return;
    scrolling = true;
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      scrolling = false;
      queueFlush();
    }, SCROLL_IDLE_MS);
  }

  const resize = new ResizeObserver(entries => {
    for (const entry of entries) {
      const container = entry.target.closest(selector);
      const state = container && states.get(container);
      const width = Math.round(entry.contentRect.width);
      if (state) {
        if (state.lastWidth === undefined) state.lastWidth = width;
        if (container.hasAttribute('data-aib-collapsed') && state.chunksMeasured && state.lastWidth === width) continue;
        state.lastWidth = width;
        state.dirty = true;
        if (!container.hasAttribute('data-aib-collapsed')) {
          state.measuredHeight = entry.contentRect.height;
        }
      }
      if (container) schedule(container);
    }
  });

  const isExtensionNode = node => !!node?.classList &&
    (node.classList.contains('aib-toggle') || node.classList.contains('aip-turn-bar'));

  const turnObserver = new MutationObserver(records => {
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (target?.closest('.aib-toggle, .aip-turn-bar')) continue;
      const userContainer = target?.closest(selector);
      if (!userContainer) continue;
      if (record.type === 'childList') {
        const hasRelevantAdd = Array.from(record.addedNodes).some(n => !isExtensionNode(n));
        const hasRelevantRemove = Array.from(record.removedNodes).some(n => !isExtensionNode(n));
        if (!hasRelevantAdd && !hasRelevantRemove) continue;
      }
      const state = states.get(userContainer);
      if (state) state.dirty = true;
      schedule(userContainer);
    }
  });

  const rootObserver = new MutationObserver(records => {
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const target = record.target;
      if (target.nodeType === 1 && target.closest('.chat-turn-container.model')) continue;
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(selector)) schedule(node);
        else node.querySelectorAll(selector).forEach(schedule);
      }
    }
  });

  function init() {
    if (!initialized) {
      initialized = true;
      rootObserver.observe(document.body, { subtree: true, childList: true });
      document.addEventListener?.('scroll', onScroll, { passive: true, capture: true });
    }
    refresh();
  }

  function destroy() {
    if (!initialized) return;
    initialized = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = 0;
    for (const id of scrollTimers) clearTimeout(id);
    scrollTimers.clear();
    scrolling = false;
    queued = false;
    fullScan = false;
    dirtyTurns.clear();
    rootObserver.disconnect();
    turnObserver.disconnect();
    resize.disconnect();
    observedTurns = new WeakSet();
    document.removeEventListener?.('scroll', onScroll, { capture: true });
    document.querySelectorAll?.(selector).forEach(container => {
      container.removeAttribute('data-aib-ready');
      container.removeAttribute('data-aib-collapsed');
      container.querySelectorAll(':scope > .aib-toggle').forEach(btn => btn.remove());
      container.querySelectorAll('[data-aib-clip]').forEach(el => el.removeAttribute('data-aib-clip'));
      states.delete(container);
    });
  }

  return { init, destroy, refresh, schedule };
})();

/**
 * AI Studio Plus - Turn DOM & Eligibility State Machine
 * ISOLATED 世界。为消息快捷操作提供纯 DOM 解析、逻辑轮次分组、正文无损提取与操作资格判定：
 *   1. 严格区分用户角色归属与编辑态，多节点附件+文本合并为单一逻辑轮次，编辑任一节点不拆分分组；
 *   2. 统一挂载与点击前复核：正在 Thinking / 流式生成 / 等待落盘的尾轮、CoT 思考轨迹、报错轮、空占位
 *      与编辑态均判定为不可操作，杜绝生成中误挂按钮或误抄 UI 状态文案；
 *   3. 剥离嵌套 ms-text-chunk 与代码块头部/按钮/附件/思考块，表格保留行列分隔。
 */
globalThis.AIPTurnDom = (() => {
  const TURN_SEL = 'ms-chat-turn';
  const USER_BOX_SEL = '.chat-turn-container.user';
  const MODEL_BOX_SEL = '.chat-turn-container.model';
  const TEXT_CHUNK_SEL = 'ms-prompt-chunk.text-chunk, ms-text-chunk';
  const ATTACH_SEL = 'ms-file-chunk, ms-image-chunk, ms-drive-file-chunk, ms-audio-chunk, ms-video-chunk, ms-prompt-chunk:not(.text-chunk), img, video, audio, [class*="attachment"], [class*="file-chip"]';
  const EDIT_BTN_SEL = 'button[aria-label="Edit"], .toggle-edit-button';
  const SKIP_NODE_SEL = 'ms-thought-chunk, .thought-container, .aip-turn-bar, .aib-toggle, .author-label, ms-code-block header, ms-code-block .header, .code-block-header, .code-header';
  const THINKING_SEL = 'ms-thinking-progress, mat-progress-spinner, .thinking-indicator, .loading-indicator, [class*="thinking-progress"]';
  const ERROR_SEL = 'ms-error-chunk, .model-error, .error-container, [class*="error-banner"]';
  const BLOCK_TAGS = new Set(['BR', 'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE']);

  function isDomGenerating() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return false;
    for (const btn of document.querySelectorAll('ms-run-button button')) {
      if (btn.disabled) continue;
      if (btn.getAttribute('aria-label') === 'Stop') return true;
      const text = (btn.textContent || '').trim();
      if (text === 'Stop' || text.startsWith('Stop\n') || text.endsWith('Stop')) return true;
    }
    return false;
  }

  function getLocalPhase() {
    const guardPhase = globalThis.AIPGenerationGuard?.getLocalPhase?.();
    if (guardPhase === 'streaming' || guardPhase === 'pending-save') return guardPhase;
    return isDomGenerating() ? 'streaming' : 'idle';
  }

  const isBusy = () => getLocalPhase() !== 'idle';

  function isEditingBox(box) {
    if (!box) return true;
    if (!box.classList.contains('render') || box.classList.contains('edit')) return true;
    return !!box.querySelector?.('textarea, [contenteditable="true"]');
  }

  function isUserRoleTurn(turn) {
    if (!turn) return false;
    if (turn.classList?.contains('user-turn')) return true;
    const box = turn.querySelector?.(':scope > .chat-turn-container, .chat-turn-container');
    return !!(box && box.classList.contains('user'));
  }

  const isThoughtTurn = (turn, box) => !!(turn?.classList?.contains('thought-activity-host') || box?.classList?.contains('activity-trace-turn'));

  // 仅按角色连续性分组，不受组内某节点临时进入编辑态或尚未渲染正文的影响
  function userGroupOf(turns, turn) {
    const idx = turns.indexOf(turn);
    if (idx < 0 || !isUserRoleTurn(turn)) return null;
    let start = idx, end = idx;
    while (start > 0 && isUserRoleTurn(turns[start - 1])) start--;
    while (end + 1 < turns.length && isUserRoleTurn(turns[end + 1])) end++;
    return { start, end, group: turns.slice(start, end + 1) };
  }

  function countLogicalRoundsFrom(turns, startIdx) {
    let rounds = 0, inUser = false;
    for (let i = startIdx; i < turns.length; i++) {
      if (isUserRoleTurn(turns[i])) { if (!inUser) { rounds++; inUser = true; } }
      else inUser = false;
    }
    return Math.max(1, rounds);
  }

  function hasUserAttachments(container) {
    const content = container.querySelector('.turn-content') || container;
    return !!content.querySelector(ATTACH_SEL);
  }

  function groupHasAttachments(groupTurns) {
    return groupTurns.length > 1 || groupTurns.some(t => {
      const box = t.querySelector(USER_BOX_SEL) || t;
      return hasUserAttachments(box) || (t.classList?.contains('user-turn') && !t.classList?.contains('text-chunk-host') && !!t.querySelector('.turn-content'));
    });
  }

  function findGroupEditTurn(groupTurns) {
    for (let i = groupTurns.length - 1; i >= 0; i--) if (groupTurns[i].querySelector(EDIT_BTN_SEL)) return groupTurns[i];
    return null;
  }

  function topLevelChunks(container) {
    const matched = Array.from(container.querySelectorAll(TEXT_CHUNK_SEL)).filter(c => !c.closest('ms-thought-chunk, .thought-container'));
    if (matched.length <= 1) return matched;
    const set = new Set(matched);
    return matched.filter(node => {
      for (let p = node.parentElement; p && p !== container; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  }

  function extractNodeText(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const tag = node.tagName || '';
    if (tag === 'BR') return '\n';
    if (tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE') return '';
    if (node.matches?.(SKIP_NODE_SEL) || node.matches?.(ATTACH_SEL) || node.matches?.(THINKING_SEL) || node.matches?.(ERROR_SEL)) return '';
    if (tag === 'TR') {
      const cells = [];
      for (const kid of node.childNodes || []) {
        if (kid.nodeType === 1 && (kid.tagName === 'TD' || kid.tagName === 'TH')) cells.push(extractNodeText(kid).trim());
      }
      return cells.length ? `${cells.join('\t')}\n` : '';
    }
    let out = '';
    const kids = node.childNodes || [];
    for (let i = 0; i < kids.length; i++) out += extractNodeText(kids[i]);
    return BLOCK_TAGS.has(tag) ? `${out}\n` : out;
  }

  function readChunkText(node) {
    const hasSpecial = !!node.querySelector?.(`${SKIP_NODE_SEL}, ${ATTACH_SEL}, ${THINKING_SEL}, ${ERROR_SEL}, ms-code-block, table, button`);
    if (typeof node.innerText === 'string' && !hasSpecial) return node.innerText.replace(/\r\n/g, '\n');
    return extractNodeText(node).replace(/\n$/, '');
  }

  function extractTurnText(container, strictChunksOnly = false) {
    const chunks = topLevelChunks(container);
    if (chunks.length) return chunks.map(readChunkText).filter(s => s.length > 0 && /\S/.test(s)).join('\n\n');
    if (strictChunksOnly || hasUserAttachments(container)) return '';
    const content = container.querySelector('.turn-content') || container;
    if (content.querySelector?.(`${THINKING_SEL}, ${ERROR_SEL}`)) return '';
    const txt = readChunkText(content);
    return /\S/.test(txt) ? txt : '';
  }

  function extractGroupText(groupTurns) {
    const parts = [];
    for (const t of groupTurns) {
      const box = t.querySelector(USER_BOX_SEL) || t;
      const isMediaOnlyHost = t.classList?.contains('user-turn') && !t.classList?.contains('text-chunk-host');
      const txt = extractTurnText(box, isMediaOnlyHost);
      if (txt) parts.push(txt);
    }
    return parts.join('\n\n');
  }

  function isTrailingModelTurn(turn, turns) {
    const idx = turns.indexOf(turn);
    if (idx < 0) return false;
    for (let i = idx + 1; i < turns.length; i++) {
      if (isUserRoleTurn(turns[i])) return false;
    }
    return true;
  }

  // Model 轮次资格单一真相源：挂载与点击共用，彻底杜绝 Thinking / 流式 / 落盘中 / 报错 / 纯思考 / 空占位误挂或误点
  function modelEligibility(turn, container, turns) {
    const list = turns || Array.from(document.querySelectorAll(TURN_SEL));
    if (!turn || !container || isEditingBox(container) || isThoughtTurn(turn, container)) {
      return { eligible: false, canCopy: false, canFork: false, text: '' };
    }
    if (container.querySelector?.(THINKING_SEL)) return { eligible: false, canCopy: false, canFork: false, text: '' };
    const phase = getLocalPhase();
    const trailing = isTrailingModelTurn(turn, list);
    if (trailing && phase !== 'idle') return { eligible: false, canCopy: false, canFork: false, text: '' };
    const text = extractTurnText(container, true);
    if (!text) return { eligible: false, canCopy: false, canFork: false, text: '' };
    if (container.querySelector?.(ERROR_SEL) && !topLevelChunks(container).length) {
      return { eligible: false, canCopy: false, canFork: false, text: '' };
    }
    return { eligible: true, canCopy: true, canFork: phase === 'idle', text };
  }

  function userGroupEligibility(groupTurns) {
    if (!groupTurns?.length) return { eligible: false, canCopy: false, hasAttach: false, editTurn: null, text: '' };
    for (const t of groupTurns) {
      const box = t.querySelector?.(USER_BOX_SEL);
      if (!box || isEditingBox(box)) return { eligible: false, canCopy: false, hasAttach: false, editTurn: null, text: '' };
    }
    const text = extractGroupText(groupTurns);
    const hasAttach = groupHasAttachments(groupTurns);
    if (!text && !hasAttach) return { eligible: false, canCopy: false, hasAttach: false, editTurn: null, text: '' };
    return { eligible: true, canCopy: text.length > 0, hasAttach, editTurn: findGroupEditTurn(groupTurns), text };
  }

  return {
    TURN_SEL, USER_BOX_SEL, MODEL_BOX_SEL, EDIT_BTN_SEL,
    getLocalPhase, isBusy, isEditingBox, isUserRoleTurn, isThoughtTurn,
    userGroupOf, countLogicalRoundsFrom, hasUserAttachments, groupHasAttachments,
    findGroupEditTurn, extractTurnText, extractGroupText, modelEligibility, userGroupEligibility
  };
})();

/**
 * AI Studio Plus - Turn Quick Actions (Copy / Recall / Fork)
 * ISOLATED 世界。消费 AIPTurnDom 的统一资格状态机与 AIPGenerationGuard 本地阶段变化：
 *   1. 每组用户消息底右挂「复制」（有正文时）与「撤回」（按逻辑轮次计数、核对确认快照、保护草稿）；
 *   2. 每条已完成且正文就绪的 AI 正式回复底左挂「复制」与「Fork」，生成中/思考中/落盘中/报错态自动隐藏；
 *   3. 驱动原生菜单前做严格面板归属校验与二次状态复核；支持 init()/destroy() 零残留启停。
 */
globalThis.AIPTurnActions = (() => {
  const dom = globalThis.AIPTurnDom;
  const { TURN_SEL, USER_BOX_SEL, MODEL_BOX_SEL, EDIT_BTN_SEL } = dom;
  const OPTIONS_BTN_SEL = 'button[aria-label="Open options"]';
  const MENU_ITEM_SEL = '.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane button.mat-mdc-menu-item';
  const COMPOSER_SEL = 'textarea[aria-label="Enter a prompt"], ms-prompt-box textarea, footer textarea';
  const MENU_WAIT_MS = 1800;
  const REMOVE_WAIT_MS = 2500;

  const isZh = () => {
    const s = globalThis.AIPSettings;
    if (s && typeof s.resolveLocale === 'function') return s.resolveLocale() === 'zh';
    return String(navigator.language || '').toLowerCase().startsWith('zh');
  };
  const T = () => (isZh() ? {
    copy: '复制', copied: '已复制', recall: '撤回并重新编辑', fork: '从此处分支',
    busyWarn: '当前有生成任务进行中，请等待完成后再操作',
    recallTitle: '撤回此消息？',
    recallLatestWithReply: '将把这条消息放回底部输入框，并删除本轮的提问与 AI 回复。',
    recallLatestOnly: '将把这条消息放回底部输入框，并删除这条提问。',
    recallRounds: n => `将回退到此位置，删除从这里开始的 ${n} 轮对话（含本条及后续提问与 AI 回复），并把本条文字放回底部输入框。`,
    recallAttachOnly: n => n === 1
      ? '本条仅含附件且无法原位编辑，确认后将删除本轮附件与 AI 回复（无文字可回填）。'
      : `本条仅含附件且无法原位编辑，确认后将删除从这里开始的 ${n} 轮对话及本轮附件（无文字可回填）。`,
    draftWarn: '底部输入框已有未发送草稿，确认撤回后将被替换。',
    keepAttach: '保留本轮附件',
    keepAttachOn: '保留原消息中的已上传附件，仅删除后续回复并直接进入本条原位编辑（改完点运行即可重发）。',
    keepAttachOff: '连同本轮附件及后续对话一并删除，仅将文字放回底部输入框（附件需重新上传）。',
    cancel: '取消', confirmRecall: '撤回', close: '关闭',
    rangeChanged: '对话内容已变化，请重新确认撤回',
    draftPreserved: '底部输入框已变化，撤回的原文已复制到剪贴板',
    draftCopyFailed: '底部输入框已变化且剪贴板写入被拒绝，未能回填原文',
    recallFailed: '部分消息未能自动删除，已停止后续回填，请手动检查',
    composerMissing: '未找到底部输入框，已取消撤回',
    editMissing: '当前消息不可进入原位编辑，已取消撤回',
    forkFailed: '未找到官方 Branch from here 菜单项'
  } : {
    copy: 'Copy', copied: 'Copied', recall: 'Recall to input', fork: 'Branch from here',
    busyWarn: 'Wait for active generation to finish first',
    recallTitle: 'Recall this message?',
    recallLatestWithReply: 'Move this message back to the input box and remove this round (your prompt and the AI reply).',
    recallLatestOnly: 'Move this message back to the input box and remove this prompt.',
    recallRounds: n => `Roll back to here, remove ${n} rounds of conversation from this point on, and restore this message to the input box.`,
    recallAttachOnly: n => n === 1
      ? 'This turn contains only attachments and cannot be edited inline. Confirming will delete the attachments and AI reply.'
      : `This turn contains only attachments and cannot be edited inline. Confirming will delete ${n} rounds including these attachments.`,
    draftWarn: 'Your current draft in the input box will be replaced.',
    keepAttach: 'Keep attachments in this round',
    keepAttachOn: 'Keep uploaded files intact, delete all following replies, and open inline edit mode for this prompt.',
    keepAttachOff: 'Delete this prompt, its attachments, and all following turns; restore text only to the input box.',
    cancel: 'Cancel', confirmRecall: 'Recall', close: 'Close',
    rangeChanged: 'Conversation changed — please confirm recall again',
    draftPreserved: 'Input box changed — recalled prompt was copied to your clipboard',
    draftCopyFailed: 'Input box changed and clipboard write was denied',
    recallFailed: 'Could not delete every turn automatically — stopped without modifying input',
    composerMissing: 'Bottom input box not found — recall cancelled',
    editMissing: 'Inline edit button not available — recall cancelled',
    forkFailed: 'Could not find native Branch from here menu item'
  });

  const copiedTimers = new WeakMap();
  let active = false, working = false, observer = null, guardUnsub = null;
  let frame = 0, modal = null, toastTimer = 0, toastEl = null, opCtrl = null;

  const el = (tag, cls, text, attrs, kids) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    if (attrs) for (const [k, v] of Object.entries(attrs)) (k === 'role' || k.includes('-') ? node.setAttribute(k, v) : (node[k] = v));
    if (kids) node.append(...kids);
    return node;
  };
  const iconEl = name => el('span', 'material-symbols-outlined notranslate aip-turn-icon', name, { 'aria-hidden': 'true' });

  function showToast(text) {
    clearTimeout(toastTimer);
    if (!toastEl || !toastEl.isConnected) {
      toastEl = el('div', 'aip-turn-toast', null, { role: 'status', 'aria-live': 'polite' });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastTimer = setTimeout(() => { if (toastEl) toastEl.hidden = true; }, 3400);
  }

  async function writeClipboard(text) {
    if (!text) return false;
    try { if (typeof navigator.clipboard?.writeText === 'function') { await navigator.clipboard.writeText(text); return true; } } catch (_) {}
    return false;
  }

  function setBtnLabel(btn, label) { btn.setAttribute('aria-label', label); btn.dataset.aipTip = label; btn.removeAttribute('title'); }

  function flashCopied(btn) {
    const sym = btn.querySelector('.aip-turn-icon');
    if (!sym) return;
    const prevTimer = copiedTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);
    sym.textContent = 'check';
    btn.classList.add('is-copied');
    setBtnLabel(btn, T().copied);
    copiedTimers.set(btn, setTimeout(() => {
      copiedTimers.delete(btn);
      if (!btn.isConnected) return;
      sym.textContent = 'content_copy';
      btn.classList.remove('is-copied');
      setBtnLabel(btn, T().copy);
    }, 1400));
  }

  function waitForDom(predicate, timeoutMs, signal) {
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      const hit = predicate();
      if (hit) return resolve(hit);
      let done = false;
      const finish = val => {
        if (done) return;
        done = true; clearTimeout(timer); obs.disconnect(); signal?.removeEventListener('abort', onAbort); resolve(val);
      };
      const onAbort = () => finish(null);
      const obs = new MutationObserver(() => { const res = predicate(); if (res) finish(res); });
      obs.observe(document.body, { childList: true, subtree: true, attributes: true });
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  function findOwnedMenuPanel(trigger, beforePanels) {
    const refId = trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-owns') || '';
    if (refId) {
      for (const id of refId.trim().split(/\s+/)) {
        const node = id && document.getElementById(id);
        if (node && node.isConnected && !beforePanels.has(node)) return node;
      }
    }
    const panes = Array.from(document.querySelectorAll('.cdk-overlay-pane'));
    for (let i = panes.length - 1; i >= 0; i--) {
      const pane = panes[i];
      if (!beforePanels.has(pane) && (pane.querySelector('.mat-mdc-menu-panel') || pane.querySelector('[role="menu"]'))) return pane;
    }
    return null;
  }

  function findOptionsTrigger(turn) {
    const direct = turn.querySelector(OPTIONS_BTN_SEL);
    if (direct) return direct;
    for (const btn of turn.querySelectorAll('button')) {
      const sym = btn.querySelector('.material-symbols-outlined, mat-icon')?.textContent?.trim();
      if (sym === 'more_vert') return btn;
    }
    return null;
  }

  function matchMenuItem(node, iconNames, textRe) {
    const sym = node.querySelector('.material-symbols-outlined, mat-icon')?.textContent?.trim() || '';
    if (sym && iconNames.includes(sym)) return true;
    return textRe.test(node.textContent || '');
  }

  async function triggerTurnMenu(turn, matcher, hideFlash, signal, canProceed) {
    if (!active || signal?.aborted || !turn.isConnected || (canProceed && !canProceed())) return false;
    const trigger = findOptionsTrigger(turn);
    if (!trigger) return false;
    const beforePanels = new Set(document.querySelectorAll('.cdk-overlay-pane, [role="menu"]'));
    const conceal = hideFlash && !document.querySelector(MENU_ITEM_SEL);
    if (conceal) document.documentElement.dataset.aipMenuDriver = '1';
    try {
      trigger.click();
      const found = await waitForDom(() => {
        const panel = findOwnedMenuPanel(trigger, beforePanels);
        if (!panel) return null;
        const items = Array.from(panel.querySelectorAll('[role="menuitem"], button.mat-mdc-menu-item'));
        const hit = items.find(node => !node.disabled && node.getAttribute('aria-disabled') !== 'true' && matcher(node));
        return hit ? { panel, item: hit } : null;
      }, MENU_WAIT_MS, signal);
      if (!found || !active || signal?.aborted || (canProceed && !canProceed())) {
        if (findOwnedMenuPanel(trigger, beforePanels)) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return false;
      }
      found.item.click();
      await waitForDom(() => !found.panel.isConnected || !found.panel.querySelector('[role="menuitem"], button.mat-mdc-menu-item'), 800, signal);
      return true;
    } finally {
      if (conceal) delete document.documentElement.dataset.aipMenuDriver;
    }
  }

  function fillComposer(text) {
    const box = document.querySelector(COMPOSER_SEL);
    if (!box) return false;
    const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLTextAreaElement?.prototype || {}, 'value')?.set;
    if (setter) setter.call(box, text); else box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    box.focus();
    try { box.setSelectionRange(text.length, text.length); } catch (_) {}
    return true;
  }

  function closeModal(restoreEl) {
    if (!modal) return;
    const node = modal;
    modal = null;
    node.remove();
    if (restoreEl && restoreEl.isConnected) restoreEl.focus({ preventScroll: true });
  }

  function openRecallDialog(turn, anchorBtn) {
    if (working) return;
    if (dom.isBusy()) { showToast(T().busyWarn); return; }
    closeModal();
    const turns = Array.from(document.querySelectorAll(TURN_SEL));
    const info = dom.userGroupOf(turns, turn);
    if (!info) return;
    const state = dom.userGroupEligibility(info.group);
    if (!state.eligible) return;
    const rounds = dom.countLogicalRoundsFrom(turns, info.start);
    const hasReplyAfter = info.end < turns.length - 1;
    const canKeepEdit = state.hasAttach && !!state.editTurn;
    const attachOnlyDrop = state.hasAttach && !canKeepEdit && !state.text;
    const composer = document.querySelector(COMPOSER_SEL);
    const initialDraft = composer && typeof composer.value === 'string' ? composer.value : '';
    const dict = T();

    const titleId = 'aip-recall-title', descId = 'aip-recall-desc';
    const descText = attachOnlyDrop
      ? dict.recallAttachOnly(rounds)
      : (rounds === 1 ? (hasReplyAfter ? dict.recallLatestWithReply : dict.recallLatestOnly) : dict.recallRounds(rounds));
    const desc = el('p', 'aip-modal-desc', descText, { id: descId });
    const draftNote = !attachOnlyDrop && initialDraft.trim().length > 0 ? el('p', 'aip-modal-draft-warn', dict.draftWarn) : null;

    let keepInput = null, attachBlock = null;
    if (canKeepEdit) {
      keepInput = el('input', 'aip-modal-check-input', null, { type: 'checkbox' });
      keepInput.checked = true;
      const note = el('span', 'aip-modal-check-note', dict.keepAttachOn);
      if (draftNote) draftNote.hidden = true;
      keepInput.addEventListener('change', () => {
        note.textContent = keepInput.checked ? dict.keepAttachOn : dict.keepAttachOff;
        if (draftNote) draftNote.hidden = keepInput.checked;
      });
      attachBlock = el('label', 'aip-modal-check', null, null, [
        keepInput,
        el('span', 'aip-modal-check-copy', null, null, [el('span', 'aip-modal-check-title', dict.keepAttach), note])
      ]);
    }

    const snapshot = {
      startPath: location.pathname, group: info.group.slice(), expectedTail: turns[turns.length - 1],
      text: state.text, editTurn: state.editTurn, initialDraft
    };
    const closeBtn = el('button', 'aip-modal-close', null, { type: 'button', 'aria-label': dict.close }, [iconEl('close')]);
    const cancelBtn = el('button', 'aip-modal-btn', dict.cancel, { type: 'button' });
    const confirmBtn = el('button', 'aip-modal-btn is-danger', dict.confirmRecall, { type: 'button' });
    closeBtn.addEventListener('click', () => closeModal(anchorBtn));
    cancelBtn.addEventListener('click', () => closeModal(anchorBtn));
    confirmBtn.addEventListener('click', () => {
      const keep = !!(keepInput && keepInput.checked);
      closeModal();
      executeRecall(snapshot, keep);
    });

    const card = el('div', 'aip-modal-card', null, {
      role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': descId
    }, [
      el('div', 'aip-modal-head', null, null, [el('h2', 'aip-modal-title', dict.recallTitle, { id: titleId }), closeBtn]),
      desc, ...(draftNote ? [draftNote] : []), ...(attachBlock ? [attachBlock] : []),
      el('div', 'aip-modal-actions', null, null, [cancelBtn, confirmBtn])
    ]);
    const backdrop = el('div', 'aip-modal-backdrop', null, null, [card]);
    backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(anchorBtn); });
    card.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeModal(anchorBtn); } });
    document.body.appendChild(backdrop);
    modal = backdrop;
    confirmBtn.focus({ preventScroll: true });
  }

  async function executeRecall(snap, keepAttachments) {
    const firstTurn = snap.group[0], lastTurn = snap.group[snap.group.length - 1];
    if (!active || working || !firstTurn?.isConnected || !lastTurn?.isConnected) return;
    if (dom.isBusy()) { showToast(T().busyWarn); return; }
    if (location.pathname !== snap.startPath) { showToast(T().rangeChanged); return; }
    const initTurns = Array.from(document.querySelectorAll(TURN_SEL));
    if (initTurns[initTurns.length - 1] !== snap.expectedTail) { showToast(T().rangeChanged); return; }
    if (!keepAttachments && snap.text && !document.querySelector(COMPOSER_SEL)) { showToast(T().composerMissing); return; }
    if (keepAttachments && !snap.editTurn?.isConnected) { showToast(T().editMissing); return; }

    const signal = opCtrl?.signal || null;
    const stopAnchor = keepAttachments ? lastTurn : firstTurn;
    const canDelete = tail => () => active && !signal?.aborted && !dom.isBusy() && location.pathname === snap.startPath && tail.isConnected && stopAnchor.isConnected;
    working = true;
    try {
      let failed = false;
      while (true) {
        if (!active || signal?.aborted || dom.isBusy() || location.pathname !== snap.startPath || !stopAnchor.isConnected) { failed = true; break; }
        const turns = Array.from(document.querySelectorAll(TURN_SEL));
        if (turns.indexOf(stopAnchor) < 0) { failed = true; break; }
        const tail = turns[turns.length - 1];
        if (keepAttachments && tail === stopAnchor) break;
        if (!findOptionsTrigger(tail)) {
          try { tail.scrollIntoView({ block: 'center' }); } catch (_) {}
          await waitForDom(() => findOptionsTrigger(tail), 800, signal);
        }
        const prevCount = turns.length;
        const ok = await triggerTurnMenu(tail, item => matchMenuItem(item, ['delete', 'delete_outline'], /\bdelete\b/i), true, signal, canDelete(tail));
        if (!ok) { failed = true; break; }
        const gone = await waitForDom(() => !tail.isConnected && document.querySelectorAll(TURN_SEL).length < prevCount, REMOVE_WAIT_MS, signal);
        if (!gone) { failed = true; break; }
        if (!keepAttachments && tail === stopAnchor) break;
      }
      if (failed || !active || signal?.aborted || location.pathname !== snap.startPath) {
        if (active && !signal?.aborted) showToast(T().recallFailed);
        return;
      }
      if (keepAttachments) {
        if (snap.editTurn?.isConnected) snap.editTurn.querySelector(EDIT_BTN_SEL)?.click();
      } else if (snap.text) {
        const box = document.querySelector(COMPOSER_SEL);
        if (box && box.value === snap.initialDraft) fillComposer(snap.text);
        else showToast((await writeClipboard(snap.text)) ? T().draftPreserved : T().draftCopyFailed);
      }
    } finally { working = false; }
  }

  async function onCopyClick(container, isModel, btn) {
    if (!active || working) return;
    const turn = container.closest(TURN_SEL);
    if (!turn) return;
    if (isModel) {
      const state = dom.modelEligibility(turn, container);
      if (!state.canCopy) return;
      const startPath = location.pathname;
      const canCopyNow = () => active && location.pathname === startPath && dom.modelEligibility(turn, container).canCopy;
      working = true;
      let usedNative = false;
      try { usedNative = await triggerTurnMenu(turn, item => matchMenuItem(item, ['markdown_copy'], /copy as markdown/i), true, opCtrl?.signal || null, canCopyNow); }
      finally { working = false; }
      if (usedNative) { flashCopied(btn); return; }
      if (!active || !dom.modelEligibility(turn, container).canCopy) return;
      if (await writeClipboard(state.text)) flashCopied(btn);
      return;
    }
    const info = dom.userGroupOf(Array.from(document.querySelectorAll(TURN_SEL)), turn);
    const state = info ? dom.userGroupEligibility(info.group) : null;
    if (!state?.canCopy) return;
    if (await writeClipboard(state.text)) flashCopied(btn);
  }

  async function onForkClick(container) {
    if (!active || working) return;
    const turn = container.closest(TURN_SEL);
    if (!turn) return;
    if (dom.isBusy()) { showToast(T().busyWarn); return; }
    if (!dom.modelEligibility(turn, container).canFork) return;
    const startPath = location.pathname;
    const canForkNow = () => active && location.pathname === startPath && !dom.isBusy() && dom.modelEligibility(turn, container).canFork;
    working = true;
    try {
      if (!await triggerTurnMenu(turn, item => matchMenuItem(item, ['arrow_split', 'call_split'], /branch from here/i), true, opCtrl?.signal || null, canForkNow) && active && !dom.isBusy()) {
        showToast(T().forkFailed);
      }
    } finally { working = false; }
  }

  function makeActionBtn(iconName, label, cls, onClick) {
    const btn = el('button', `aip-turn-btn ${cls}`, null, { type: 'button', 'aria-label': label }, [iconEl(iconName)]);
    btn.dataset.aipTip = label;
    btn.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); onClick(btn); });
    return btn;
  }

  function decorateUser(container, turns) {
    const turn = container.closest(TURN_SEL);
    const existing = container.querySelector(':scope > .aip-user-bar');
    const info = turn ? dom.userGroupOf(turns, turn) : null;
    if (!info || info.group[info.group.length - 1] !== turn) { existing?.remove(); return; }
    const state = dom.userGroupEligibility(info.group);
    if (!state.eligible) { existing?.remove(); return; }
    const wantCopy = state.canCopy;
    if (existing) {
      const hasCopy = !!existing.querySelector('.aip-btn-copy');
      if (hasCopy === wantCopy) return;
      existing.remove();
    }
    const dict = T();
    const btns = wantCopy
      ? [makeActionBtn('content_copy', dict.copy, 'aip-btn-copy', btn => onCopyClick(container, false, btn)),
         makeActionBtn('undo', dict.recall, 'aip-btn-recall', btn => openRecallDialog(turn, btn))]
      : [makeActionBtn('undo', dict.recall, 'aip-btn-recall', btn => openRecallDialog(turn, btn))];
    container.appendChild(el('div', 'aip-turn-bar aip-user-bar', null, null, btns));
  }

  function decorateModel(container, turns) {
    const turn = container.closest(TURN_SEL);
    const footer = container.querySelector(':scope > .turn-footer');
    const existing = container.querySelector('.aip-model-bar');
    if (!dom.modelEligibility(turn, container, turns).eligible) { existing?.remove(); return; }
    if (existing) {
      if (footer && existing.parentElement !== footer) { existing.classList.remove('is-standalone'); footer.prepend(existing); }
      return;
    }
    const dict = T();
    const bar = el('div', footer ? 'aip-turn-bar aip-model-bar' : 'aip-turn-bar aip-model-bar is-standalone', null, null, [
      makeActionBtn('content_copy', dict.copy, 'aip-btn-copy', btn => onCopyClick(container, true, btn)),
      makeActionBtn('arrow_split', dict.fork, 'aip-btn-fork', () => onForkClick(container))
    ]);
    if (footer) footer.prepend(bar);
    else container.appendChild(bar);
  }

  function scan() {
    frame = 0;
    if (!active) return;
    const turns = Array.from(document.querySelectorAll(TURN_SEL));
    document.querySelectorAll(USER_BOX_SEL).forEach(box => decorateUser(box, turns));
    document.querySelectorAll(MODEL_BOX_SEL).forEach(box => decorateModel(box, turns));
  }

  function scheduleScan() { if (active && !frame) frame = requestAnimationFrame(scan); }

  function init() {
    if (active) return;
    active = true;
    opCtrl = new AbortController();
    guardUnsub = globalThis.AIPGenerationGuard?.subscribe?.(() => scheduleScan()) || null;
    scan();
    if (typeof MutationObserver === 'function' && document.body) {
      observer = new MutationObserver(records => {
        for (const r of records) {
          if (r.target instanceof Element && r.target.closest('.aip-turn-bar, .aip-modal-backdrop, .aip-turn-toast, #aip-history')) continue;
          scheduleScan();
          break;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-label', 'disabled'] });
    }
  }

  function destroy() {
    if (!active) return;
    active = false; opCtrl?.abort(); opCtrl = null; working = false;
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    clearTimeout(toastTimer); observer?.disconnect(); observer = null;
    guardUnsub?.(); guardUnsub = null;
    closeModal(); toastEl?.remove(); toastEl = null;
    delete document.documentElement.dataset.aipMenuDriver;
    document.querySelectorAll('.aip-turn-bar').forEach(node => node.remove());
  }

  function refreshLabels() {
    if (!active) return;
    const dict = T();
    document.querySelectorAll('.aip-btn-copy').forEach(b => { if (!b.classList.contains('is-copied')) setBtnLabel(b, dict.copy); });
    document.querySelectorAll('.aip-btn-recall').forEach(b => setBtnLabel(b, dict.recall));
    document.querySelectorAll('.aip-btn-fork').forEach(b => setBtnLabel(b, dict.fork));
  }

  return {
    init, destroy, scan, refreshLabels,
    extractTurnText: dom.extractTurnText,
    hasUserAttachments: dom.hasUserAttachments,
    countLogicalRoundsFrom: dom.countLogicalRoundsFrom
  };
})();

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
