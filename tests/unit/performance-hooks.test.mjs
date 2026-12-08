import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { ROOT, createClock } from './harness.mjs';

test('performance.css、sidebar.css 与 nav-collapse.css 遵循低开销选择器与零残留坍缩规则', () => {
  const perfCss = readFileSync(join(ROOT, 'extension', 'styles', 'performance.css'), 'utf8');
  const sidebarCss = readFileSync(join(ROOT, 'extension', 'styles', 'sidebar.css'), 'utf8');
  const navCss = readFileSync(join(ROOT, 'extension', 'styles', 'nav-collapse.css'), 'utf8');

  assert.equal(/^\s*\*:/m.test(perfCss), false, '不得对全节点使用 *:not(...) 全局选择器');
  assert.equal(/\*\s*,\s*\*::before/m.test(perfCss), false, '不得对 * 与伪元素全局遍历 backdrop-filter');
  assert.equal(/ms-chat-turn[\s\S]*content-visibility/m.test(perfCss), false, '不在 ms-chat-turn 叠加 content-visibility 以免与站点虚拟滚动冲突');
  const strippedPerfCss = perfCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/\.mat-expansion-panel[^{]*\{[^}]*background-color/m.test(strippedPerfCss), false, '不强覆 .mat-expansion-panel 背景以免割裂新版代码块底色');
  assert.match(sidebarCss, /\.aip-row\s*\{[^}]*content-visibility:\s*auto;\s*contain-intrinsic-block-size:\s*28px;/s);
  assert.match(navCss, /ms-navbar-v2:has\(>\s*\.nav-content\.collapsed:not\(\.aip-peek\)\)\s*\{[^}]*width:\s*0\s*!important;/s);
});

test('main.js 在 document_start 为缺失端点注入去重后的 preconnect 标签', () => {
  const src = readFileSync(join(ROOT, 'extension', 'src', 'main.js'), 'utf8');
  const existingPreconnect = {
    rel: 'preconnect',
    href: 'https://apis.google.com/',
    crossOrigin: 'anonymous',
    attributes: { crossorigin: 'anonymous' },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    setAttribute(k, v) { this.attributes[k] = v; }
  };
  const existingAnonApi = {
    rel: 'preconnect',
    href: 'https://alkalimakersuite-pa.clients6.google.com/',
    crossOrigin: 'anonymous',
    attributes: { crossorigin: 'anonymous' },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    setAttribute(k, v) { this.attributes[k] = v; }
  };
  const appended = [];
  const head = {
    appendChild(node) {
      appended.push(node);
      return node;
    }
  };
  const doc = {
    readyState: 'loading',
    head,
    body: null,
    documentElement: {
      hasAttribute: () => true,
      appendChild(node) { appended.push(node); return node; }
    },
    querySelectorAll(sel) {
      return sel.includes('preconnect') ? [existingPreconnect, existingAnonApi] : [];
    },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), dataset: {}, rel: '', href: '', crossOrigin: '' };
    },
    addEventListener() {}
  };

  vm.runInNewContext(src, {
    URL,
    Set,
    location: { href: 'https://aistudio.google.com/prompts/new_chat' },
    document: doc,
    globalThis: {}
  });

  const hrefs = appended.map(el => el.href).sort();
  assert.deepStrictEqual(hrefs, [
    'https://alkalimakersuite-pa.clients6.google.com',
    'https://people-pa.clients6.google.com',
    'https://waa-pa.clients6.google.com'
  ]);
  for (const el of appended) {
    assert.equal(el.rel, 'preconnect');
    assert.equal(el.crossOrigin, el.href.includes('alkalimakersuite') ? '' : 'anonymous');
    assert.equal(el.dataset.aipPreconnect, '1');
  }
});

test('bubbles.js 屏蔽 model 流式容器、增量处理脏气泡并在正文滚动期间让路', async () => {
  const src = readFileSync(join(ROOT, 'extension', 'src', 'bubbles.js'), 'utf8');
  const clock = createClock();
  const observations = [];
  const docListeners = new Map();
  let rafQueue = [];

  class MockMutationObserver {
    constructor(cb) { this.cb = cb; }
    observe(target, opts) { observations.push({ observer: this, target, opts }); }
  }

  let scrollReads = 0;
  function makeTurn() {
    let turn = null;
    const content = {
      nodeType: 1,
      textContent: 'long user prompt',
      querySelector: () => null,
      closest: sel => {
        if (sel.includes('.aib-toggle')) return null;
        if (sel.includes('.user')) return turn;
        return null;
      },
      get scrollHeight() { scrollReads += 1; return 420; }
    };
    const prompt = {
      firstElementChild: null,
      querySelector: sel => sel === '.turn-content' ? content : null
    };
    const btn = {
      type: '', className: '', hidden: false, parentElement: null, textContent: '',
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener() {}
    };
    turn = {
      isConnected: true,
      attrs: new Set(),
      querySelector: sel => sel === '.user-prompt-container' ? prompt : null,
      querySelectorAll: () => [],
      toggleAttribute(k, v) { v ? this.attrs.add(k) : this.attrs.delete(k); },
      hasAttribute: k => turn.attrs.has(k),
      classList: { contains: cls => cls === 'render' },
      append(node) { node.parentElement = turn; btn.parentElement = turn; },
      closest: sel => sel.includes('.user') ? turn : null
    };
    return { turn, content };
  }

  const { turn: turn1, content: turn1Content } = makeTurn();
  const modelNode = { nodeType: 1, closest: sel => sel.includes('.model') ? modelNode : null, matches: () => false, querySelectorAll: () => [] };
  const addedModelText = { nodeType: 1, matches: () => false, querySelectorAll: () => [] };

  const ctx = {
    WeakMap, WeakSet, Set,
    MutationObserver: MockMutationObserver,
    ResizeObserver: class { observe() {} unobserve() {} },
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: id => clock.clearTimeout(id),
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    document: {
      body: { nodeName: 'BODY' },
      createElement: () => ({ type: '', className: '', hidden: false, style: {}, addEventListener() {}, setAttribute() {} }),
      querySelectorAll: sel => sel.includes('.user') ? [turn1] : [],
      addEventListener(type, fn, opts) { docListeners.set(type, { fn, opts }); }
    },
    globalThis: {}
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);

  ctx.AIPBubbles.init();
  assert.equal(scrollReads, 1);
  assert.equal(docListeners.get('scroll')?.opts?.passive, true);

  const turnObs = observations.find(o => o.target === turn1);
  const rootObs = observations.find(o => o.target === ctx.document.body);
  assert.ok(turnObs && turnObs.opts.characterData === true);
  assert.ok(rootObs && rootObs.opts.characterData !== true);

  // model 容器变动不调度刷新
  rootObs.observer.cb([{ target: modelNode, addedNodes: [addedModelText], removedNodes: [] }]);
  assert.equal(rafQueue.length, 0);

  // 主区域滚动中，用户气泡内容变更先记为脏并让路；滚动停顿 120ms 后才增量重测
  const scrollFn = docListeners.get('scroll').fn;
  scrollFn({ target: { closest: () => null } });
  turnObs.observer.cb([{ type: 'characterData', target: turn1Content, addedNodes: [], removedNodes: [] }]);
  assert.equal(rafQueue.length, 0, '主对话连续滚动期间延后调度 rAF');

  await clock.tick(120);
  assert.equal(rafQueue.length, 1, '滚动停顿 120ms 后触发一次增量冲洗');
  const pending = rafQueue.splice(0);
  for (const fn of pending) fn();
  assert.equal(scrollReads, 2, '仅在滚动停顿后重新测量脏 user 容器高度');

  // 侧栏自身滚动不得阻塞气泡更新
  scrollFn({ target: { closest: sel => sel === '#aip-history' ? {} : null } });
  ctx.AIPBubbles.schedule(turn1);
  assert.equal(rafQueue.length, 1, '侧栏 #aip-history 滚动不推迟气泡刷新');

  // 进入编辑态 (.edit / 移除 .render) 时释放 data-aib-ready 与折叠态
  turn1.classList = { contains: cls => cls === 'edit' };
  ctx.AIPBubbles.refresh();
  assert.equal(turn1.hasAttribute('data-aib-ready'), false, '编辑态释放 data-aib-ready');
  assert.equal(turn1.hasAttribute('data-aib-collapsed'), false, '编辑态退出折叠');
});

test('bubbles.js 忽略首帧 ResizeObserver 与扩展工具条注入，且折叠态重测临时解除裁剪避免闪烁', () => {
  const src = readFileSync(join(ROOT, 'extension', 'src', 'bubbles.js'), 'utf8');
  const observations = [];
  let resizeCb = null;
  let rafQueue = [];

  class MockMutationObserver {
    constructor(cb) { this.cb = cb; }
    observe(target, opts) { observations.push({ observer: this, target, opts }); }
    disconnect() {}
  }
  class MockResizeObserver {
    constructor(cb) { resizeCb = cb; }
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  let turn = null;
  const chunkAttrs = new Set();
  const chunk = {
    toggleAttribute(k, v) { v ? chunkAttrs.add(k) : chunkAttrs.delete(k); },
    hasAttribute: k => chunkAttrs.has(k),
    // 复刻显式 height: 520px 在 data-aib-collapsed + data-aib-clip 下被 max-height: 240px 压扁的场景
    get scrollHeight() {
      return (turn.hasAttribute('data-aib-collapsed') && chunkAttrs.has('data-aib-clip')) ? 240 : 520;
    }
  };
  const content = {
    nodeType: 1,
    style: {},
    textContent: 'long user message',
    querySelector: () => null,
    querySelectorAll: sel => sel.includes('ms-prompt-chunk.text-chunk') ? [chunk] : [],
    closest: sel => sel.includes('.user') ? turn : null
  };
  const prompt = {
    firstElementChild: content,
    querySelector: sel => sel === '.turn-content' ? content : null,
    closest: sel => sel.includes('.user') ? turn : null
  };
  turn = {
    nodeType: 1,
    isConnected: true,
    attrs: new Set(),
    querySelector: sel => sel === '.user-prompt-container' ? prompt : null,
    querySelectorAll: () => [],
    toggleAttribute(k, v) { v ? this.attrs.add(k) : this.attrs.delete(k); },
    hasAttribute: k => turn.attrs.has(k),
    classList: { contains: cls => cls === 'render' },
    append() {},
    closest: sel => sel.includes('.user') ? turn : null
  };

  const ctx = {
    WeakMap, WeakSet, Set,
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    setTimeout, clearTimeout,
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    document: {
      body: { nodeName: 'BODY' },
      createElement: () => ({ type: '', className: '', hidden: false, style: {}, addEventListener() {}, setAttribute() {} }),
      querySelectorAll: sel => sel.includes('.user') ? [turn] : [],
      addEventListener() {}
    },
    globalThis: {}
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);

  ctx.AIPBubbles.init();
  assert.equal(turn.hasAttribute('data-aib-collapsed'), true, '首次处理即完成折叠');
  assert.equal(chunk.hasAttribute('data-aib-clip'), true, '首次处理为内层 text-chunk 标记 data-aib-clip');

  // 1. 首次 ResizeObserver 回调同宽送达时不得触发多余重测
  resizeCb([{ target: prompt, contentRect: { width: 640, height: 240 } }]);
  assert.equal(rafQueue.length, 0, '首帧 ResizeObserver 记录初始宽度并跳过折叠气泡重测');

  // 2. turn-actions 挂载/移除 .aip-turn-bar 不得触发气泡标脏与重测
  const turnObs = observations.find(o => o.target === turn);
  const actionBar = { classList: { contains: cls => cls === 'aip-turn-bar' } };
  turnObs.observer.cb([{ type: 'childList', target: turn, addedNodes: [actionBar], removedNodes: [] }]);
  assert.equal(rafQueue.length, 0, '扩展自身注入 .aip-turn-bar 不触发气泡重测');

  // 3. 视口宽度变化触发真实重测时，必须临时解除裁剪读取真实 520px 高度，稳定保留折叠与 data-aib-clip
  resizeCb([{ target: prompt, contentRect: { width: 480, height: 240 } }]);
  assert.equal(rafQueue.length, 1, '宽度变化时调度一次重测');
  rafQueue.splice(0).forEach(fn => fn());
  assert.equal(turn.hasAttribute('data-aib-collapsed'), true, '宽度变化重测后保持折叠');
  assert.equal(chunk.hasAttribute('data-aib-clip'), true, '宽度变化重测后保持 data-aib-clip，不退回 240px 误判');
});
