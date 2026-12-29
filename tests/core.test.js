import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  parsePreset, parseWorldBook, parseCharacterCard, parsePngCard,
  triggerWorldBook, processMacros, assemblePrompt,
  createBranch, forkBranch, deleteBranch, loadBranches, saveBranches,
  updateCard, movePresetEntry, updatePresetEntry, exportPreset,
  detectImportKind, tokenBreakdown, formatTokenBreakdown,
  loadQuickReplies, saveQuickReplies, createQuickReply, upsertQuickReply, removeQuickReply,
  exportChatJson, exportChatMarkdown,
} from '../public/core.js';
import { createServer } from '../src/server.js';

const readJson = p => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

test('preset parse: prompt_order 开关与顺序', () => {
  const preset = parsePreset(readJson('../examples/preset.json'));
  assert.equal(preset.entries.length, 3);
  assert.equal(preset.entries[0].identifier, 'main');
  assert.equal(preset.entries[0].enabled, true);
  assert.equal(preset.params.temperature, 1);
});

test('preset parse: 本地样本（PRESET_SAMPLE 环境变量指向时才跑，不进仓库）', (t) => {
  const path = process.env.PRESET_SAMPLE;
  if (!path || !existsSync(path)) { t.skip('no PRESET_SAMPLE'); return; }
  const preset = parsePreset(JSON.parse(readFileSync(path, 'utf8')));
  assert.ok(preset.entries.length > 100, `entries=${preset.entries.length}`);
  const enabled = preset.entries.filter(e => e.enabled && e.content.trim());
  assert.ok(enabled.length > 10, `enabled with content=${enabled.length}`);
  console.log(`sample preset: ${preset.entries.length} entries, ${enabled.length} enabled with content`);
});

test('world book trigger: 主键/次级键/常驻/order', () => {
  const world = parseWorldBook(readJson('../examples/worldbook.json'));
  const hit = triggerWorldBook(world.entries, '妈妈，骚到底');
  const names = hit.map(e => e.name);
  assert.ok(names.includes('骚到底'));
  assert.ok(names.includes('常驻活人感'));
  assert.ok(!names.includes('停最大'));
  // 次级键 selective：只有茶没有妈妈不触发
  const hit2 = triggerWorldBook(world.entries, '茶凉了');
  assert.ok(!hit2.map(e => e.name).includes('日常真话'));
  const hit3 = triggerWorldBook(world.entries, '妈妈，茶凉了');
  assert.ok(hit3.map(e => e.name).includes('日常真话'));
  // order 升序拼装
  const orders = hit.map(e => e.order);
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
});

test('world book budget: 超预算按 order 优先级保留', () => {
  const entries = parseWorldBook({ entries: [
    { name: 'low', keys: ['x'], content: 'a'.repeat(200), order: 1 },
    { name: 'high', keys: ['x'], content: 'b'.repeat(200), order: 999 },
  ]}).entries;
  const hit = triggerWorldBook(entries, 'x', { budgetTokens: 120 });
  assert.deepEqual(hit.map(e => e.name), ['high']);
});

test('character card JSON parse', () => {
  const card = parseCharacterCard(readJson('../examples/cards/s-mama.json'));
  assert.equal(card.name, '极致S妈妈');
  assert.ok(card.firstMes.includes('跪下'));
  assert.ok(card.mesExample.includes('{{user}}'));
});

// Build a minimal PNG with a tEXt chunk in-memory.
function makePngCard(cardJson, keyword = 'chara') {
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const b64 = Buffer.from(JSON.stringify(cardJson), 'utf8').toString('base64');
  const text = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(b64, 'latin1')]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('tEXt', text),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('PNG card parse: chara 与 ccv3', () => {
  const cardJson = readJson('../examples/cards/m-mama.json');
  const fromChara = parsePngCard(makePngCard(cardJson, 'chara'));
  assert.equal(fromChara.name, '极致M妈妈');
  const fromCcv3 = parsePngCard(makePngCard(cardJson, 'ccv3'));
  assert.equal(fromCcv3.name, '极致M妈妈');
  assert.throws(() => parsePngCard(Buffer.from('not png')));
});

test('macros: char/user/setvar/getvar', () => {
  const vars = {};
  const out = processMacros('{{setvar::mood::开心}}{{char}}对{{user}}说：{{getvar::mood}}', {
    charName: '瑶瑶', userName: '阿潇', vars,
  });
  assert.equal(out, '瑶瑶对阿潇说：开心');
});

test('assembly order: 预设→角色卡→世界书→示例→历史→后置', () => {
  const preset = parsePreset(readJson('../examples/preset.json'));
  const card = parseCharacterCard(readJson('../examples/cards/s-mama.json'));
  const world = parseWorldBook(readJson('../examples/worldbook.json'));
  const hit = triggerWorldBook(world.entries, '妈妈骚到底');
  const { messages } = assemblePrompt({
    preset, card, worldEntries: hit,
    history: [
      { role: 'assistant', content: card.firstMes },
      { role: 'user', content: '妈妈，骚到底' },
    ],
    innerVoice: true, wordBand: '20-50', saoLevel: 3,
  });
  assert.equal(messages[0].role, 'system');
  const sys = messages[0].content;
  const idx = s => sys.indexOf(s);
  assert.ok(idx('你正在扮演') < idx('【角色】'));
  assert.ok(idx('【角色】') < idx('【世界书】'));
  assert.ok(idx('【世界书】') < idx('【示例对话'));
  assert.equal(messages[1].role, 'assistant');
  assert.equal(messages[2].role, 'user');
  const post = messages[messages.length - 1];
  assert.equal(post.role, 'system');
  assert.ok(post.content.includes('内心话开启'));
  assert.ok(post.content.includes('字数控制'));
  assert.ok(post.content.includes('骚档三档'));
  assert.ok(!sys.includes('{{char}}'));
});

test('mock chat 一轮（后端代理）', async () => {
  const server = createServer();
  await new Promise(r => server.listen(0, r));
  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mock: true, messages: [{ role: 'user', content: '妈妈我回来了' }] }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.mock, true);
    assert.ok(data.content.includes('妈妈我回来了'));
    const home = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(home.status, 200);
    assert.ok((await home.text()).includes('瑶瑶酒馆'));
  } finally {
    server.close();
  }
});

import {
  exportCharacterCard, createSseParser, chunkText,
  makeAssistantMessage, canReroll, appendVersion, switchVersion,
} from '../public/core.js';
import { createServer as createHttpServer } from 'node:http';

test('sse parser: 跨 chunk 拆行与 [DONE]', () => {
  const pieces = [];
  const parser = createSseParser(p => pieces.push(p));
  const wire = 'data: {"choices":[{"delta":{"content":"妈妈"}}]}\n\n'
    + 'data: {"choices":[{"delta":{"content":"回来啦"}}]}\n\n'
    + 'data: [DONE]\n\n';
  // Feed 3 chars at a time to force splits inside JSON and lines.
  for (const c of chunkText(wire, 3)) parser.feed(c);
  assert.equal(parser.finish(), true);
  assert.equal(pieces.join(''), '妈妈回来啦');
});

test('mock stream: SSE 分片吐字并以 [DONE] 收尾', async () => {
  const server = createServer();
  await new Promise(r => server.listen(0, r));
  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mock: true, stream: true, mockDelayMs: 0,
        messages: [{ role: 'user', content: '妈妈我回来了' }],
      }),
    });
    assert.equal(res.status, 200);
    assert.ok((res.headers.get('content-type') || '').includes('text/event-stream'));
    const pieces = [];
    const parser = createSseParser(p => pieces.push(p));
    parser.feed(await res.text());
    assert.equal(parser.finish(), true);
    assert.ok(pieces.length > 3, `pieces=${pieces.length}`);
    assert.ok(pieces.join('').includes('妈妈我回来了'));
  } finally {
    server.close();
  }
});

test('upstream stream: stream:true 透传且带鉴权', async () => {
  let seenBody = null;
  let seenAuth = null;
  const upstream = createHttpServer(async (req, res) => {
    seenAuth = req.headers.authorization;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"乖"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"儿子"}}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(r => upstream.listen(0, r));
  const server = createServer({
    config: {
      base_url: `http://127.0.0.1:${upstream.address().port}/v1`,
      api_key: 'test-key-not-real',
      model: 'test-model',
    },
  });
  await new Promise(r => server.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    const pieces = [];
    const parser = createSseParser(p => pieces.push(p));
    parser.feed(await res.text());
    assert.equal(parser.finish(), true);
    assert.equal(pieces.join(''), '乖儿子');
    assert.equal(seenBody.stream, true);
    assert.equal(seenBody.model, 'test-model');
    assert.equal(seenAuth, 'Bearer test-key-not-real');
  } finally {
    server.close();
    upstream.close();
  }
});

test('reroll: 版本追加与切换、canReroll 边界', () => {
  const msg = makeAssistantMessage('第一版');
  appendVersion(msg, '第二版');
  assert.equal(msg.content, '第二版');
  assert.equal(msg.versionIndex, 1);
  switchVersion(msg, -1);
  assert.equal(msg.content, '第一版');
  switchVersion(msg, -1); // clamped
  assert.equal(msg.versionIndex, 0);
  switchVersion(msg, 1);
  assert.equal(msg.content, '第二版');

  assert.equal(canReroll([{ role: 'assistant', content: '开场' }]), false);
  assert.equal(canReroll([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'yo' },
  ]), true);
  assert.equal(canReroll([
    { role: 'assistant', content: 'yo' },
    { role: 'user', content: 'hi' },
  ]), false);
});

test('card export: V2 chara 结构往返', () => {
  const card = parseCharacterCard(readJson('../examples/cards/s-mama.json'));
  card.characterBook = parseWorldBook(readJson('../examples/worldbook.json'));
  const exported = exportCharacterCard(card);
  assert.equal(exported.spec, 'chara_card_v2');
  assert.equal(exported.spec_version, '2.0');
  assert.equal(exported.data.name, '极致S妈妈');
  assert.ok(exported.data.first_mes.includes('跪下'));
  assert.ok(Array.isArray(exported.data.alternate_greetings));
  assert.ok(exported.data.character_book.entries.length > 0);
  const roundTrip = parseCharacterCard(exported);
  assert.equal(roundTrip.name, card.name);
  assert.equal(roundTrip.firstMes, card.firstMes);
  assert.equal(roundTrip.mesExample, card.mesExample);
  assert.equal(roundTrip.characterBook.entries.length, card.characterBook.entries.length);
});

import {
  createWorldEntry, upsertWorldEntry, removeWorldEntry, exportWorldBook,
  varsStorageKey, loadVars, saveVars, clearVars,
  parseRegexScripts, applyRegexScripts,
} from '../public/core.js';

test('world editor ops: 新增/编辑即时触发/删除', () => {
  let entries = parseWorldBook(readJson('../examples/worldbook.json')).entries;
  const before = entries.length;
  const entry = createWorldEntry({ name: '茶馆', keys: ['茶馆'], content: '茶馆在巷口', order: 50 });
  entries = upsertWorldEntry(entries, entry);
  assert.equal(entries.length, before + 1);
  assert.ok(triggerWorldBook(entries, '去茶馆坐坐').some(e => e.name === '茶馆'));
  // Edit: disable it -> no longer triggers; re-enable with new key.
  entries = upsertWorldEntry(entries, { ...entry, enabled: false });
  assert.ok(!triggerWorldBook(entries, '去茶馆坐坐').some(e => e.name === '茶馆'));
  entries = upsertWorldEntry(entries, { ...entry, keys: ['巷口'], constant: true });
  assert.ok(triggerWorldBook(entries, '随便聊聊').some(e => e.name === '茶馆'));
  entries = removeWorldEntry(entries, entry.id);
  assert.equal(entries.length, before);
  assert.ok(!triggerWorldBook(entries, '茶馆').some(e => e.name === '茶馆'));
});

test('world export: SillyTavern 格式往返不丢字段', () => {
  const world = parseWorldBook(readJson('../examples/worldbook.json'));
  world.entries[0].enabled = false;
  const exported = exportWorldBook(world);
  assert.equal(typeof exported.entries, 'object');
  const first = exported.entries[0];
  assert.ok(Array.isArray(first.key));
  assert.ok(Array.isArray(first.keysecondary));
  assert.equal(first.disable, true);
  assert.equal(typeof first.order, 'number');
  const back = parseWorldBook(exported);
  assert.equal(back.entries.length, world.entries.length);
  assert.deepEqual(back.entries.map(e => e.name), world.entries.map(e => e.name));
  assert.deepEqual(back.entries.map(e => e.keys), world.entries.map(e => e.keys));
  assert.deepEqual(back.entries.map(e => e.secondaryKeys), world.entries.map(e => e.secondaryKeys));
  assert.deepEqual(back.entries.map(e => e.constant), world.entries.map(e => e.constant));
  assert.deepEqual(back.entries.map(e => e.order), world.entries.map(e => e.order));
  assert.equal(back.entries[0].enabled, false);
  assert.equal(back.entries[1].enabled, world.entries[1].enabled);
});

test('vars persistence: 按卡存取、刷新恢复、重新开场清空', () => {
  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: k => store.delete(k),
  };
  const vars = {};
  processMacros('{{setvar::mood::开心}}{{setvar::count::3}}', { vars });
  saveVars(storage, '极致S妈妈', vars);
  // Simulate refresh: fresh load returns the same vars, other card isolated.
  assert.deepEqual(loadVars(storage, '极致S妈妈'), { mood: '开心', count: '3' });
  assert.deepEqual(loadVars(storage, '极致M妈妈'), {});
  assert.notEqual(varsStorageKey('极致S妈妈'), varsStorageKey('极致M妈妈'));
  const cleared = clearVars(storage, '极致S妈妈');
  assert.deepEqual(cleared, {});
  assert.deepEqual(loadVars(storage, '极致S妈妈'), {});
  // Corrupt storage degrades to {} instead of throwing.
  store.set(varsStorageKey('坏卡'), '{oops');
  assert.deepEqual(loadVars(storage, '坏卡'), {});
});

test('regex scripts: 只应用 AI 输出档、开关、捕获组与 {{match}}', () => {
  const scripts = parseRegexScripts([
    { id: 'a', scriptName: '去旁白', findRegex: '/\\*([^*]+)\\*/g', replaceString: '（$1）', placement: [2] },
    { id: 'b', scriptName: '用户档忽略', findRegex: '妈妈', replaceString: '妈咪', placement: [1] },
    { id: 'c', scriptName: '禁用', findRegex: '儿子', replaceString: '宝贝', placement: [2], disabled: true },
    { id: 'd', scriptName: 'match 宏', findRegex: '嗯+', replaceString: '{{match}}~', placement: [1, 2] },
    { id: 'e', scriptName: '坏正则', findRegex: '/([/', replaceString: 'x', placement: [2] },
  ]);
  assert.equal(scripts.length, 5);
  const out = applyRegexScripts('*推眼镜* 儿子，妈妈在呢，嗯嗯', scripts);
  assert.equal(out, '（推眼镜） 儿子，妈妈在呢，嗯嗯~');
  // Toggling a script off/on via disabled flag.
  scripts[0].disabled = true;
  assert.ok(applyRegexScripts('*推眼镜*', scripts).includes('*推眼镜*'));
  // {scripts:[...]} wrapper and plain (non-slash) pattern.
  const wrapped = parseRegexScripts({ scripts: [{ findRegex: '茶', replaceString: '奶茶', placement: [2] }] });
  assert.equal(applyRegexScripts('喝茶', wrapped), '喝奶茶');
  assert.throws(() => parseRegexScripts(42));
});

import {
  planSummary, buildSummaryPrompt, loadSummary, saveSummary, clearSummary,
  parseModelList, mergeModelOptions,
} from '../public/core.js';
import { normalizeBase } from '../src/server.js';

test('context summary: 超阈值计划折叠旧消息、保留最近尾巴', () => {
  const history = Array.from({ length: 30 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `第${i}条` + '话'.repeat(200),
  }));
  const plan = planSummary(history, { coveredCount: 0, thresholdTokens: 1000, keepRecent: 12 });
  assert.equal(plan.needed, true);
  assert.equal(plan.toSummarize.length, 18);
  assert.equal(plan.newCoveredCount, 18);
  assert.equal(plan.keep.length, 12);
  assert.equal(plan.keep[0].content.startsWith('第18条'), true);
  // Under threshold: no summary.
  const small = planSummary(history.slice(0, 4), { thresholdTokens: 6000, keepRecent: 12 });
  assert.equal(small.needed, false);
  // Already covered prefix is not re-summarized.
  const again = planSummary(history, { coveredCount: 18, thresholdTokens: 1000, keepRecent: 12 });
  assert.equal(again.toSummarize.length, 0);
  assert.equal(again.needed, false);
});

test('context summary: 摘要提示词并入旧摘要、拼装进系统层、持久化', () => {
  const prompt = buildSummaryPrompt({
    cardName: '极致S妈妈',
    previousSummary: '儿子刚进书房跪下',
    messages: [{ role: 'user', content: '妈妈我想射' }],
  });
  assert.ok(prompt[1].content.includes('儿子刚进书房跪下'));
  assert.ok(prompt[1].content.includes('阿潇：妈妈我想射'));
  assert.ok(prompt[0].content.includes('不要续写剧情'));

  const card = parseCharacterCard(readJson('../examples/cards/s-mama.json'));
  const { messages } = assemblePrompt({
    card,
    history: [{ role: 'user', content: '妈妈' }],
    summary: '儿子在书房跪着，还没碰到',
  });
  const summaryMsg = messages.find(m => m.content.includes('【前情摘要】'));
  assert.ok(summaryMsg);
  assert.equal(summaryMsg.role, 'system');
  assert.ok(messages.indexOf(summaryMsg) < messages.findIndex(m => m.content === '妈妈'));
  // 状态四问进后置自检。
  assert.ok(messages.at(-1).content.includes('状态四问'));
  assert.ok(messages.at(-1).content.includes('碰到哪一步了'));

  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: k => store.delete(k),
  };
  saveSummary(storage, '极致S妈妈', { text: '前情', coveredCount: 18 });
  assert.deepEqual(loadSummary(storage, '极致S妈妈'), { text: '前情', coveredCount: 18 });
  assert.deepEqual(loadSummary(storage, '极致M妈妈'), { text: '', coveredCount: 0 });
  assert.deepEqual(clearSummary(storage, '极致S妈妈'), { text: '', coveredCount: 0 });
  store.set('yaoyao-tavern-summary:坏卡', '{oops');
  assert.deepEqual(loadSummary(storage, '坏卡'), { text: '', coveredCount: 0 });
});

test('S/M 示例卡: 状态四问防跳步 + 跳步拉回示例', () => {
  for (const path of ['../examples/cards/s-mama.json', '../examples/cards/m-mama.json']) {
    const card = parseCharacterCard(readJson(path));
    for (const q of ['现在在哪', '姿势离我多远', '碰到哪一步了', '上一句刚发生了什么', '一次只推一步', '拉回当前步']) {
      assert.ok(card.postHistoryInstructions.includes(q), `${path} 缺 ${q}`);
    }
  }
  const s = parseCharacterCard(readJson('../examples/cards/s-mama.json'));
  assert.ok(s.mesExample.includes('碰都没碰到就想射'));
  const m = parseCharacterCard(readJson('../examples/cards/m-mama.json'));
  assert.ok(m.mesExample.includes('先抱抱妈妈'));
});

test('model list: 解析 OpenAI 格式、手动与当前合并去重', () => {
  assert.deepEqual(
    parseModelList({ data: [{ id: 'pg-a' }, { id: 'pg-b' }, { id: 'pg-a' }, {}] }),
    ['pg-a', 'pg-b'],
  );
  assert.deepEqual(parseModelList(['x', 'y']), ['x', 'y']);
  assert.deepEqual(parseModelList(null), []);
  assert.deepEqual(mergeModelOptions(['pg-a'], '手动模型', 'pg-a'), ['pg-a', '手动模型']);
  assert.deepEqual(mergeModelOptions([], '', '当前模型'), ['当前模型']);
  assert.equal(normalizeBase('https://gcli.ggchan.dev'), 'https://gcli.ggchan.dev/v1');
  assert.equal(normalizeBase('https://gcli.ggchan.dev/v1/'), 'https://gcli.ggchan.dev/v1');
});

test('models proxy + chat 模型覆盖: 假上游验证', async () => {
  const seen = [];
  const upstream = createHttpServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: '假流式-pg-a' }, { id: 'pg-b' }] }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '在的' } }] }));
      }
    });
  });
  await new Promise(r => upstream.listen(0, r));
  const upPort = upstream.address().port;
  // base_url without /v1 on purpose (GG公益站 style).
  const server = createServer({ config: { base_url: `http://127.0.0.1:${upPort}`, api_key: 'test-key', model: 'pg-b' } });
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  try {
    const models = await (await fetch(`http://127.0.0.1:${port}/api/models`)).json();
    assert.deepEqual(models.models, ['假流式-pg-a', 'pg-b']);
    assert.equal(models.current, 'pg-b');
    const chat = await (await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], model: '假流式-pg-a' }),
    })).json();
    assert.equal(chat.content, '在的');
    assert.equal(JSON.parse(seen.at(-1).body).model, '假流式-pg-a');
    assert.equal(seen.at(-1).url, '/v1/chat/completions');
    assert.equal(seen[0].auth, 'Bearer test-key');
  } finally {
    server.close();
    upstream.close();
  }
});

// ---------- 第四批：分支 / 角色卡编辑 / 预设编辑 ----------
test('branch fork: 任意消息处分叉，历史截断且深拷贝，摘要覆盖钳制', () => {
  const main = createBranch({
    name: '主线', cardName: 'S',
    history: [{ role: 'assistant', content: 'a' }, { role: 'user', content: 'b' }, { role: 'assistant', content: 'c' }],
    summary: { text: 's', coveredCount: 3 }, vars: { x: '1' },
  });
  const { branches, branch } = forkBranch([main], main.id, 1);
  assert.equal(branches.length, 2);
  assert.deepEqual(branch.history.map(m => m.content), ['a', 'b']);
  assert.equal(branch.summary.coveredCount, 2);
  assert.equal(branch.parentId, main.id);
  branch.history[0].content = '改';
  assert.equal(main.history[0].content, 'a');
});

test('branch delete: 删当前切回剩余，最后一条不删', () => {
  const a = createBranch({ name: 'A' });
  const b = createBranch({ name: 'B' });
  const r1 = deleteBranch([a, b], b.id, b.id);
  assert.equal(r1.deleted, true);
  assert.equal(r1.activeId, a.id);
  const r2 = deleteBranch([a], a.id, a.id);
  assert.equal(r2.deleted, false);
  assert.equal(r2.branches.length, 1);
});

test('branch storage: 按卡持久化往返，坏数据降级 null', () => {
  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: k => store.delete(k),
  };
  const main = createBranch({ name: '主线', cardName: 'S', history: [{ role: 'user', content: 'hi' }] });
  saveBranches(storage, 'S', [main], main.id);
  const loaded = loadBranches(storage, 'S');
  assert.equal(loaded.activeId, main.id);
  assert.equal(loaded.branches[0].history[0].content, 'hi');
  assert.equal(loadBranches(storage, '别的卡'), null);
  store.set('yaoyao-tavern-branches:S', '{坏');
  assert.equal(loadBranches(storage, 'S'), null);
});

test('card editor: updateCard 只改可编辑字段，空名回退，导出带新值', () => {
  const card = { name: '旧名', description: 'd', personality: 'p', firstMes: 'f', systemPrompt: 'sp', postHistoryInstructions: 'ph', scenario: 'sc' };
  const next = updateCard(card, { name: ' 新名 ', description: 'd2', scenario: '不许改' });
  assert.equal(next.name, '新名');
  assert.equal(next.description, 'd2');
  assert.equal(next.scenario, 'sc');
  assert.equal(card.name, '旧名');
  assert.equal(updateCard(card, { name: '  ' }).name, '旧名');
  const exported = exportCharacterCard(next);
  assert.equal(exported.data.name, '新名');
  assert.equal(exported.data.first_mes, 'f');
});

test('preset editor: 上下移边界、开关内容编辑、导出往返', () => {
  const preset = parsePreset(readJson('../examples/preset.json'));
  const moved = movePresetEntry(preset.entries, 0, 1);
  assert.equal(moved[1].identifier, preset.entries[0].identifier);
  assert.deepEqual(movePresetEntry(preset.entries, 0, -1), preset.entries);
  const edited = updatePresetEntry(moved, 0, { enabled: false, content: '新内容' });
  assert.equal(edited[0].enabled, false);
  assert.equal(edited[0].content, '新内容');
  const round = parsePreset(exportPreset({ entries: edited, params: preset.params }));
  assert.deepEqual(round.entries.map(e => e.identifier), edited.map(e => e.identifier));
  assert.deepEqual(round.entries.map(e => e.enabled), edited.map(e => e.enabled));
  assert.equal(round.entries[0].content, '新内容');
  assert.equal(round.params.temperature, preset.params.temperature);
});

test('drag-drop detect: 预设/世界书/角色卡/正则/PNG 自动识别', () => {
  assert.equal(detectImportKind(readJson('../examples/preset.json'), 'p.json'), 'preset');
  assert.equal(detectImportKind(readJson('../examples/worldbook.json'), 'w.json'), 'worldbook');
  assert.equal(detectImportKind(readJson('../examples/cards/s-mama.json'), 'c.json'), 'card');
  assert.equal(detectImportKind({ spec: 'chara_card_v2', data: { name: 'x' } }), 'card');
  assert.equal(detectImportKind({ name: 'x', first_mes: 'hi' }), 'card');
  assert.equal(detectImportKind([{ findRegex: 'a', replaceString: 'b' }]), 'regex');
  assert.equal(detectImportKind({ scripts: [{ findRegex: 'a' }] }), 'regex');
  assert.equal(detectImportKind({ entries: { 0: { key: ['妈妈'], content: 'x' } } }), 'worldbook');
  assert.equal(detectImportKind(null, 'card.png'), 'png-card');
  assert.equal(detectImportKind({ hello: 1 }), null);
  assert.equal(detectImportKind('nope'), null);
});

test('token breakdown: 拼装各部分占比合计 100 左右，预览文本带合计', () => {
  const card = parseCharacterCard(readJson('../examples/cards/s-mama.json'));
  const preset = parsePreset(readJson('../examples/preset.json'));
  const world = parseWorldBook(readJson('../examples/worldbook.json'));
  const { messages, breakdown } = assemblePrompt({
    preset, card,
    worldEntries: triggerWorldBook(world.entries, '妈妈，骚到底'),
    history: [{ role: 'user', content: '妈妈，我回来了' }],
    summary: '前情一段',
  });
  assert.ok(messages.length >= 3);
  const labels = breakdown.parts.map(p => p.label);
  for (const label of ['角色卡', '世界书', '历史', '后置指令', '摘要']) assert.ok(labels.includes(label), label);
  assert.equal(breakdown.total, breakdown.parts.reduce((n, p) => n + p.tokens, 0));
  const pct = breakdown.parts.reduce((n, p) => n + p.percent, 0);
  assert.ok(Math.abs(pct - 100) < 1, `pct=${pct}`);
  assert.match(formatTokenBreakdown(breakdown), /估算 token 合计 \d+/);
  assert.deepEqual(tokenBreakdown([]), { total: 0, parts: [] });
});

test('quick replies: 默认/增删改/持久化往返/坏数据回默认', () => {
  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: k => store.delete(k),
  };
  let list = loadQuickReplies(storage);
  assert.ok(list.length >= 3);
  assert.ok(list.every(x => x.label && x.text && ['send', 'fill'].includes(x.mode)));
  const added = createQuickReply({ label: '抱抱', text: '抱抱我', mode: 'fill' });
  list = upsertQuickReply(list, added);
  list = upsertQuickReply(list, { ...added, text: '抱紧我', mode: 'send' });
  assert.equal(list.find(x => x.id === added.id).text, '抱紧我');
  assert.equal(list.filter(x => x.id === added.id).length, 1);
  saveQuickReplies(storage, list);
  assert.deepEqual(loadQuickReplies(storage), list);
  list = removeQuickReply(list, added.id);
  assert.ok(!list.some(x => x.id === added.id));
  store.set('yaoyao-tavern-quick-replies', '{坏');
  assert.ok(loadQuickReplies(storage).length >= 3);
});

test('chat export: JSON 带分支/版本/摘要，Markdown 按角色排版', () => {
  const history = [
    { role: 'assistant', content: '儿子，跪下', versions: ['儿子，跪下', '儿子，过来'], versionIndex: 0 },
    { role: 'user', content: '妈妈，我回来了' },
  ];
  const json = exportChatJson({
    cardName: '极致S妈妈', branchName: '分支1', history,
    summary: { text: '前情', coveredCount: 2 }, vars: { mood: '冷' },
    exportedAt: '2026-12-29T00:00:00.000Z',
  });
  assert.equal(json.format, 'yaoyao-tavern-chat');
  assert.equal(json.branchName, '分支1');
  assert.equal(json.messages[0].versions.length, 2);
  assert.equal(json.messages[1].versions, undefined);
  assert.equal(json.summary.coveredCount, 2);
  const md = exportChatMarkdown({ cardName: '极致S妈妈', branchName: '分支1', history, summary: { text: '前情' } });
  assert.match(md, /^# 极致S妈妈 · 分支1/);
  assert.match(md, /\*\*极致S妈妈\*\*\n\n儿子，跪下/);
  assert.match(md, /\*\*阿潇\*\*\n\n妈妈，我回来了/);
  assert.match(md, /前情摘要：前情/);
});
