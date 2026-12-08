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
