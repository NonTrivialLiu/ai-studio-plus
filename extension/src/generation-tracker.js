/**
 * AI Studio Plus - Generation Tracker
 * 运行在宿主页面的 MAIN 世界（随 interceptor.js 打包）：
 *   1. 追踪在途 GenerateContent / Interaction / 多模态生成请求，识别流式生成态 (streaming)；
 *   2. 在流正常结束后进入 3000ms Drive 防抖落盘守卫态 (pending-save，上限 6500ms 兜底防卡死)；
 *   3. 监听 CreatePrompt / UpdatePrompt 返回 200 并提取真实 promptId，确认落盘后回归 idle (saved: true)。
 */
globalThis.AIPGenerationTracker = (() => {
  const protocol = globalThis.AIPProtocol;
  const ID = protocol.ID_PATTERN;
  const GEN_RPC = /MakerSuiteService\/(GenerateContent|StreamGenerateContent|CreateInteractionStream|GetInteractionStream|GenerateImage|GenerateVideo)(?=[?#]|$)/;
  const ROUTE = /^\/prompts\/(?!new_chat(?:\/|$))([A-Za-z0-9_-]{1,128})(?:[/?#]|$)/;
  const PROMPT_REF = /prompts\/([A-Za-z0-9_-]{1,128})/;
  const SAVE_GUARD_MAX_MS = 6500;

  const activeTrackers = new Set();
  let phase = 'idle';          // 'idle' | 'streaming' | 'pending-save'
  let promptId = null;
  let startedPath = '';
  let streamStartedAt = 0;
  let streamEndedAt = 0;
  let saveTimer = 0;

  function pathnameOf(path) {
    return typeof path === 'string' ? path.split(/[?#]/)[0] : location.pathname;
  }

  function promptIdFromPath(path) {
    const match = ROUTE.exec(pathnameOf(path));
    return match && ID.test(match[1]) ? match[1] : null;
  }

  function promptIdFromText(text) {
    if (typeof text !== 'string' || !text) return null;
    const match = PROMPT_REF.exec(text);
    return match && ID.test(match[1]) ? match[1] : null;
  }

  function emit(extra) {
    protocol.send(protocol.GENERATION, Object.assign({ phase, promptId }, extra || null));
  }

  function clearSaveTimer() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
  }

  function finishIdle(saved, reason, finalPromptId) {
    clearSaveTimer();
    const resolvedId = finalPromptId !== undefined ? finalPromptId : promptId;
    phase = 'idle';
    promptId = null;
    startedPath = '';
    streamStartedAt = 0;
    streamEndedAt = 0;
    emit({ promptId: resolvedId || null, saved: !!saved, reason: reason || null });
  }

  function isGenerateUrl(url) {
    return typeof url === 'string' && GEN_RPC.test(url);
  }

  function isWatchingSave() {
    return phase === 'pending-save' || (phase === 'streaming' && !promptId);
  }

  function onStart(tracker) {
    if (!tracker || tracker.kind !== 'generate' || activeTrackers.has(tracker)) return;
    clearSaveTimer();
    // 全新一轮生成强制从当前路由重建 promptId，防止上轮残留 ID 串话到 new_chat
    if (activeTrackers.size === 0) {
      startedPath = location.pathname;
      promptId = promptIdFromPath(startedPath);
      streamStartedAt = Date.now();
    }
    activeTrackers.add(tracker);
    phase = 'streaming';
    emit({ reason: 'start' });
  }

  function onEnd(tracker, ok, text) {
    if (!tracker) return;
    if (tracker.kind === 'generate') {
      if (!activeTrackers.delete(tracker)) return;
      if (activeTrackers.size > 0) return;
      if (!ok || tracker.aborted) {
        finishIdle(false, tracker.aborted ? 'aborted' : 'error', promptId);
        return;
      }
      const curId = promptIdFromPath();
      const onStartedNewChat = !promptIdFromPath(startedPath) && pathnameOf() === startedPath;
      if ((promptId && curId !== promptId && !onStartedNewChat) || (!promptId && pathnameOf() !== startedPath && !curId)) {
        finishIdle(false, 'route-changed', promptId);
        return;
      }
      if (!promptId) promptId = curId;
      phase = 'pending-save';
      streamEndedAt = Date.now();
      emit({ reason: 'stream-done' });
      clearSaveTimer();
      saveTimer = setTimeout(() => {
        saveTimer = 0;
        if (phase === 'pending-save') finishIdle(false, 'save-timeout', promptId);
      }, SAVE_GUARD_MAX_MS);
      return;
    }
    if ((tracker.kind === 'create' || tracker.kind === 'update') && ok) {
      const savedId = promptIdFromText(text) || promptIdFromText(tracker.body) || promptIdFromPath();
      if (phase === 'streaming' && !promptId && savedId && (!tracker.sentAt || tracker.sentAt >= streamStartedAt)) {
        promptId = savedId;
        emit({ reason: 'id-bound' });
        return;
      }
      const saveFloor = tracker.kind === 'create' ? streamStartedAt : streamEndedAt;
      if (phase === 'pending-save' && savedId && (!tracker.sentAt || tracker.sentAt >= saveFloor) && (!promptId || savedId === promptId)) {
        finishIdle(true, 'saved', savedId);
      }
    }
  }

  // fetch 流式生成消费克隆体以感知流结束；任何克隆/读取异常均安全退化为 false，避免 inflight 泄漏
  function watchFetch(tracker, pending, settle) {
    pending.then(response => {
      if (!response || !response.ok) return settle(tracker, false, '');
      try {
        const copy = typeof response.clone === 'function' ? response.clone() : null;
        const reader = copy && copy.body && typeof copy.body.getReader === 'function' ? copy.body.getReader() : null;
        if (!reader) return settle(tracker, false, '');
        const drain = () => {
          try {
            reader.read().then(
              chunk => (chunk && !chunk.done ? drain() : settle(tracker, true, '')),
              err => {
                if (err && err.name === 'AbortError') tracker.aborted = true;
                settle(tracker, false, '');
              }
            );
          } catch (_) {
            settle(tracker, false, '');
          }
        };
        drain();
      } catch (_) {
        settle(tracker, false, '');
      }
    }, err => {
      if (err && err.name === 'AbortError') tracker.aborted = true;
      settle(tracker, false, '');
    });
  }

  function onRoute(path) {
    if (phase === 'idle') return;
    const nextPath = pathnameOf(path);
    const nextId = promptIdFromPath(nextPath);
    if (promptId && nextId !== promptId) {
      activeTrackers.clear();
      finishIdle(false, 'route-changed', promptId);
      return;
    }
    // new_chat 未绑定 ID 时，跳去 /library 等非会话页说明已离开原组件
    if (!promptId && nextPath !== startedPath && !nextId) {
      activeTrackers.clear();
      finishIdle(false, 'route-changed', null);
    }
  }

  function replay() {
    if (phase !== 'idle') emit({ reason: 'replay' });
  }

  return { isGenerateUrl, isWatchingSave, onStart, onEnd, watchFetch, onRoute, replay };
})();
