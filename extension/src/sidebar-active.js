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
