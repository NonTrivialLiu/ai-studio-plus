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
