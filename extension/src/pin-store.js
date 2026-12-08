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
