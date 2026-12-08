/* 由 scripts/build.mjs 生成，请勿手改：修改 extension/src 或 extension/styles 后运行 npm run build。 */
/* interceptor.js ← src/protocol.js + src/prompts-parser.js + src/generation-tracker.js + src/interceptor.js */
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
 * AI Studio Plus - Prompts Parser
 * 解析 MakerSuiteService/ListPrompts 的请求体与响应体。纯函数，不依赖 DOM。
 *
 * 线上编码（2026-11 实测，Content-Type: application/json+protobuf，jspb 数组 JSON）：
 *   请求  [每页条数, 游标?]                  例：[100] 或 [100, "~!!~…"]
 *   响应  [[记录, 记录, …], 下一页游标?]      末页没有游标
 *   记录  ["prompts/<id>", null, null, null, 元数据, …]
 *   元数据 [标题, null, [作者, …], null, [[秒, 纳秒], 修改者], …]
 * 其中 [秒, 纳秒] 是会话的更新时间（History 页的 "Updated" 列，也是服务端的排序键）。
 */
globalThis.AIPPromptsParser = (() => {
  const ID = globalThis.AIPProtocol?.ID_PATTERN || /^[A-Za-z0-9_-]{1,128}$/;
  const collapseSpaces = globalThis.AIPProtocol?.collapseSpaces || (v => String(v ?? '').replace(/\s+/g, ' ').trim());
  const MAX_PAGE_SIZE = 1000;
  const XSSI_PREFIX = ")]}'";

  // JSON.parse 前剥掉 Google 的 XSSI 防护前缀。认不出时返回 null。
  function parseJson(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const xssi = text.indexOf(XSSI_PREFIX);
    try {
      return JSON.parse(xssi >= 0 ? text.slice(xssi + XSSI_PREFIX.length) : text);
    } catch (_) {
      return null;
    }
  }

  // google.protobuf.Timestamp 的数组编码：[秒（字符串）, 纳秒]。无效时返回 null。
  function toMillis(value) {
    if (!Array.isArray(value)) return null;
    const seconds = Number(value[0]);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return seconds * 1000 + Math.floor((Number(value[1]) || 0) / 1e6);
  }

  function toRecord(record) {
    if (!Array.isArray(record) || typeof record[0] !== 'string' || !record[0].startsWith('prompts/')) return null;
    const id = record[0].slice('prompts/'.length);
    if (!ID.test(id)) return null;
    const meta = Array.isArray(record[4]) ? record[4] : null;
    return {
      id,
      title: meta && typeof meta[0] === 'string' ? collapseSpaces(meta[0]) : '',
      updatedAt: meta ? toMillis(meta[4] && meta[4][0]) : null
    };
  }

  // 响应体 → { items, nextPageToken, unrecognized }；整体认不出时返回 null。
  function parseResponse(text) {
    const data = parseJson(text);
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
    const items = [];
    let unrecognized = 0;
    for (const record of data[0]) {
      const item = toRecord(record);
      if (item) items.push(item);
      else unrecognized += 1;
    }
    return {
      items,
      nextPageToken: typeof data[1] === 'string' && data[1] ? data[1] : null,
      unrecognized
    };
  }

  // 请求体 → { pageSize, token, folder }；整体认不出时返回 null。
  function parseRequest(body) {
    const data = parseJson(body);
    if (!Array.isArray(data)) return null;
    const size = Number(data[0]);
    return {
      pageSize: Number.isInteger(size) && size > 0 && size <= MAX_PAGE_SIZE ? size : null,
      token: typeof data[1] === 'string' && data[1] ? data[1] : null,
      folder: typeof data[2] === 'string' ? data[2] : null       // 会话所在的文件夹 (Google Drive)，默认位置为空
    };
  }

  // ---- 改名 / 复制 (结构取自官方客户端) ----------------------------------------------------------
  // ResolveDriveResource 返回的是完整会话：[记录]。列表接口给的记录缺下标 3 的模型配置（下标 4 的元数据字段之前），
  // 所以凡是整体提交 (UpdatePrompt / CreatePrompt) 之前都必须先取这一份。
  function parseFullPrompt(text) {
    const data = parseJson(text);
    if (!Array.isArray(data) || !Array.isArray(data[0]) || typeof data[0][0] !== 'string') return null;
    return data[0];
  }

  function titleOf(record) {
    const meta = Array.isArray(record) && Array.isArray(record[4]) ? record[4] : null;
    return meta && typeof meta[0] === 'string' ? meta[0] : '';
  }

  // 深拷贝后改标题：绝不改动缓存里的原件。
  function withTitle(record, title) {
    const copy = JSON.parse(JSON.stringify(record));
    const meta = Array.isArray(copy[4]) ? copy[4] : [];
    meta[0] = title;
    copy[4] = meta;
    return copy;
  }

  // 官方的 "Make a copy"：清空资源名后按新建提交。
  function asCopy(record, title) {
    const copy = withTitle(record, title);
    copy[0] = '';
    return copy;
  }

  // 改名之后页面内存里的标题可能还是旧值，它之后自己提交 UpdatePrompt 时会把旧标题写回去。
  // 这里判断一份即将发出的请求体要不要改写：
  //   { body }   页面带的还是改名前的旧标题 → 换成新标题
  //   { drop, id } 页面把标题改成了别的值 (用户在官方界面又改了名) → 这道保护不再需要
  //   null       与受保护的会话无关
  function guardTitle(body, guards) {
    if (!guards.size || typeof body !== 'string' || body[0] !== '[') return null;
    let data;
    try {
      data = JSON.parse(body);
    } catch (_) {
      return null;
    }
    const record = Array.isArray(data) ? data[0] : null;
    if (!Array.isArray(record) || typeof record[0] !== 'string' || !record[0].startsWith('prompts/')) return null;
    const guard = guards.get(record[0].slice('prompts/'.length));
    if (!guard) return null;
    const current = titleOf(record);
    if (current === guard.to) return null;
    if (current !== guard.from) return { drop: true, id: record[0].slice('prompts/'.length) };
    const next = data.slice();
    next[0] = withTitle(record, guard.to);
    return { body: JSON.stringify(next) };
  }

  return { parseResponse, parseRequest, parseFullPrompt, titleOf, withTitle, asCopy, guardTitle };
})();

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

/**
 * AI Studio Plus - Interceptor
 * 运行在宿主页面的 MAIN 世界 (document_start)，挂钩 XMLHttpRequest 与 fetch：
 *   1. 读取页面自己发出的 ListPrompts 响应，整理成 { id, title, updatedAt } 推给扩展世界；
 *   2. 应扩展世界的请求，复用页面的地址与请求头代取下一页 (无限滚动)；
 *   3. 应扩展世界的请求执行改名 / 复制 / 删除，做法与官方界面逐字一致；
 *   4. 会话被新建 / 改名 / 删除时通知重新同步，路由变化时通知更新高亮。
 * 不读取 Cookie、不落盘、不解析其它接口的响应体。
 */
(() => {
  // 重入保护：同一个世界只挂钩一次 (manifest 注入与兜底注入可能先后到达)。
  if (globalThis.__AIP_INTERCEPTOR__) return;
  // 若被注入到了扩展世界 (浏览器不支持 content_scripts.world = "MAIN")，挂钩并不生效，
  // 也不打标记，留给 main.js 在 DOM 就绪后走兜底注入。
  const runtime = (globalThis.chrome && globalThis.chrome.runtime) || (globalThis.browser && globalThis.browser.runtime);
  if (runtime && runtime.id) return;
  globalThis.__AIP_INTERCEPTOR__ = true;

  const protocol = globalThis.AIPProtocol;
  const parser = globalThis.AIPPromptsParser;
  const gen = globalThis.AIPGenerationTracker;
  const parseResponse = parser.parseResponse;
  const parseRequest = parser.parseRequest;

  const MARKER = 'data-aip-interceptor';   // DOM 是两个世界共享的，用它告诉 main.js "主世界已就位"
  const isMasterOff = () => document.documentElement?.getAttribute?.('data-aip-master') === '0';
  // 线上地址形如 …/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/ListPrompts：
  // 服务名前是句点。这里只认 "MakerSuiteService/<方法>"，不依赖版本号与前导字符。
  const API = /MakerSuiteService\//;
  const RPC = /MakerSuiteService\/(ListPrompts|CreatePrompt|UpdatePrompt|DeletePrompt)(?=[?#]|$)/;
  const KINDS = { listprompts: 'list', createprompt: 'create', updateprompt: 'update', deleteprompt: 'delete' };
  const ID = protocol.ID_PATTERN;
  const DEFAULT_PAGE_SIZE = 100;
  const REQUEST_TIMEOUT_MS = 20000;
  const PAGE_SETTLE_MS = 15000;
  const FIRST_PAGE_DELAY_MS = 8000;        // 兜底注入晚于页面启动时，等这么久再自己去取首页
  const INVALIDATE_DELAY_MS = 1500;
  const MAX_EMPTY_PAGES = 3;
  const MAX_TITLE_GUARDS = 100;
  const RATE_LIMIT = 60;                    // 每分钟最多代发这么多次请求，兜住任何意外死循环
  const RATE_WINDOW_MS = 60000;

  const nativeFetch = globalThis.fetch;
  const xhrTrackers = new WeakMap();
  const settleWaiters = new Set();
  const requestTimes = [];
  // 在这里改过名的会话：页面内存里的标题可能还是旧值，它之后自己提交时据此纠正。
  const titleGuards = new Map();            // 会话 id → { from: 改名前的标题, to: 新标题 }

  let template = null;       // { url, headers, pageSize, folder }：页面自己请求 ListPrompts 时留下的样板
  let authSource = null;     // 还没见到 ListPrompts 时，先记下任意 MakerSuiteService 请求的地址与请求头
  let nextToken = null;      // 下一页游标；为空表示从头取，或者已经到底
  let exhausted = false;     // 是否已经取到历史末尾
  let firstPage = null;      // 最近一次首页的结果，扩展世界晚到时重放给它
  let firstWanted = false;   // 兜底：扩展世界就绪时手里还没有首页
  let firstDue = false;      // 兜底：等够了 FIRST_PAGE_DELAY_MS，页面仍没送来首页，该自己取了
  let pageInflight = 0;      // 页面自己发出、尚未返回的 ListPrompts 请求数
  let emptyStreak = 0;
  let lastListSentAt = 0;
  let lastPath = '';
  let invalidateTimer = 0;
  let invalidateAt = 0;

  if (document.documentElement) document.documentElement.setAttribute(MARKER, '1');

  // 1. 请求识别 ---------------------------------------------------------------------------------

  // 给一次页面请求归类：list / create / update / delete / api (其它 MakerSuiteService) / null (无关请求)。
  function track(method, url) {
    if (typeof url !== 'string' || !API.test(url)) return { kind: null, method, url: '', headers: {}, body: null };
    let resolved = url;
    try {
      resolved = new URL(url, location.href).href;
    } catch (_) {}
    const match = RPC.exec(resolved);
    const kind = match ? KINDS[match[1].toLowerCase()] : (gen && gen.isGenerateUrl(resolved) ? 'generate' : 'api');
    return { kind, method, url: resolved, headers: {}, body: null, settled: false, aborted: false };
  }

  function responseText(response) {
    try {
      if (response.responseType === '' || response.responseType === 'text') return response.responseText;
      if (response.responseType === 'json') return response.response ? JSON.stringify(response.response) : '';
      if (response.responseType === 'arraybuffer' && response.response) return new TextDecoder().decode(response.response);
    } catch (_) {}
    return '';
  }
  const failureCode = status => (status === 401 || status === 403 ? 'unauthorized' : status === 404 ? 'not-found' : status === 429 ? 'rate-limited' : 'http');

  // 2. 样板：页面怎么请求 ListPrompts，我们就怎么请求 ---------------------------------------------

  function learn(tracker) {
    if (tracker.kind === 'list') {
      const request = parseRequest(tracker.body);
      template = {
        url: tracker.url,
        headers: tracker.headers,
        pageSize: (request && request.pageSize) || (template && template.pageSize) || DEFAULT_PAGE_SIZE,
        folder: request ? (request.folder || '') : ((template && template.folder) || '')
      };
      authSource = null;
    } else if ((tracker.kind === 'api' || tracker.kind === 'generate') && !template) {
      authSource = { url: tracker.url, headers: tracker.headers };
    } else if (template) {
      // 所有 MakerSuiteService 请求携带同一套请求头，其中只有 Authorization 随时间变化：顺手保鲜。
      const name = Object.keys(tracker.headers).find(key => key.toLowerCase() === 'authorization');
      const own = Object.keys(template.headers).find(key => key.toLowerCase() === 'authorization');
      if (name && own) template.headers[own] = tracker.headers[name];
    }
    if (firstDue) takeFirstIfReady();
  }

  function ensureTemplate() {
    if (template) return template;
    if (!authSource) return null;
    // 兜底：页面从未 (或尚未) 请求过 ListPrompts 时，用同一个网关上的其它请求推出它的地址与请求头。
    template = {
      url: authSource.url.replace(/([^/?#]+)([?#].*)?$/, 'ListPrompts$2'),
      headers: authSource.headers,
      pageSize: DEFAULT_PAGE_SIZE,
      folder: ''
    };
    authSource = null;
    return template;
  }

  // 3. 响应处理 ---------------------------------------------------------------------------------

  function settle(tracker, ok, text) {
    if (tracker.settled) return;
    tracker.settled = true;
    if (tracker.cleanup) { tracker.cleanup(); tracker.cleanup = null; }
    if (tracker.kind === 'list') {
      pageInflight = Math.max(0, pageInflight - 1);
      for (const done of Array.from(settleWaiters)) done();
    }
    if (gen) gen.onEnd(tracker, ok, text);
    if (ok) handle(tracker, text);
    if (tracker.kind === 'list' && firstDue) takeFirstIfReady();   // 页面的那次没成功时才轮到自己
  }

  function handle(tracker, text) {
    if (tracker.kind === 'generate') return;
    if (tracker.kind !== 'list') {
      const match = tracker.kind === 'delete' && typeof tracker.body === 'string' && /prompts\/([A-Za-z0-9_-]{1,128})/.exec(tracker.body);
      if (match && ID.test(match[1])) protocol.send(protocol.INVALIDATED, { reason: 'delete', deletedId: match[1], skipRefresh: true });
      return invalidate(tracker.kind);
    }
    if (!text || !text.trim()) return;
    const page = parseResponse(text);
    if (!page) return publishError('unparseable', null);
    // 请求体带游标就是追加页，否则是首页。请求体认不出时，按"手里是否有待取的游标"推断。
    const request = parseRequest(tracker.body);
    const append = request ? !!request.token : !!nextToken;
    nextToken = page.nextPageToken;
    exhausted = !nextToken;
    if (!append) emptyStreak = 0;
    publish(append ? 'append' : 'replace', page, null);
  }

  function invalidate(reason) {
    invalidateAt = Date.now();
    clearTimeout(invalidateTimer);
    invalidateTimer = setTimeout(() => {
      // 页面自己已经重新拉过首页 (例如 History 页删除后会刷新列表)，就不再多请求一次。
      if (lastListSentAt > invalidateAt) return;
      protocol.send(protocol.INVALIDATED, { reason });
    }, INVALIDATE_DELAY_MS);
  }

  function publish(mode, page, requestId) {
    if (mode === 'replace') firstPage = page;
    protocol.send(protocol.PAGE, {
      mode,
      items: page.items,
      hasMore: !!page.nextPageToken,
      unrecognized: page.unrecognized || 0,
      requestId: requestId || null
    });
  }

  function publishError(code, requestId) {
    protocol.send(protocol.ERROR, { code, requestId: requestId || null });
  }

  // 4. 代发请求 ---------------------------------------------------------------------------------

  // 用页面的样板发一次请求：同一个服务、同一套请求头、带凭据 (线上接口同时校验 Cookie)。
  async function call(method, body) {
    const source = ensureTemplate();
    if (!source || typeof nativeFetch !== 'function') throw Object.assign(new Error('no request template'), { code: 'no-template' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await nativeFetch(source.url.replace(/([^/?#]+)([?#].*)?$/, method + '$2'), {
        method: 'POST', credentials: 'include', headers: source.headers, body: JSON.stringify(body), signal: controller.signal
      });
      if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { code: failureCode(response.status) });
      return await response.text();
    } finally { clearTimeout(timer); }
  }

  async function fetchPage(token) {
    const source = ensureTemplate();
    if (!source) throw Object.assign(new Error('no request template'), { code: 'no-template' });
    const body = source.folder ? [source.pageSize, token || null, source.folder] : (token ? [source.pageSize, token] : [source.pageSize]);
    const page = parseResponse(await call('ListPrompts', body));
    if (!page) throw Object.assign(new Error('unparseable response'), { code: 'unparseable' });
    return page;
  }

  function samePage(a, b) {
    return !!a && !!b && a.items.length === b.items.length &&
      a.items.every((item, index) => b.items[index].id === item.id && b.items[index].updatedAt === item.updatedAt);
  }

  async function requestPage(kind, requestId) {
    const token = kind === 'next' ? nextToken : null;
    try {
      const page = await fetchPage(token);
      if (token) {
        // 游标原地踏步或连续返回空页，说明服务端异常：按"到底"处理，避免无限请求。
        emptyStreak = page.items.length ? 0 : emptyStreak + 1;
        if (page.nextPageToken === token || emptyStreak >= MAX_EMPTY_PAGES) page.nextPageToken = null;
      } else {
        emptyStreak = 0;
      }
      const firstPageUnchanged = !token && samePage(firstPage, page);
      if (firstPageUnchanged && (nextToken || exhausted)) {
        // 首页没有变化：若已拿到更深的游标或已到底，保留该状态，免得重新翻一遍或误开启翻页。
        if (exhausted) page.nextPageToken = null;
      } else {
        nextToken = page.nextPageToken;
        exhausted = !nextToken;
      }
      publish(token ? 'append' : 'replace', page, requestId);
    } catch (error) {
      publishError(errorCode(error), requestId);
    }
  }

  function errorCode(error) {
    if (error && error.name === 'AbortError') return 'timeout';
    return (error && typeof error.code === 'string' && error.code) || 'network';
  }

  function takeFirstIfReady() {
    if (!firstDue || firstPage || pageInflight > 0 || !ensureTemplate()) return;   // 页面自己的列表请求在途：等它的结果
    firstDue = false;
    firstWanted = false;
    requestPage('first', null);
  }

  // 5. 改名 / 复制 / 删除：做法与官方界面一致 ------------------------------------------------------
  // 列表接口给的记录缺模型配置等字段，所以先取完整会话 (ResolveDriveResource)，改完再整体提交。

  async function runAction(payload) {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId.slice(0, 64) : '';
    const id = typeof payload.id === 'string' && ID.test(payload.id) ? payload.id : '';
    const action = ['rename', 'copy', 'delete'].includes(payload.action) ? payload.action : '';
    if (!requestId || !id || !action) return;
    const reply = (ok, extra) => protocol.send(protocol.RESULT, Object.assign({ requestId, action, ok }, extra || {}));
    try {
      const source = ensureTemplate();
      if (!source) return reply(false, { code: 'no-template' });
      const folder = source.folder || '';
      if (action === 'delete') {
        await call('DeletePrompt', folder ? [`prompts/${id}`, folder] : [`prompts/${id}`]);
        titleGuards.delete(id);
      } else {
        const record = parser.parseFullPrompt(await call('ResolveDriveResource', [id]));
        if (!record) throw Object.assign(new Error('unparseable full prompt'), { code: 'unparseable' });
        if (action === 'rename') {
          const title = protocol.collapseSpaces(payload.title);
          if (!title || title.length > 2000) throw Object.assign(new Error('invalid title'), { code: 'invalid' });
          await call('UpdatePrompt', [parser.withTitle(record, title)].concat(folder ? [null, folder] : []));
          if (titleGuards.has(id)) titleGuards.delete(id);
          if (titleGuards.size >= MAX_TITLE_GUARDS) titleGuards.delete(titleGuards.keys().next().value);
          titleGuards.set(id, { from: parser.titleOf(record), to: title });
        } else {
          await call('CreatePrompt', [parser.asCopy(record, String(payload.title || ''))].concat(folder ? [folder] : []));
        }
      }
      protocol.send(protocol.INVALIDATED, { reason: action });   // 列表变了：马上重新同步，不用等防抖
      reply(true);
    } catch (error) {
      reply(false, { code: errorCode(error) });
    }
  }

  // 页面即将提交一份 UpdatePrompt：若它带的还是在这里改名之前的旧标题，就换成新标题。
  function guardedBody(body) {
    const verdict = parser.guardTitle(body, titleGuards);
    if (!verdict) return null;
    if (verdict.drop) titleGuards.delete(verdict.id);
    return verdict.body || null;
  }

  // 6. 与扩展世界通信 ---------------------------------------------------------------------------

  function allowRequest() {
    const now = Date.now();
    while (requestTimes.length && now - requestTimes[0] > RATE_WINDOW_MS) requestTimes.shift();
    if (requestTimes.length >= RATE_LIMIT) return false;
    requestTimes.push(now);
    return true;
  }

  // 页面自己正在取下一页时等它返回，避免同一个游标请求两遍。
  function waitForPage() {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        settleWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, PAGE_SETTLE_MS);
      settleWaiters.add(done);
    });
  }

  async function onRequest(payload) {
    if (isMasterOff()) return;
    const requestId = typeof payload.requestId === 'string' ? payload.requestId.slice(0, 64) : '';
    if (!requestId) return;
    if (!allowRequest()) return publishError('rate-limited', requestId);
    if (pageInflight > 0) await waitForPage();
    await requestPage(payload.kind === 'first' ? 'first' : 'next', requestId);
  }

  // 兜底注入晚于页面启动时，页面的首页请求可能已经错过：等一会儿 (给页面自己的请求留出时间)，
  // 仍然没有首页就用自己的样板补取一次。
  function onHello() {
    if (isMasterOff()) return;
    if (gen) gen.replay();
    if (firstPage) return publish('replace', firstPage, null);
    if (firstWanted) return;
    firstWanted = true;
    setTimeout(() => { if (isMasterOff()) { firstWanted = false; return; } firstDue = true; takeFirstIfReady(); }, FIRST_PAGE_DELAY_MS);
  }

  // 7. 挂钩 -------------------------------------------------------------------------------------

  const xhrPrototype = globalThis.XMLHttpRequest && XMLHttpRequest.prototype;
  if (xhrPrototype) {
    const { open, send, setRequestHeader } = xhrPrototype;
    xhrPrototype.open = function(method, url) {
      const prev = xhrTrackers.get(this);
      const result = open.apply(this, arguments);
      if (prev && prev.sent && !prev.settled && prev.kind && prev.kind !== 'api') { prev.aborted = true; settle(prev, false, ''); }
      xhrTrackers.set(this, track(String(method || 'GET').toUpperCase(), url));
      return result;
    };
    xhrPrototype.setRequestHeader = function(name, value) {
      const tracker = xhrTrackers.get(this);
      if (tracker) {
        const key = String(name), val = String(value);
        const own = Object.keys(tracker.headers).find(k => k.toLowerCase() === key.toLowerCase());
        tracker.headers[own || key] = own ? `${tracker.headers[own]}, ${val}` : val;
      }
      return setRequestHeader.apply(this, arguments);
    };
    xhrPrototype.send = function(body) {
      const tracker = xhrTrackers.get(this);
      if (!tracker || !tracker.kind || isMasterOff()) return send.apply(this, arguments);
      tracker.sent = true;
      let outgoing = body;
      if (typeof body === 'string') tracker.body = body;
      if (tracker.kind === 'update' && typeof body === 'string') {
        const patched = guardedBody(body);
        if (patched) outgoing = tracker.body = patched;
      }
      if (tracker.kind === 'list') { pageInflight += 1; lastListSentAt = Date.now(); }
      if (tracker.kind === 'create' || tracker.kind === 'update') tracker.sentAt = Date.now();
      if (tracker.kind === 'generate' && gen) gen.onStart(tracker);
      if (tracker.kind !== 'api') {
        const finishXhr = (ok, allowBody) => {
          const needBody = allowBody && (tracker.kind === 'list' || ((tracker.kind === 'create' || tracker.kind === 'update') && gen && gen.isWatchingSave()));
          settle(tracker, ok, needBody ? responseText(this) : '');
        };
        const pairs = [
          ['abort', () => { tracker.aborted = true; }],
          ['readystatechange', () => {
            if (this.readyState >= 2 && this.status >= 200 && this.status < 300) tracker.hadOk = true;
            // Google Closure XhrIo 在流式末帧 (readyState=3) 即主动回收 XHR (3 → 0)，不会触发 loadend
            if (this.readyState === 0) finishXhr(tracker.kind === 'generate' && !!tracker.hadOk, false);
          }],
          ['loadend', () => finishXhr(this.status >= 200 && this.status < 300, true)]
        ];
        tracker.cleanup = () => pairs.forEach(([type, fn]) => this.removeEventListener(type, fn));
        pairs.forEach(([type, fn]) => this.addEventListener(type, fn));
      }
      learn(tracker);
      const args = outgoing === body ? arguments : [outgoing].concat(Array.prototype.slice.call(arguments, 1));
      try { return send.apply(this, args); } catch (err) {
        if (tracker.kind !== 'api') settle(tracker, false, '');
        throw err;
      }
    };
  }

  if (typeof nativeFetch === 'function') {
    globalThis.fetch = function(input, init) {
      if (isMasterOff()) return nativeFetch.apply(this, arguments);
      const request = input && typeof input === 'object' ? input : null;
      const method = String((init && init.method) || (request && request.method) || 'GET').toUpperCase();
      const tracker = track(method, typeof input === 'string' ? input : (request && request.url) || '');
      if (!tracker.kind) return nativeFetch.apply(this, arguments);
      try {
        new Headers((init && init.headers) || (request && request.headers) || undefined)
          .forEach((value, name) => { tracker.headers[name] = value; });
      } catch (_) {}
      if (init && typeof init.body === 'string') tracker.body = init.body;

      let callInit = init;
      const needsRequestUpdateGuard = tracker.kind === 'update' && titleGuards.size > 0 &&
        !(init && typeof init.body === 'string') && request && typeof request.clone === 'function';
      if (tracker.kind === 'update' && typeof tracker.body === 'string') {
        const patched = guardedBody(tracker.body);
        if (patched) {
          callInit = Object.assign({}, init, { body: patched });
          tracker.body = patched;
        }
      }
      let listBodyClone = null;
      if (tracker.kind === 'list' && tracker.body === null && request && typeof request.clone === 'function') {
        try { listBodyClone = request.clone(); } catch (_) {}
      }
      const pending = needsRequestUpdateGuard
        ? request.clone().text().then(raw => {
            const patched = guardedBody(raw);
            if (!patched) return nativeFetch.call(this, input, init);
            tracker.body = patched;
            if (typeof Request === 'function' && input instanceof Request) {
              return nativeFetch.call(this, new Request(input, { body: patched }), init);
            }
            return nativeFetch.call(this, input, Object.assign({}, init, { body: patched }));
          }, () => nativeFetch.call(this, input, init))
        : nativeFetch.apply(this, callInit === init ? arguments : [input, callInit]);
      if (tracker.kind === 'list') { pageInflight += 1; lastListSentAt = Date.now(); }
      if (tracker.kind === 'create' || tracker.kind === 'update') tracker.sentAt = Date.now();
      learn(tracker);
      if (tracker.kind === 'list') {
        // 克隆响应必须在返回给调用方之前排队，否则调用方读完正文后就克隆不到了。
        const cloned = pending.then(r => { try { return r.clone(); } catch (_) { return null; } }, () => null);
        const bodyReady = tracker.body !== null ? Promise.resolve(tracker.body) :
          (listBodyClone ? listBodyClone.text() : Promise.resolve(null)).then(body => {
            if (body !== null) { tracker.body = body; learn(tracker); }
            return body;
          }, () => null);
        bodyReady.then(() => cloned).then(copy => {
          if (!copy) return settle(tracker, false, '');
          copy.text().then(text => settle(tracker, copy.ok, text), () => settle(tracker, copy.ok, ''));
        }, () => settle(tracker, false, ''));
      } else if (tracker.kind === 'generate' && gen) {
        gen.onStart(tracker);
        gen.watchFetch(tracker, pending, settle);
      } else if (tracker.kind !== 'api') {
        pending.then(response => {
          if ((tracker.kind === 'create' || tracker.kind === 'update') && response.ok && gen && gen.isWatchingSave()) {
            return response.clone().text().then(text => settle(tracker, true, text), () => settle(tracker, true, ''));
          }
          settle(tracker, response.ok, '');
        }, () => settle(tracker, false, ''));
      }
      return pending;
    };
  }

  // Angular 的站内跳转只调用 history.pushState / replaceState，不触发任何事件：包一层通知扩展世界。
  lastPath = location.pathname + location.search;
  const historyApi = globalThis.history;
  for (const name of ['pushState', 'replaceState']) {
    const original = historyApi && historyApi[name];
    if (typeof original !== 'function') continue;
    historyApi[name] = function() {
      const result = original.apply(this, arguments);
      const path = location.pathname + location.search;
      if (path !== lastPath) {
        lastPath = path;
        if (gen) gen.onRoute(path);
        protocol.send(protocol.ROUTE, { path });
      }
      return result;
    };
  }
  window.addEventListener('popstate', () => {
    const path = location.pathname + location.search;
    if (path !== lastPath) {
      lastPath = path;
      if (gen) gen.onRoute(path);
    }
  });

  protocol.receive(protocol.HELLO, onHello);
  protocol.receive(protocol.REQUEST, onRequest);
  protocol.receive(protocol.ACTION, runAction);
})();
