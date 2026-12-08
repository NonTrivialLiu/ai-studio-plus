import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, createWorld, plain } from './harness.mjs';

function makeChromeStorage() {
  const data = new Map();
  const listeners = new Set();
  const local = {
    get(key, cb) {
      const out = {};
      if (typeof key === 'string' && data.has(key)) out[key] = structuredClone(data.get(key));
      cb && cb(out);
    },
    set(obj, cb) {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        const oldValue = data.has(k) ? structuredClone(data.get(k)) : undefined;
        data.set(k, structuredClone(v));
        changes[k] = { oldValue, newValue: structuredClone(v) };
      }
      cb && cb();
      for (const fn of listeners) fn(structuredClone(changes), 'local');
    }
  };
  return {
    data,
    chrome: {
      runtime: { id: 'ext-test', lastError: null },
      storage: { local, onChanged: { addListener: fn => listeners.add(fn) } }
    }
  };
}

test('AIPSettings：默认值、畸形数据归一化、总开关记忆保留、DOM 门控与跨上下文实时同步', async () => {
  const bus = makeChromeStorage();
  // 预置畸形存储数据：非布尔值与未知键必须被安全忽略
  bus.data.set('aip_settings_v1', { bubbles: false, sidebar: 'yes', rogueKey: true });

  const content = createWorld({ href: 'https://aistudio.google.com/prompts/p1' });
  content.window.chrome = bus.chrome;
  const attrs = new Map();
  content.window.document.documentElement = {
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    getAttribute: k => attrs.get(k) ?? null
  };
  content.load('settings-store.js');
  const contentSettings = content.window.AIPSettings;

  const popup = createWorld({ href: 'chrome-extension://ext-test/popup.html' });
  popup.window.chrome = bus.chrome;
  popup.load('settings-store.js');
  const popupSettings = popup.window.AIPSettings;

  const initState = plain(await contentSettings.init());
  await popupSettings.init();
  assert.equal(initState.bubbles, false, '合法布尔配置生效');
  assert.equal(initState.sidebar, true, '非布尔值回退默认 true');
  assert.equal('rogueKey' in initState, false, '未知键不污染配置');
  assert.equal(attrs.get('data-aip-feat-bubbles'), '0');
  assert.equal(attrs.get('data-aip-feat-sidebar'), '1');

  // 弹窗关闭总开关 → 内容页实时收到 onChanged，所有 DOM 门控瞬间切为 0，且保留子项原设定
  const seen = [];
  contentSettings.subscribe(s => seen.push(plain(s)));
  await popupSettings.update({ enabled: false });
  assert.equal(seen.length, 1);
  assert.equal(contentSettings.isEnabled('sidebar'), false);
  assert.equal(contentSettings.isEnabled('turnActions'), false);
  for (const attr of Object.values(contentSettings.DOM_FLAGS)) {
    assert.equal(attrs.get(attr), '0', `总开关关闭后 ${attr} 必为 0`);
  }

  // 重新打开总开关 → 原先单独关掉的 bubbles 保持关闭，其余恢复开启
  await popupSettings.update({ enabled: true });
  assert.equal(contentSettings.isEnabled('bubbles'), false);
  assert.equal(contentSettings.isEnabled('sidebar'), true);
  assert.equal(attrs.get('data-aip-feat-bubbles'), '0');
  assert.equal(attrs.get('data-aip-feat-sidebar'), '1');

  // reset 恢复全部默认开启
  await popupSettings.update({ locale: 'zh' });
  assert.equal(contentSettings.resolveLocale(), 'zh', '中英双语切换实时同步至内容页');
  await popupSettings.update({ locale: 'invalid-lang' });
  assert.equal(contentSettings.get().locale, 'auto', '非法 locale 值安全回退 auto');
  await popupSettings.reset();
  assert.equal(contentSettings.isEnabled('bubbles'), true);
  assert.equal(attrs.get('data-aip-feat-bubbles'), '1');
});

test('AIPTurnActions：纯文本提取过滤思考块与插件节点，准确识别用户附件', () => {
  const world = createWorld({ href: 'https://aistudio.google.com/prompts/p1' });
  world.load('turn-dom.js');
  world.load('turn-actions.js');
  const api = world.window.AIPTurnActions;
  const dom = world.window.AIPTurnDom;

  const textNode = v => ({ nodeType: 3, nodeValue: v });
  const elNode = (tag, { matchSel = [], kids = [] } = {}) => ({
    nodeType: 1,
    tagName: tag,
    childNodes: kids,
    matches: sel => matchSel.some(m => sel.includes(m)),
    closest: () => null
  });

  const thoughtChunk = elNode('MS-THOUGHT-CHUNK', { matchSel: ['ms-thought-chunk'], kids: [textNode('内部思考不可复制')] });
  const answerChunk = elNode('MS-PROMPT-CHUNK', {
    kids: [
      thoughtChunk,
      elNode('P', { kids: [textNode('第一段正文')] }),
      elNode('P', { kids: [textNode('第二段正文')] }),
      elNode('DIV', { matchSel: ['.aip-turn-bar'], kids: [textNode('copy')] })
    ]
  });
  const modelContainer = {
    querySelectorAll: () => [answerChunk],
    querySelector: () => null
  };
  assert.equal(api.extractTurnText(modelContainer), '第一段正文\n第二段正文');

  const userWithFile = {
    querySelectorAll: () => [],
    querySelector: sel => (sel === '.turn-content' ? {
      nodeType: 1, tagName: 'DIV',
      childNodes: [elNode('MS-FILE-CHUNK', { matchSel: ['ms-file-chunk'], kids: [textNode('secret-contract.pdf')] })],
      querySelector: s => (s.includes('ms-file-chunk') ? {} : null)
    } : null)
  };
  const userTextOnly = {
    querySelector: sel => (sel === '.turn-content' ? { querySelector: () => null } : null)
  };
  assert.equal(api.hasUserAttachments(userWithFile), true);
  assert.equal(api.hasUserAttachments(userTextOnly), false);
  assert.equal(api.extractTurnText(userWithFile), '', '纯附件轮次不得将文件名当作提示词回填');

  // 保留原始空行与缩进，不擅自压缩用户排版
  const rawChunk = elNode('MS-PROMPT-CHUNK', { kids: [textNode('  第一行\n\n\n  第二行  ')] });
  assert.equal(api.extractTurnText({ querySelectorAll: () => [rawChunk], querySelector: () => null }), '  第一行\n\n\n  第二行  ');

  // AI Studio 真实嵌套结构 <ms-prompt-chunk.text-chunk><ms-text-chunk> 严禁重复提取两遍
  const outerChunk = elNode('MS-PROMPT-CHUNK', { kids: [] });
  const innerChunk = Object.assign(elNode('MS-TEXT-CHUNK', { kids: [textNode('唯一正文')] }), { parentElement: outerChunk });
  outerChunk.childNodes = [innerChunk];
  assert.equal(
    api.extractTurnText({ querySelectorAll: () => [outerChunk, innerChunk], querySelector: () => null }),
    '唯一正文',
    '嵌套 ms-text-chunk 必须去重，只提取一遍'
  );

  // 逻辑轮次计数：连续用户附件+文本节点归为同一轮，CoT 思考块与 AI 回复不额外计轮
  const mkTurn = cls => ({
    querySelector: () => ({ classList: { contains: c => cls.includes(c) } })
  });
  const turns = [
    mkTurn(['user', 'render']),   // 第 1 轮：图片附件
    mkTurn(['user', 'render']),   // 第 1 轮：正文
    mkTurn(['model', 'render']),  // 第 1 轮：CoT
    mkTurn(['model', 'render']),  // 第 1 轮：AI 回复
    mkTurn(['user', 'render']),   // 第 2 轮：正文
    mkTurn(['model', 'render']),  // 第 2 轮：CoT
    mkTurn(['model', 'render'])   // 第 2 轮：AI 回复
  ];
  assert.equal(api.countLogicalRoundsFrom(turns, 4), 1, '末轮含用户+CoT+回复共3节点，仍计为 1 轮对话');
  assert.equal(api.countLogicalRoundsFrom(turns, 0), 2, '首轮含2个连续用户节点+CoT+回复，总计 2 轮对话');

  // 表格保留行列分隔、代码块剥离头部按钮文本
  const tableChunk = elNode('MS-PROMPT-CHUNK', {
    kids: [elNode('TABLE', {
      kids: [
        elNode('TR', { kids: [elNode('TH', { kids: [textNode('A')] }), elNode('TH', { kids: [textNode('B')] })] }),
        elNode('TR', { kids: [elNode('TD', { kids: [textNode('C')] }), elNode('TD', { kids: [textNode('D')] })] })
      ]
    })]
  });
  assert.equal(api.extractTurnText({ querySelectorAll: () => [tableChunk], querySelector: () => null }), 'A\tB\nC\tD');

  const codeChunk = elNode('MS-PROMPT-CHUNK', {
    kids: [elNode('MS-CODE-BLOCK', {
      kids: [
        elNode('DIV', { matchSel: ['.code-block-header'], kids: [textNode('python'), elNode('BUTTON', { kids: [textNode('Copy code')] })] }),
        elNode('PRE', { kids: [textNode('print(1)')] })
      ]
    })]
  });
  assert.equal(api.extractTurnText({ querySelectorAll: () => [codeChunk], querySelector: () => null }), 'print(1)');

  // Model 资格状态机：Thinking 中、流式尾轮、报错轮、空占位均不可挂按钮或复制；历史已完成回复在生成中可复制但不可 Fork
  const makeModelTurn = ({ text = '', thinking = false, error = false, thought = false } = {}) => {
    const chunk = text ? elNode('MS-PROMPT-CHUNK', { kids: [textNode(text)] }) : null;
    const box = {
      classList: { contains: c => c === 'model' || c === 'render' || (thought && c === 'activity-trace-turn') },
      querySelector: sel => {
        if (thinking && sel.includes('ms-thinking-progress')) return {};
        if (error && sel.includes('ms-error-chunk')) return {};
        return null;
      },
      querySelectorAll: () => (chunk ? [chunk] : [])
    };
    const turn = {
      classList: { contains: c => thought && c === 'thought-activity-host' },
      querySelector: () => box
    };
    return { turn, box };
  };
  const u1 = mkTurn(['user', 'render']);
  const mDone = makeModelTurn({ text: '历史完整回答' });
  const u2 = mkTurn(['user', 'render']);
  const mThinking = makeModelTurn({ thinking: true });
  const mError = makeModelTurn({ error: true });
  const mStreaming = makeModelTurn({ text: '流式吐字中...' });

  world.window.AIPGenerationGuard = { getLocalPhase: () => 'streaming' };
  const activeTurns = [u1, mDone.turn, u2, mStreaming.turn];
  assert.equal(dom.modelEligibility(mThinking.turn, mThinking.box, [u1, mThinking.turn]).eligible, false, 'Thinking 态绝不挂按钮');
  assert.equal(dom.modelEligibility(mError.turn, mError.box, [u1, mError.turn]).eligible, false, '报错轮无正文不挂按钮');
  assert.equal(dom.modelEligibility(mStreaming.turn, mStreaming.box, activeTurns).eligible, false, '流式尾轮生成中隐藏按钮');
  const histState = dom.modelEligibility(mDone.turn, mDone.box, activeTurns);
  assert.equal(histState.eligible && histState.canCopy && !histState.canFork, true, '新轮生成中历史回复可复制、不可 Fork');

  world.window.AIPGenerationGuard = { getLocalPhase: () => 'idle' };
  assert.equal(dom.modelEligibility(mStreaming.turn, mStreaming.box, activeTurns).canFork, true, '回归 idle 后尾轮按钮与 Fork 恢复');
});

test('AIPSettings：初始异步读取竞态不覆盖新状态，且写入失败自动回滚并标记 wasWriteOk=false', async () => {
  let pendingGet = null;
  let failWrite = false;
  const listeners = new Set();
  const chromeMock = {
    runtime: { id: 'ext-race', lastError: null },
    storage: {
      local: {
        get(_key, cb) { pendingGet = cb; },
        set(_obj, cb) {
          chromeMock.runtime.lastError = failWrite ? { message: 'quota' } : null;
          cb && cb();
          chromeMock.runtime.lastError = null;
        }
      },
      onChanged: { addListener: fn => listeners.add(fn) }
    }
  };
  const w = createWorld({ href: 'https://aistudio.google.com/prompts/p1' });
  w.window.chrome = chromeMock;
  const attrs = new Map();
  w.window.document.documentElement = {
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    getAttribute: k => attrs.get(k) ?? null
  };
  w.load('settings-store.js');
  const s = w.window.AIPSettings;

  // 初始读取尚未返回前，DOM 不应误挂任何开启标记
  const initPromise = s.init();
  assert.equal(attrs.get('data-aip-feat-perf'), undefined, '冷启动未水合前不注入任何特性门控');

  // 期间收到外部 onChanged 关闭总开关
  for (const fn of listeners) fn({ aip_settings_v1: { newValue: { enabled: false } } }, 'local');
  assert.equal(s.isEnabled('enabled'), false);
  assert.equal(attrs.get('data-aip-master'), '0');

  // 迟到的旧 get 返回 enabled: true，严禁覆盖更新的 false 状态
  pendingGet({ aip_settings_v1: { enabled: true } });
  await initPromise;
  assert.equal(s.isEnabled('enabled'), false, '迟到的旧 get 不得覆盖已提交的 onChanged 状态');
  assert.equal(attrs.get('data-aip-master'), '0');

  // 存储写入失败时必须回滚内存状态并上报 wasWriteOk=false
  failWrite = true;
  await s.update({ enabled: true });
  assert.equal(s.wasWriteOk(), false);
  assert.equal(s.isEnabled('enabled'), false, '写入失败后回滚至先前状态');
});

test('AIPBubbles：destroy 清除已观测轮次与排队定时器，重开后恢复对已有轮次的监听', () => {
  const w = createWorld({ href: 'https://aistudio.google.com/prompts/p1' });
  const observed = [];
  w.window.MutationObserver = class {
    observe(target) { observed.push(target); }
    disconnect() {}
  };
  w.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const turn = {
    isConnected: true,
    attrs: new Set(),
    classList: { contains: c => c === 'render' },
    querySelector: sel => sel === '.user-prompt-container' ? { firstElementChild: null, querySelector: () => ({ textContent: 'hello', scrollHeight: 400, querySelector: () => null, querySelectorAll: () => [] }) } : null,
    querySelectorAll: () => [],
    toggleAttribute(k, v) { v ? this.attrs.add(k) : this.attrs.delete(k); },
    hasAttribute(k) { return this.attrs.has(k); },
    removeAttribute(k) { this.attrs.delete(k); },
    append() {}
  };
  w.window.document.body = {};
  w.window.document.querySelectorAll = sel => (sel.includes('.user') ? [turn] : []);
  w.window.document.createElement = () => ({ type: '', className: '', hidden: false, setAttribute() {}, addEventListener() {}, remove() {} });
  w.window.document.addEventListener = () => {};
  w.window.document.removeEventListener = () => {};
  w.load('bubbles.js');

  w.window.AIPBubbles.init();
  const firstCount = observed.filter(x => x === turn).length;
  assert.equal(firstCount, 1);
  w.window.AIPBubbles.destroy();
  w.window.AIPBubbles.init();
  const secondCount = observed.filter(x => x === turn).length;
  assert.equal(secondCount, 2, '重开后必须重新观察已有用户轮次');
});

test('popup.css 禁止对扩展弹窗根容器使用 vw 相对视口宽度（防 Chrome 自动测宽塌缩为细条）', () => {
  const css = readFileSync(join(ROOT, 'extension', 'styles', 'popup.css'), 'utf8');
  assert.equal(/\b\d+vw\b/.test(css), false, '扩展弹窗不可用 vw 单位约束根宽度');
  assert.match(css, /html,\s*body\s*\{[^}]*width:\s*356px;/s, '扩展弹窗必须声明固定像素宽度');
});
