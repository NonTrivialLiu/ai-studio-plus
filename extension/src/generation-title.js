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
