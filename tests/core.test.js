import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  parsePreset, parseWorldBook, parseCharacterCard, parsePngCard,
  triggerWorldBook, processMacros, assemblePrompt,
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
