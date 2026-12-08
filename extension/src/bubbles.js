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
