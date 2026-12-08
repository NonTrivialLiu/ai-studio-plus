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
