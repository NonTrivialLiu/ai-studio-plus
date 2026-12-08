import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API, APP_HEADERS, createClock, createWorld, installFetch, installXhr, plain, setupStack } from './harness.mjs';

function makeBroadcastBus() {
  const channels = new Map();
  return class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Set();
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    addEventListener(type, fn) {
      if (type === 'message') this.listeners.add(fn);
    }
    postMessage(data) {
      const payload = structuredClone(data);
      for (const peer of channels.get(this.name) || []) {
        if (peer === this) continue;
        for (const fn of peer.listeners) fn({ data: structuredClone(payload) });
      }
    }
    close() {
      channels.get(this.name)?.delete(this);
    }
  };
}

function setupGuardWorld({ href = 'https://aistudio.google.com/prompts/pA', name = '', bus, sharedLocal, locksState, opener = null, domStop = false } = {}) {
  const clock = createClock();
  const world = createWorld({ clock, href });
  if (sharedLocal) {
    world.window.localStorage = {
      get length() { return sharedLocal.size; },
      key: i => Array.from(sharedLocal.keys())[i] ?? null,
      getItem: k => (sharedLocal.has(k) ? sharedLocal.get(k) : null),
      setItem: (k, v) => sharedLocal.set(k, String(v)),
      removeItem: k => sharedLocal.delete(k),
      clear: () => sharedLocal.clear()
    };
  }
  const intervals = new Map();
  let intervalSeq = 0;
  world.window.setInterval = (fn, ms) => {
    const id = ++intervalSeq;
    intervals.set(id, { fn, ms });
    return id;
  };
  world.window.clearInterval = id => intervals.delete(id);
  world.window.name = name;
  world.window.opener = opener;
  world.window.document.title = 'Chat A | Google AI Studio';
  world.window.document.querySelectorAll = sel => {
    if (sel === 'ms-run-button button' && domStop) {
      return [{ disabled: false, getAttribute: k => (k === 'aria-label' ? 'Stop' : null), textContent: 'Stop' }];
    }
    return [];
  };
  if (bus) world.window.BroadcastChannel = bus;
  if (locksState) {
    world.window.navigator = {
      locks: {
        request: (lockName) => {
          locksState.held.add(lockName);
          return new Promise(() => {});
        },
        query: async () => ({
          held: Array.from(locksState.held, n => ({ name: n })),
          pending: Array.from(locksState.pending || [], n => ({ name: n }))
        })
      }
    };
  }
  const openedCalls = [];
  const postedToChild = [];
  world.window.open = (url, target) => {
    openedCalls.push({ url, target });
    return {
      closed: false,
      focused: 0,
      location: { origin: 'https://aistudio.google.com', href: String(url) },
      focus() { this.focused += 1; },
      postMessage(msg, origin) { postedToChild.push({ msg, origin }); }
    };
  };
  world.load('protocol.js', 'pin-store.js', 'history-store.js', 'generation-title.js', 'generation-transport.js', 'generation-guard.js');
  const guard = world.window.AIPGenerationGuard;
  guard.init();
  return { world, guard, protocol: world.window.AIPProtocol, openedCalls, postedToChild, clock };
}

test('GenerationTracker：GenerateContent → pending-save → UpdatePrompt 200 完整状态机与 6.5s 超时兜底', async () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/p001' });
  const xhrs = installXhr(world);
  installFetch(world, async () => ({ status: 200, text: '' }));
  world.load('protocol.js', 'prompts-parser.js', 'generation-tracker.js', 'interceptor.js');
  await world.settle();

  const genEvents = () => plain(world.of('generation:state').map(m => m.payload));

  // 1. 正常流式生成 → 结束进入 pending-save → UpdatePrompt 200 确认落盘
  const genXhr = new world.window.XMLHttpRequest();
  genXhr.open('POST', `${API}/GenerateContent`);
  for (const [k, v] of Object.entries(APP_HEADERS)) genXhr.setRequestHeader(k, v);
  genXhr.send('["models/gemini"]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'streaming', promptId: 'p001', reason: 'start' });

  genXhr.reply(200, '[[["hello"]]]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'pending-save', promptId: 'p001', reason: 'stream-done' });

  const saveXhr = new world.window.XMLHttpRequest();
  saveXhr.open('POST', `${API}/UpdatePrompt`);
  saveXhr.send('[["prompts/p001"]]');
  saveXhr.reply(200, '["prompts/p001"]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'p001', saved: true, reason: 'saved' });

  // 2. 自动保存关闭时，6500ms 兜底超时安全释放 pending-save
  const gen2 = new world.window.XMLHttpRequest();
  gen2.open('POST', `${API}/GenerateContent`);
  gen2.send('["models/gemini"]');
  gen2.reply(200, '[[["ok"]]]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'pending-save');
  await world.clock.tick(6500);
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'p001', saved: false, reason: 'save-timeout' });
  assert.ok(xhrs.length >= 3);
});

test('GenerationTracker：abort / 错误立刻回 idle；new_chat 首次 CreatePrompt 绑定新 ID 且不串旧会话 ID', async () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/pOld' });
  installXhr(world);
  installFetch(world, async () => ({ status: 200, text: '' }));
  world.load('protocol.js', 'prompts-parser.js', 'generation-tracker.js', 'interceptor.js');
  await world.settle();
  const genEvents = () => plain(world.of('generation:state').map(m => m.payload));

  // 中断流：立即回 idle，不进入 pending-save
  const abortXhr = new world.window.XMLHttpRequest();
  abortXhr.open('POST', `${API}/GenerateContent`);
  abortXhr.send('[]');
  for (const fn of abortXhr.handlers.abort || []) fn.call(abortXhr);
  abortXhr.reply(0, '');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'pOld', saved: false, reason: 'aborted' });

  // pOld 进入 pending-save 后切到 new_chat，必须清空 pending-save 且新一轮不残留 pOld
  const oldGen = new world.window.XMLHttpRequest();
  oldGen.open('POST', `${API}/GenerateContent`);
  oldGen.send('[]');
  oldGen.reply(200, '[]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'pending-save');

  world.window.history.pushState({}, '', '/prompts/new_chat');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'pOld', saved: false, reason: 'route-changed' });

  const newGen = new world.window.XMLHttpRequest();
  newGen.open('POST', `${API}/GenerateContent`);
  newGen.send('[]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'streaming', promptId: null, reason: 'start' });
  newGen.reply(200, '[]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'pending-save');

  const createXhr = new world.window.XMLHttpRequest();
  createXhr.open('POST', `${API}/CreatePrompt`);
  createXhr.send('[]');
  createXhr.reply(200, '["prompts/pFresh99"]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'pFresh99', saved: true, reason: 'saved' });
});

test('GenerationGuard：忙碌分流复用 window.name、DOM 兜底绝不自我覆盖、弹窗拦截保活、Alt 强切与标题/beforeunload', async () => {
  const bus = makeBroadcastBus();
  const sharedLocal = new Map();
  const { world, guard, protocol, openedCalls } = setupGuardWorld({
    href: 'https://aistudio.google.com/prompts/pA',
    name: 'aip-workspace',
    bus,
    sharedLocal
  });

  // 空闲态放行原生 SPA 切换
  assert.deepStrictEqual(plain(guard.interceptNavigation('/prompts/pB', 'pB')), { handled: false });

  // 进入 streaming：脱离 aip-workspace、改标题前缀、beforeunload 生效
  protocol.send(protocol.GENERATION, { phase: 'streaming', promptId: 'pA' });
  await world.settle();
  assert.equal(guard.isLocalBusy(), true);
  assert.notEqual(world.window.name, 'aip-workspace', '忙碌时立即脱离工作区命名');
  assert.match(world.window.document.title, /^● /);

  let prevented = false;
  const beforeUnload = { preventDefault() { prevented = true; }, returnValue: undefined };
  world.window.dispatch('beforeunload', beforeUnload);
  assert.equal(prevented, true, '生成中启用 beforeunload 防误关');

  // 点击其他会话 → 分流到 aip-workspace
  const routed = guard.interceptNavigation('https://aistudio.google.com/prompts/pB', 'pB');
  assert.equal(routed.handled, true);
  assert.equal(openedCalls.length, 1);
  assert.equal(openedCalls[0].target, 'aip-workspace');

  // Alt+click 直接放行（逃生口）
  assert.deepStrictEqual(plain(guard.interceptNavigation('/prompts/pB', 'pB', { altKey: true })), { handled: false });

  // 弹窗被拦截时绝不原地跳转，返回 error 提示保活（先关闭既有工作区句柄，避免走热复用）
  world.window.open = () => null;
  const blockedWorld = setupGuardWorld({ href: 'https://aistudio.google.com/prompts/pBlock', bus, sharedLocal });
  blockedWorld.world.window.open = () => null;
  blockedWorld.protocol.send(blockedWorld.protocol.GENERATION, { phase: 'streaming', promptId: 'pBlock' });
  await blockedWorld.world.settle();
  const blocked = blockedWorld.guard.interceptNavigation('https://aistudio.google.com/prompts/pC', 'pC');
  assert.equal(blocked.handled, true);
  assert.equal(blocked.kind, 'error');

  // 进入 pending-save → 切 ◐ 前缀；后台完成落盘 → 切 ✓ 前缀并在可见后恢复
  world.window.document.hidden = true;
  protocol.send(protocol.GENERATION, { phase: 'pending-save', promptId: 'pA' });
  await world.settle();
  assert.match(world.window.document.title, /^◐ /);

  protocol.send(protocol.GENERATION, { phase: 'idle', promptId: 'pA', saved: true });
  await world.settle();
  assert.equal(world.window.name, 'aip-workspace', '原工作区标签回归空闲后恢复可复用命名');
  assert.match(world.window.document.title, /^✓ /);

  world.window.document.hidden = false;
  world.window.document.dispatch('visibilitychange');
  assert.equal(world.window.document.title, 'Chat A | Google AI Studio');

  // DOM Stop 兜底态下的工作区标签绝不自我导航
  const domOnly = setupGuardWorld({
    href: 'https://aistudio.google.com/prompts/pD',
    name: 'aip-workspace',
    bus,
    sharedLocal,
    domStop: true
  });
  const domRouted = domOnly.guard.interceptNavigation('https://aistudio.google.com/prompts/pE', 'pE');
  assert.equal(domRouted.handled, true);
  assert.notEqual(domOnly.world.window.name, 'aip-workspace', 'DOM 兜底生成态同样脱离 aip-workspace');
});

test('GenerationGuard：多标签 BroadcastChannel 状态同步、完成直达通知、精准 opener 回跳与 Web Locks 僵尸清理', async () => {
  const bus = makeBroadcastBus();
  const sharedLocal = new Map();
  const locksState = { held: new Set(), pending: new Set() };

  const tab1 = setupGuardWorld({ href: 'https://aistudio.google.com/prompts/pA', name: 'aip-main', bus, sharedLocal, locksState });
  tab1.protocol.send(tab1.protocol.GENERATION, { phase: 'streaming', promptId: 'pA' });
  await tab1.world.settle();

  // 独立手动打开的 tab2（无 opener）：看到 pA 正在生成，点击时拦截并发覆盖，5 秒内二次点击放行
  const tab2 = setupGuardWorld({ href: 'https://aistudio.google.com/prompts/pB', name: 'manual', bus, sharedLocal, locksState });
  const received = [];
  tab2.guard.subscribe(detail => { if (detail) received.push(detail); });
  assert.equal(tab2.guard.statusOf('pA'), 'streaming');

  const firstClick = tab2.guard.interceptNavigation('https://aistudio.google.com/prompts/pA', 'pA');
  assert.equal(firstClick.handled, true);
  assert.match(firstClick.notice, /Generating in another tab/);
  const secondClick = tab2.guard.interceptNavigation('https://aistudio.google.com/prompts/pA', 'pA');
  assert.equal(secondClick.handled, false, '5 秒内二次点击允许打开');

  // tab1 完成并落盘 → tab2 收到完成通知与 done 状态点
  tab1.protocol.send(tab1.protocol.GENERATION, { phase: 'idle', promptId: 'pA', saved: true });
  await tab1.world.settle();
  assert.equal(tab2.guard.statusOf('pA'), 'done');
  assert.equal(received.at(-1)?.completed?.promptId, 'pA');
  tab2.guard.clearDone('pA');
  assert.equal(tab2.guard.statusOf('pA'), null);

  // 模拟一个已崩溃的僵尸标签记录（无 Web Lock 且超过 5s 宽限期）在切回可见时被自动清理
  sharedLocal.set('aistudio-plus:gen-tab:tdead', JSON.stringify({
    tabId: 'tdead', phase: 'streaming', promptId: 'pZombie', title: 'Zombie', windowName: 'x', updatedAt: tab2.clock.now() - 10000
  }));
  const tab3 = setupGuardWorld({ href: 'https://aistudio.google.com/prompts/pC', bus, sharedLocal, locksState });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(tab3.guard.statusOf('pZombie'), null, '无持有锁的过期僵尸标签被自动清除');
});

test('GenerationTracker：Google Closure XhrIo 流式末帧 readyState 3 → 0 回收（无 loadend）也能正常进 pending-save 并落盘', async () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/pXhrIo' });
  installXhr(world);
  installFetch(world, async () => ({ status: 200, text: '' }));
  world.load('protocol.js', 'prompts-parser.js', 'generation-tracker.js', 'interceptor.js');
  await world.settle();
  const genEvents = () => plain(world.of('generation:state').map(m => m.payload));

  const xhr = new world.window.XMLHttpRequest();
  xhr.open('POST', `${API}/GenerateContent`);
  xhr.send('["models/gemini"]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'streaming');

  // 模拟线上实测：readyState 2(200) → 3(200) → 0(0)，不触发 loadend
  xhr.status = 200;
  xhr.readyState = 3;
  for (const fn of xhr.handlers.readystatechange || []) fn.call(xhr);
  xhr.status = 0;
  xhr.readyState = 0;
  for (const fn of xhr.handlers.readystatechange || []) fn.call(xhr);
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'pending-save', promptId: 'pXhrIo', reason: 'stream-done' });

  const save = new world.window.XMLHttpRequest();
  save.open('POST', `${API}/UpdatePrompt`);
  save.send('[["prompts/pXhrIo"]]');
  save.reply(200, '["prompts/pXhrIo"]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'pXhrIo', saved: true, reason: 'saved' });
});

test('GenerationTracker：流开始前就在途的旧 UpdatePrompt 返回不会提前解除 pending-save', async () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/pRace' });
  installXhr(world);
  installFetch(world, async () => ({ status: 200, text: '' }));
  world.load('protocol.js', 'prompts-parser.js', 'generation-tracker.js', 'interceptor.js');
  await world.settle();
  const genEvents = () => plain(world.of('generation:state').map(m => m.payload));

  // 先发一个旧 UpdatePrompt（早于本轮生成结束）
  const staleSave = new world.window.XMLHttpRequest();
  staleSave.open('POST', `${API}/UpdatePrompt`);
  staleSave.send('[["prompts/pRace"]]');
  await world.clock.tick(100);

  const gen = new world.window.XMLHttpRequest();
  gen.open('POST', `${API}/GenerateContent`);
  gen.send('[]');
  await world.clock.tick(200);
  gen.reply(200, '[]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'pending-save');

  // 旧保存 50ms 后返回：因 sentAt < streamEndedAt，绝不能提前解除守卫
  await world.clock.tick(50);
  staleSave.reply(200, '["prompts/pRace"]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'pending-save', '早先发出的保存不会提前释放 3 秒守卫');

  // 流结束后真正发出的新保存才确认落盘
  const freshSave = new world.window.XMLHttpRequest();
  freshSave.open('POST', `${API}/UpdatePrompt`);
  freshSave.send('[["prompts/pRace"]]');
  freshSave.reply(200, '["prompts/pRace"]');
  await world.settle();
  assert.deepStrictEqual(genEvents().at(-1), { phase: 'idle', promptId: 'pRace', saved: true, reason: 'saved' });
});

test('GenerationGuard：工作区 SPA 热复用省去二次 window.open，超时或忙碌回退为可点击 Open 提示', async () => {
  const bus = makeBroadcastBus();
  const sharedLocal = new Map();
  const notices = [];
  const tab1 = setupGuardWorld({ href: 'https://aistudio.google.com/prompts/pA', bus, sharedLocal });
  tab1.guard.subscribe(d => { if (d?.notice) notices.push(d.notice); });
  tab1.protocol.send(tab1.protocol.GENERATION, { phase: 'streaming', promptId: 'pA' });
  await tab1.world.settle();

  // 首次分流走 window.open 创建工作区
  tab1.guard.interceptNavigation('https://aistudio.google.com/prompts/pB', 'pB');
  assert.equal(tab1.openedCalls.length, 1);

  // 再次切到 pC：直接向工作区发 workspace:open 热切，不再调 window.open
  const hot = tab1.guard.interceptNavigation('https://aistudio.google.com/prompts/pC', 'pC');
  assert.equal(hot.handled, true);
  assert.equal(tab1.openedCalls.length, 1, '复用已有工作区，未二次调用 window.open');
  assert.equal(tab1.postedToChild.length, 1);
  assert.equal(tab1.postedToChild[0].msg.type, 'workspace:open');
  assert.equal(tab1.postedToChild[0].origin, 'https://aistudio.google.com');

  // 若工作区忙碌拒绝 (workspace:ack ok=false)，立即弹出带 Open 动作的回退提示
  tab1.world.window.dispatch('message', {
    origin: 'https://aistudio.google.com',
    data: { channel: 'aistudio-plus:gen:v1', type: 'workspace:ack', reqId: tab1.postedToChild[0].msg.reqId, ok: false }
  });
  assert.equal(notices.at(-1)?.action?.label, 'Open');
  notices.at(-1).action.onClick();
  assert.equal(tab1.openedCalls.length, 2, '用户点击 Open 后以唯一名另开新标签');
  assert.notEqual(tab1.openedCalls[1].target, 'aip-workspace');
});

test('GenerationTracker：XHR 复用/重 open 清理旧监听器不串请求，且 new_chat 拒收旧保存与未知归属', async () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/new_chat?model=gemini-4-neon' });
  installXhr(world);
  installFetch(world, async () => ({ status: 200, text: '' }));
  world.load('protocol.js', 'prompts-parser.js', 'generation-tracker.js', 'interceptor.js');
  await world.settle();
  const genEvents = () => plain(world.of('generation:state').map(m => m.payload));

  // 1. 生成前已在途的旧 UpdatePrompt 不得在 streaming 期抢占 new_chat ID
  const earlySave = new world.window.XMLHttpRequest();
  earlySave.open('POST', `${API}/UpdatePrompt`);
  earlySave.send('[["prompts/oldId"]]');
  await world.clock.tick(100);

  const xhr = new world.window.XMLHttpRequest();
  xhr.open('POST', `${API}/GenerateContent`);
  xhr.send('[]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'streaming');

  earlySave.reply(200, '["prompts/oldId"]');
  await world.settle();
  assert.equal(genEvents().at(-1).promptId, null, '早于本轮流发出的旧保存不绑定 new_chat');

  // 2. 在途 XHR 被重新 open() 复用为 CountTokens：旧生成被中止结算且旧监听器被摘除
  xhr.open('POST', `${API}/CountTokens`);
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'idle');
  assert.equal(genEvents().at(-1).reason, 'aborted');
  assert.equal(xhr.handlers.loadend?.size || 0, 0, '旧监听器在结算时已摘除');
  xhr.send('[]');
  xhr.reply(200, '[241]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'idle', '同实例后续 200 不会误触发 pending-save');

  // 3. 流期间已离开到 /library 时，流结束不得误入 pending-save
  const gen2 = new world.window.XMLHttpRequest();
  gen2.open('POST', `${API}/GenerateContent`);
  gen2.send('[]');
  await world.settle();
  world.window.history.pushState({}, '', '/library');
  gen2.reply(200, '[]');
  await world.settle();
  assert.equal(genEvents().at(-1).phase, 'idle');
  assert.equal(genEvents().at(-1).reason, 'route-changed');
});

test('setupStack 端到端链路包含 GenerationTracker 且不干扰原有 ListPrompts 契约', async () => {
  const stack = await setupStack();
  assert.equal(typeof stack.world.window.AIPGenerationTracker.onStart, 'function');
});
