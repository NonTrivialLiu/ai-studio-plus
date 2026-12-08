/* 由 scripts/build.mjs 生成，请勿手改：修改 extension/src 或 extension/styles 后运行 npm run build。 */
/* background.js ← src/background.js */
/**
 * AI Studio Plus - Zero-Permission Tab Switcher Service Worker
 * MV3 事件驱动后台脚本（闲时自动休眠、零新增 manifest 权限）：
 *   1. 应内容脚本请求返回其浏览器原生 { chromeTabId, windowId }（基于 sender.tab，无须 tabs 权限）；
 *   2. 跨标签一键切换时先校验目标标签存活、未休眠 (discarded) 且仍运行本扩展指定 tabId，
 *      防止页面脚本伪造跨源 tabId 或误激活已休眠标签引发重载，通过后调用 tabs.update / windows.update 切前台。
 */
globalThis.AIPBackground = (() => {
  const CHANNEL = 'aistudio-plus:sw:v1';
  const TAB_ID_RE = /^t[a-z0-9]{4,32}$/;

  function isValidSender(sender) {
    const rtId = globalThis.chrome?.runtime?.id;
    return !!(
      sender && rtId && sender.id === rtId &&
      sender.frameId === 0 && sender.tab &&
      Number.isInteger(sender.tab.id) && sender.tab.id > 0
    );
  }

  function callApi(api, method, ...args) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ok = val => { if (!settled) { settled = true; resolve(val); } };
      const err = e => { if (!settled) { settled = true; reject(e); } };
      try {
        const ret = api[method](...args, res => {
          const le = globalThis.chrome?.runtime?.lastError;
          if (le) err(new Error(le.message || 'chrome error'));
          else ok(res);
        });
        if (ret && typeof ret.then === 'function') ret.then(ok, err);
      } catch (e) { err(e); }
    });
  }

  async function focusVerifiedTab(targetChromeTabId, expectedTabId, senderWindowId) {
    const tabsApi = globalThis.chrome?.tabs;
    const windowsApi = globalThis.chrome?.windows;
    if (!tabsApi || typeof tabsApi.get !== 'function' || typeof tabsApi.update !== 'function') {
      return { ok: false, reason: 'unavailable' };
    }
    let tab;
    try {
      tab = await callApi(tabsApi, 'get', targetChromeTabId);
    } catch (_) {
      return { ok: false, reason: 'not-found' };
    }
    if (!tab || !Number.isInteger(tab.id) || tab.discarded) return { ok: false, reason: 'not-found' };

    let ack = null;
    try {
      ack = await callApi(
        tabsApi,
        'sendMessage',
        tab.id,
        { channel: CHANNEL, type: 'verify-tab', tabId: expectedTabId },
        { frameId: 0 }
      );
    } catch (_) {
      return { ok: false, reason: 'not-found' };
    }
    if (!ack || ack.ok !== true) return { ok: false, reason: (ack && ack.reason) || 'mismatch' };

    try {
      const updated = await callApi(tabsApi, 'update', tab.id, { active: true });
      const winId = Number.isInteger(updated?.windowId) ? updated.windowId : tab.windowId;
      if (windowsApi && typeof windowsApi.update === 'function' &&
          Number.isInteger(winId) && winId !== senderWindowId) {
        await callApi(windowsApi, 'update', winId, { focused: true });
      }
      return { ok: true };
    } catch (_) {
      return { ok: false, reason: 'focus-failed' };
    }
  }

  function handleMessage(msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object' || msg.channel !== CHANNEL) return false;
    if (!isValidSender(sender)) {
      sendResponse({ ok: false, reason: 'unauthorized' });
      return false;
    }
    if (msg.type === 'who-am-i') {
      sendResponse({ ok: true, chromeTabId: sender.tab.id, windowId: sender.tab.windowId });
      return false;
    }
    if (msg.type === 'focus-tab') {
      const targetId = msg.chromeTabId;
      const expectedTabId = msg.tabId;
      if (!Number.isInteger(targetId) || targetId <= 0 || typeof expectedTabId !== 'string' || !TAB_ID_RE.test(expectedTabId)) {
        sendResponse({ ok: false, reason: 'invalid' });
        return false;
      }
      if (targetId === sender.tab.id) {
        sendResponse({ ok: true, self: true });
        return false;
      }
      focusVerifiedTab(targetId, expectedTabId, sender.tab.windowId)
        .then(result => { try { sendResponse(result); } catch (_) {} })
        .catch(() => { try { sendResponse({ ok: false, reason: 'error' }); } catch (_) {} });
      return true;
    }
    return false;
  }

  const onMessage = globalThis.chrome?.runtime?.onMessage;
  if (onMessage && typeof onMessage.addListener === 'function') {
    onMessage.addListener(handleMessage);
  }

  return { CHANNEL, handleMessage };
})();
