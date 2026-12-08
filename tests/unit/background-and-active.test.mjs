import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { ROOT, createClock, createWorld, plain } from './harness.mjs';

const BG_SRC = readFileSync(join(ROOT, 'extension', 'src', 'background.js'), 'utf8');

function createSwHarness({ tabs = new Map(), selfId = 'ext-self' } = {}) {
  const calls = { get: [], sendMessage: [], tabsUpdate: [], windowsUpdate: [] };
  let listener = null;
  const chrome = {
    runtime: {
      id: selfId,
      onMessage: { addListener(fn) { listener = fn; } }
    },
    tabs: {
      async get(id) {
        calls.get.push(id);
        if (!tabs.has(id)) throw new Error('No tab with id');
        return tabs.get(id);
      },
      async sendMessage(id, msg, opts) {
        calls.sendMessage.push({ id, msg, opts });
        const t = tabs.get(id);
        if (!t || !t.onMessage) throw new Error('Could not establish connection. Receiving end does not exist.');
        return t.onMessage(msg, opts);
      },
      async update(id, props) {
        calls.tabsUpdate.push({ id, props });
        const t = tabs.get(id);
        if (!t) throw new Error('No tab');
        Object.assign(t, props);
        return t;
      }
    },
    windows: {
      async update(windowId, props) {
        calls.windowsUpdate.push({ windowId, props });
        return { id: windowId, ...props };
      }
    }
  };
  const ctx = { chrome, Number, Promise, Object, RegExp, globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(BG_SRC, ctx);

  function dispatch(msg, sender) {
    return new Promise(resolve => {
      let responded = false;
      const done = res => { responded = true; resolve(res === undefined ? undefined : plain(res)); };
      const isAsync = listener(msg, sender, done);
      if (!isAsync && !responded) resolve(undefined);
    });
  }
  return { dispatch, calls, tabs, channel: ctx.AIPBackground.CHANNEL };
}

test('Background SW 安全校验：拒收跨扩展、iframe、非法参数、伪造非 AI Studio 标签与休眠标签', async () => {
  const tabs = new Map([
    [10, { id: 10, windowId: 1, discarded: false, onMessage: msg => ({ ok: msg.tabId === 'tvalid10' }) }],
    [20, { id: 20, windowId: 2, discarded: false, onMessage: msg => ({ ok: msg.tabId === 'tvalid20' }) }],
    [30, { id: 30, windowId: 1, discarded: false, onMessage: null }], // 非 AI Studio 标签（无 content script）
    [40, { id: 40, windowId: 1, discarded: true, onMessage: () => ({ ok: true }) }] // 已休眠标签
  ]);
  const sw = createSwHarness({ tabs });
  const sender10 = { id: 'ext-self', frameId: 0, tab: { id: 10, windowId: 1 } };

  // 1. 错频道 / 跨扩展 / iframe 均被拒
  assert.equal(await sw.dispatch({ channel: 'wrong', type: 'who-am-i' }, sender10), undefined);
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'who-am-i' }, { ...sender10, id: 'evil-ext' }), { ok: false, reason: 'unauthorized' });
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'who-am-i' }, { ...sender10, frameId: 2 }), { ok: false, reason: 'unauthorized' });

  // 2. who-am-i 返回真实 sender.tab
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'who-am-i' }, sender10), { ok: true, chromeTabId: 10, windowId: 1 });

  // 3. 非法 chromeTabId / tabId 被拦截且不调用 tabs API
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: -1, tabId: 'tvalid20' }, sender10), { ok: false, reason: 'invalid' });
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: 20, tabId: '../evil' }, sender10), { ok: false, reason: 'invalid' });
  assert.equal(sw.calls.tabsUpdate.length, 0);

  // 4. 伪造指向非 AI Studio 标签 (tab 30)：verify-tab 失败，绝不激活
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: 30, tabId: 'tvalid30' }, sender10), { ok: false, reason: 'not-found' });
  assert.equal(sw.calls.tabsUpdate.length, 0);

  // 5. tabId 不匹配（目标已导航/换文档）：绝不激活
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: 20, tabId: 'twrongid' }, sender10), { ok: false, reason: 'mismatch' });
  assert.equal(sw.calls.tabsUpdate.length, 0);

  // 6. 已休眠 (discarded) 标签：统一返回 not-found（避免泄漏标签态侧信道），且绝不发 sendMessage 或 tabs.update
  const sendCountBeforeDiscarded = sw.calls.sendMessage.length;
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: 40, tabId: 'tvalid40' }, sender10), { ok: false, reason: 'not-found' });
  assert.equal(sw.calls.sendMessage.length, sendCountBeforeDiscarded, '休眠标签不发 verify-tab');
  assert.equal(sw.calls.tabsUpdate.length, 0);

  // 7. 合法跨窗口切到 tab 20：verify-tab 校验 frameId=0，随后同时激活 tab 与聚焦窗口
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: 20, tabId: 'tvalid20' }, sender10), { ok: true });
  assert.deepStrictEqual(plain(sw.calls.sendMessage.at(-1)), { id: 20, msg: { channel: sw.channel, type: 'verify-tab', tabId: 'tvalid20' }, opts: { frameId: 0 } });
  assert.deepStrictEqual(plain(sw.calls.tabsUpdate), [{ id: 20, props: { active: true } }]);
  assert.deepStrictEqual(plain(sw.calls.windowsUpdate), [{ windowId: 2, props: { focused: true } }]);

  // 8. 同窗口切到自身：直接返回 self，不调 tabs.update
  assert.deepStrictEqual(await sw.dispatch({ channel: sw.channel, type: 'focus-tab', chromeTabId: 10, tabId: 'tvalid10' }, sender10), { ok: true, self: true });
  assert.equal(sw.calls.tabsUpdate.length, 1);
});

test('GenerationTitle：提取 new_chat 首条提示词首行、附件兜底、延迟观测与 Angular 标题退让', () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/new_chat?model=gemini-4-neon' });
  let turnNode = null;
  let observerDisconnects = 0;
  let observerCb = null;
  world.window.MutationObserver = class {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { observerDisconnects += 1; }
  };
  world.window.document.title = 'Google AI Studio';
  world.window.document.body = {};
  world.window.document.head = null;
  world.window.document.querySelector = sel => {
    if (sel.includes('ms-chat-turn')) return turnNode;
    return null;
  };
  world.load('generation-title.js');
  const titleApi = world.window.AIPGenerationTitle;

  // 1. DOM 尚未渲染时先挂 observer；纯附件出现上报 Attachment chat 但继续等待正文；正文出现后立即停用 observer
  const seen = [];
  titleApi.watchDraftTitle(t => seen.push(t));
  assert.deepStrictEqual(seen, []);

  turnNode = {
    classList: { contains: () => false },
    querySelector: sel => (sel.includes('img') ? { tagName: 'IMG' } : null)
  };
  observerCb();
  assert.deepStrictEqual(seen, ['Attachment chat']);

  const longFirstLine = '提示词 1｜有状态执行回滚与反例引导修复超长测试文本用于验证超过四十四字符时的安全截断逻辑';
  turnNode = {
    classList: { contains: () => false },
    querySelector: sel => (sel.includes('ms-prompt-chunk') ? { innerText: `\n  ${longFirstLine}\n第二行不该拼进来` } : null)
  };
  observerCb();
  assert.equal(seen.length, 2);
  assert.equal(Array.from(seen[1]).length, 45, '44 字符 + 省略号');
  assert.ok(seen[1].startsWith('提示词 1｜有状态执行回滚'));
  assert.ok(seen[1].endsWith('…'));
  assert.ok(observerDisconnects >= 1, '取到文本预览后立即停止观察 DOM');

  // 2. document.title 同步：new_chat 通用标题下显示短预览；Angular 写入真实标题后自动退让，idle 恢复原值
  titleApi.syncDocumentTitle({ phase: 'streaming', unreadDone: false, customTitle: '提示词 1｜回滚' });
  assert.equal(world.window.document.title, '● 提示词 1｜回滚');

  // Angular 把标题改成正式保存标题
  world.window.document.title = '正式会话名 | Google AI Studio';
  titleApi.syncDocumentTitle({ phase: 'pending-save', unreadDone: false, customTitle: '提示词 1｜回滚' });
  assert.equal(world.window.document.title, '◐ 正式会话名 | Google AI Studio', '非通用宿主标题时绝不覆盖');

  titleApi.syncDocumentTitle({ phase: 'idle', unreadDone: false, customTitle: null });
  assert.equal(world.window.document.title, '正式会话名 | Google AI Studio', '回到 idle 还原宿主正式标题');
});

test('多标签集成：3 路 new_chat 并发状态同步、隐私隔离、SW 双向一键切标签与后台锁保活', async () => {
  const sharedLocal = new Map();
  const locksState = { held: new Set() };
  const channels = new Map();
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Set();
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    addEventListener(type, fn) { if (type === 'message') this.listeners.add(fn); }
    postMessage(data) {
      const payload = structuredClone(data);
      for (const peer of channels.get(this.name) || []) {
        if (peer === this) continue;
        for (const fn of peer.listeners) fn({ data: structuredClone(payload) });
      }
    }
  }

  const swTabs = new Map();
  const sw = createSwHarness({ tabs: swTabs });

  function makeTab({ chromeTabId, windowId = 1, promptLine, clock }) {
    const world = createWorld({ clock, href: 'https://aistudio.google.com/prompts/new_chat' });
    let runtimeMsgHandler = null;
    swTabs.set(chromeTabId, {
      id: chromeTabId,
      windowId,
      discarded: false,
      onMessage: msg => {
        let out = null;
        if (runtimeMsgHandler) runtimeMsgHandler(msg, {}, res => { out = res; });
        return out;
      }
    });
    world.window.chrome = {
      runtime: {
        id: 'ext-self',
        sendMessage: (msg, cb) => {
          sw.dispatch(msg, { id: 'ext-self', frameId: 0, tab: { id: chromeTabId, windowId } }).then(res => cb && cb(res));
        },
        onMessage: { addListener(fn) { runtimeMsgHandler = fn; } }
      }
    };
    world.window.localStorage = {
      get length() { return sharedLocal.size; },
      key: i => Array.from(sharedLocal.keys())[i] ?? null,
      getItem: k => (sharedLocal.has(k) ? sharedLocal.get(k) : null),
      setItem: (k, v) => sharedLocal.set(k, String(v)),
      removeItem: k => sharedLocal.delete(k)
    };
    world.window.BroadcastChannel = FakeBroadcastChannel;
    world.window.navigator = {
      locks: {
        request: name => { locksState.held.add(name); return new Promise(() => {}); },
        query: async () => ({ held: Array.from(locksState.held, n => ({ name: n })), pending: [] })
      }
    };
    world.window.setInterval = () => 1;
    world.window.clearInterval = () => {};
    world.window.document.title = 'Google AI Studio';
    world.window.document.querySelector = sel => {
      if (sel.includes('ms-chat-turn')) {
        return {
          classList: { contains: () => false },
          querySelector: s => (s.includes('ms-prompt-chunk') ? { innerText: promptLine } : null)
        };
      }
      return null;
    };
    world.window.document.querySelectorAll = () => [];
    world.load('protocol.js', 'pin-store.js', 'history-store.js', 'generation-title.js', 'generation-transport.js', 'generation-guard.js');
    world.window.AIPGenerationGuard.init();
    return { world, guard: world.window.AIPGenerationGuard, protocol: world.window.AIPProtocol };
  }

  const clock = createClock(1_700_000_000_000);
  const t1 = makeTab({ chromeTabId: 101, windowId: 1, promptLine: '提示词 1｜回滚机制', clock });
  const t2 = makeTab({ chromeTabId: 102, windowId: 1, promptLine: '提示词 2｜商空间不变性', clock });
  const t3 = makeTab({ chromeTabId: 103, windowId: 2, promptLine: '提示词 3｜反饱和基准', clock });
  await Promise.resolve();
  await Promise.resolve();

  // 依次启动 3 个 new_chat 生成
  t1.protocol.send(t1.protocol.GENERATION, { phase: 'streaming', promptId: null });
  await clock.tick(100);
  t2.protocol.send(t2.protocol.GENERATION, { phase: 'streaming', promptId: null });
  await clock.tick(100);
  t3.protocol.send(t3.protocol.GENERATION, { phase: 'streaming', promptId: null });
  await clock.tick(100);
  await Promise.resolve();

  // 1. 三端 listActiveTabs 均按开始时间稳定列出全部 3 条真实预览标题
  const listOnT3 = plain(t3.guard.listActiveTabs());
  assert.deepStrictEqual(listOnT3.map(e => ({ title: e.title, isSelf: e.isSelf, chromeTabId: e.chromeTabId })), [
    { title: '提示词 1｜回滚机制', isSelf: false, chromeTabId: 101 },
    { title: '提示词 2｜商空间不变性', isSelf: false, chromeTabId: 102 },
    { title: '提示词 3｜反饱和基准', isSelf: true, chromeTabId: 103 }
  ]);
  assert.equal(t1.world.window.document.title, '● 提示词 1｜回滚机制');
  assert.equal(t3.world.window.document.title, '● 提示词 3｜反饱和基准');

  // 2. 隐私隔离：localStorage 绝不持久化未保存草稿提示词原文
  for (const raw of sharedLocal.values()) {
    assert.equal(raw.includes('回滚机制'), false, '未保存草稿原文不得写入 localStorage');
    assert.equal(raw.includes('反饱和基准'), false);
  }

  // 3. 反向跨窗口一键切：从 Tab 3 切回 Tab 1（不同窗口 2 → 1）
  const focusRes = plain(await t3.guard.focusTab(listOnT3[0].tabId));
  assert.deepStrictEqual(focusRes, { ok: true });
  assert.deepStrictEqual(plain(sw.calls.tabsUpdate.at(-1)), { id: 101, props: { active: true } });
  assert.deepStrictEqual(plain(sw.calls.windowsUpdate.at(-1)), { windowId: 1, props: { focused: true } });

  // 4. 后台心跳被 Chrome 节流超过 90s，但 Web Lock 仍持有：切回可见时锁保活，不得误踢活跃标签
  await clock.tick(120000);
  t3.world.window.document.hidden = false;
  t3.world.window.document.dispatch('visibilitychange');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(t3.guard.listActiveTabs().length, 3, '持有 Web Lock 的后台长思考标签不会被误踢');

  // 5. 若 Tab 2 已崩溃/关闭，点击切换立即返回 ended 并从列表清除
  swTabs.delete(102);
  const deadRes = await t3.guard.focusTab(listOnT3[1].tabId);
  assert.equal(deadRes.ok, false);
  assert.equal(deadRes.reason, 'ended');
  assert.equal(t3.guard.listActiveTabs().length, 2, '失联标签点击后即时清理');

  // 6. 同源页面伪造异常字段（非字符串 title / 非法 tabId）被清洗或拦截，不抛错
  const rogue = new FakeBroadcastChannel('aistudio-plus:gen:v1');
  rogue.postMessage({ type: 'state', tabId: '../bad', phase: 'streaming', title: 12345 });
  rogue.postMessage({ type: 'state', tabId: 'trogue99', phase: 'streaming', title: 12345, promptId: 'pSpoof' });
  const afterRogue = plain(t3.guard.listActiveTabs());
  assert.equal(afterRogue.some(e => e.tabId === '../bad'), false);
  const sanitized = afterRogue.find(e => e.tabId === 'trogue99');
  assert.equal(typeof sanitized.title, 'string', '非字符串标题被清洗为安全文本');

  // 7. SW 失败后的历史行二次点击确认绕行生效
  const r1 = t3.guard.interceptNavigation('https://aistudio.google.com/prompts/pSpoof', 'pSpoof');
  assert.equal(r1.handled, true);
  await Promise.resolve();
  const r2 = t3.guard.interceptNavigation('https://aistudio.google.com/prompts/pSpoof', 'pSpoof');
  assert.equal(r2.handled, true, '本页仍在生成，第二次点击通过绕行进入分流而非被永久锁死');
});
