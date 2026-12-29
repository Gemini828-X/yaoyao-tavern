// Yaoyao Tavern core: parsing, world-book triggering, macros, prompt assembly.
// Zero dependencies. Runs in the browser and in Node (tests import this file).

export function estimateTokens(text) {
  // Rough mixed CJK/ASCII estimate, only used for budget trimming.
  return Math.ceil(String(text || '').length / 2);
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v.split(',').map(s => s.trim()).filter(Boolean);
  return [];
}

// ---------- Preset (SillyTavern-style) ----------
export function parsePreset(json) {
  if (!json || typeof json !== 'object') throw new Error('preset must be a JSON object');
  const prompts = Array.isArray(json.prompts) ? json.prompts : [];
  const enabledIds = new Set();
  const orderIds = [];
  for (const group of json.prompt_order || []) {
    for (const entry of group.order || []) {
      orderIds.push(entry.identifier);
      if (entry.enabled) enabledIds.add(entry.identifier);
    }
  }
  const byId = new Map(prompts.map(p => [p.identifier, p]));
  const ordered = [];
  const seen = new Set();
  for (const id of orderIds) {
    if (byId.has(id) && !seen.has(id)) { ordered.push(byId.get(id)); seen.add(id); }
  }
  for (const p of prompts) if (!seen.has(p.identifier)) ordered.push(p);
  const entries = ordered.map(p => ({
    identifier: p.identifier,
    name: p.name || p.identifier || '(unnamed)',
    role: p.role || 'system',
    content: p.content || '',
    marker: !!p.marker,
    enabled: enabledIds.size ? enabledIds.has(p.identifier) : p.enabled !== false,
    injectionDepth: p.injection_depth ?? null,
  }));
  const params = {};
  for (const k of ['temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'openai_max_context', 'openai_max_tokens']) {
    if (json[k] !== undefined) params[k] = json[k];
  }
  return { entries, params };
}

// ---------- World book ----------
export function parseWorldBook(json) {
  if (!json || typeof json !== 'object') throw new Error('world book must be a JSON object');
  let raw = [];
  if (Array.isArray(json.entries)) raw = json.entries;
  else if (json.entries && typeof json.entries === 'object') raw = Object.values(json.entries);
  else if (Array.isArray(json)) raw = json;
  const entries = raw.map((e, i) => ({
    id: e.id ?? e.uid ?? i,
    name: e.name || e.comment || `entry-${i}`,
    keys: asArray(e.keys ?? e.key),
    secondaryKeys: asArray(e.secondary_keys ?? e.keysecondary),
    selective: !!e.selective,
    constant: !!e.constant,
    content: e.content || '',
    order: typeof e.order === 'number' ? e.order : 100,
    enabled: e.enabled !== false && !e.disable,
    probability: typeof e.probability === 'number' ? e.probability : 100,
  }));
  return { name: json.name || 'worldbook', entries };
}

function keyHit(key, text) {
  if (!key) return false;
  // /regex/flags form
  const m = /^\/(.+)\/([a-z]*)$/.exec(key);
  if (m) {
    try { return new RegExp(m[1], m[2]).test(text); } catch { return false; }
  }
  return text.toLowerCase().includes(key.toLowerCase());
}

export function triggerWorldBook(entries, scanText, { budgetTokens = 2000, random = Math.random } = {}) {
  const text = String(scanText || '');
  const hit = [];
  for (const e of entries || []) {
    if (!e.enabled || !e.content) continue;
    let ok = e.constant;
    if (!ok && e.keys.length) ok = e.keys.some(k => keyHit(k, text));
    if (ok && e.selective && e.secondaryKeys.length) {
      ok = e.secondaryKeys.some(k => keyHit(k, text));
    }
    if (ok && e.probability < 100 && random() * 100 >= e.probability) ok = false;
    if (ok) hit.push(e);
  }
  // Higher order = higher priority when trimming to budget.
  const byPriority = [...hit].sort((a, b) => b.order - a.order);
  const kept = [];
  let used = 0;
  for (const e of byPriority) {
    const cost = estimateTokens(e.content);
    if (kept.length && used + cost > budgetTokens) continue;
    kept.push(e);
    used += cost;
  }
  // Assembly order: ascending order value.
  return kept.sort((a, b) => a.order - b.order);
}

// ---------- Character card ----------
export function parseCharacterCard(json) {
  if (!json || typeof json !== 'object') throw new Error('card must be a JSON object');
  const d = json.data && typeof json.data === 'object' ? json.data : json;
  const book = d.character_book ? parseWorldBook(d.character_book) : null;
  return {
    name: d.name || 'Unnamed',
    description: d.description || '',
    personality: d.personality || '',
    scenario: d.scenario || '',
    firstMes: d.first_mes || '',
    alternateGreetings: asArray(d.alternate_greetings),
    mesExample: d.mes_example || '',
    systemPrompt: d.system_prompt || '',
    postHistoryInstructions: d.post_history_instructions || '',
    creatorNotes: d.creator_notes || '',
    tags: asArray(d.tags),
    characterBook: book,
    spec: json.spec || 'v1',
  };
}

function base64ToText(b64) {
  const bin = typeof Buffer !== 'undefined'
    ? Buffer.from(b64, 'base64')
    : Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bin);
}

// Parse a PNG character card: tEXt chunks named "chara" (V2) or "ccv3" (V3).
export function parsePngCard(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buf.length < 8 || sig.some((b, i) => buf[i] !== b)) throw new Error('not a PNG file');
  const chunks = {};
  let off = 8;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  while (off + 12 <= buf.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(...buf.slice(off + 4, off + 8));
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 'tEXt' || type === 'iTXt') {
      const zero = data.indexOf(0);
      if (zero > 0) {
        const keyword = new TextDecoder('latin1').decode(data.slice(0, zero));
        chunks[keyword] = new TextDecoder('latin1').decode(data.slice(zero + 1));
      }
    }
    if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = chunks.ccv3 || chunks.chara;
  if (!raw) throw new Error('PNG has no chara/ccv3 card chunk');
  let json;
  try { json = JSON.parse(base64ToText(raw.trim())); }
  catch { json = JSON.parse(raw); }
  return parseCharacterCard(json);
}

// ---------- Macros & variables ----------
export function processMacros(text, ctx = {}) {
  const vars = ctx.vars || (ctx.vars = {});
  let out = String(text || '');
  out = out.replace(/\{\{setvar::([^:}]+)::([\s\S]*?)\}\}/g, (_, name, value) => {
    vars[name.trim()] = value;
    return '';
  });
  out = out.replace(/\{\{getvar::([^}]+)\}\}/g, (_, name) => vars[name.trim()] ?? '');
  out = out.replace(/\{\{char\}\}/gi, ctx.charName || 'Character');
  out = out.replace(/\{\{user\}\}/gi, ctx.userName || 'User');
  out = out.replace(/\{\{random::([^}]+)\}\}/g, (_, opts) => {
    const list = opts.split(',').map(s => s.trim()).filter(Boolean);
    return list.length ? list[Math.floor((ctx.random || Math.random)() * list.length)] : '';
  });
  return out;
}

// ---------- Prompt assembly ----------
const SAO_LEVELS = {
  1: '骚档一档（勾）：眼神和半句话撩人，不直说。',
  2: '骚档二档（骚）：直白说想要，主动贴近。',
  3: '骚档三档（骚到底）：端庄全丢，主动求、主动送；称呼和谁占上风不变。',
};

export function assemblePrompt({
  preset = null,
  card,
  worldEntries = [],
  history = [],
  userName = '阿潇',
  historyLimit = 40,
  innerVoice = false,
  narration = false,
  wordBand = null,
  saoLevel = 0,
  vars = {},
  summary = '',
} = {}) {
  if (!card) throw new Error('card is required');
  const ctx = { charName: card.name, userName, vars };
  const systemParts = [];
  const segments = []; // {label, text} for token breakdown in preview
  const seg = (label, text) => { if (text && String(text).trim()) segments.push({ label, text: String(text) }); };

  if (preset) {
    for (const e of preset.entries) {
      if (!e.enabled || e.marker || !e.content.trim()) continue;
      const t = processMacros(e.content, ctx).trim();
      systemParts.push(t); seg('预设', t);
    }
  }
  if (card.systemPrompt) { const t = processMacros(card.systemPrompt, ctx).trim(); systemParts.push(t); seg('角色卡', t); }
  const cardParts = [
    card.description && `【角色】${card.description}`,
    card.personality && `【性格】${card.personality}`,
    card.scenario && `【场景】${card.scenario}`,
  ].filter(Boolean).map(s => processMacros(s, ctx));
  if (cardParts.length) { const t = cardParts.join('\n'); systemParts.push(t); seg('角色卡', t); }

  if (worldEntries.length) {
    const t = '【世界书】\n' + worldEntries.map(e => processMacros(e.content, ctx).trim()).join('\n');
    systemParts.push(t); seg('世界书', t);
  }
  if (card.mesExample) {
    const t = '【示例对话，只学语气骨架，禁止原句照抄】\n' + processMacros(card.mesExample, ctx).trim();
    systemParts.push(t); seg('示例', t);
  }

  const messages = [];
  if (systemParts.length) messages.push({ role: 'system', content: systemParts.join('\n\n') });
  if (summary && String(summary).trim()) {
    const t = `【前情摘要】${processMacros(String(summary).trim(), ctx)}`;
    messages.push({ role: 'system', content: t }); seg('摘要', t);
  }
  for (const m of history.slice(-historyLimit)) {
    const t = processMacros(m.content, ctx);
    messages.push({ role: m.role, content: t }); seg('历史', t);
  }

  const post = [];
  if (card.postHistoryInstructions) post.push(processMacros(card.postHistoryInstructions, ctx).trim());
  if (innerVoice) post.push('内心话开启：每条回复带一句她的内心想法，用*斜体*标出，与对白分开。');
  if (narration) post.push('旁白开启：动作与场景用第三人称旁白单独成段，对白与旁白分开。');
  if (!innerVoice && !narration) post.push('纯对话：只写她说出口的话，不写旁白和心理描写。');
  if (wordBand) post.push(`字数控制：每条回复${wordBand}字，一句一个意思，超了自己砍。`);
  if (SAO_LEVELS[saoLevel]) post.push(SAO_LEVELS[saoLevel]);
  post.push('后置自检：叫对人了吗？谁占上风对吗？状态四问——现在在哪、他什么姿势离我多远、碰到哪一步了、上一句刚发生了什么；从上一句末尾状态接着走，一次只推一步，他跳步就拉回当前步。结尾不发句号。');
  const postText = post.join('\n');
  messages.push({ role: 'system', content: postText }); seg('后置指令', postText);

  return { messages, vars, breakdown: tokenBreakdown(segments) };
}

export function previewPrompt(messages) {
  return messages.map(m => `--- ${m.role} ---\n${m.content}`).join('\n\n');
}

// ---------- Character card export (SillyTavern V2 / chara) ----------
export function exportCharacterCard(card) {
  if (!card) throw new Error('card is required');
  const data = {
    name: card.name || 'Unnamed',
    description: card.description || '',
    personality: card.personality || '',
    scenario: card.scenario || '',
    first_mes: card.firstMes || '',
    mes_example: card.mesExample || '',
    creator_notes: card.creatorNotes || '',
    system_prompt: card.systemPrompt || '',
    post_history_instructions: card.postHistoryInstructions || '',
    alternate_greetings: asArray(card.alternateGreetings),
    tags: asArray(card.tags),
    creator: card.creator || '',
    character_version: card.characterVersion || '',
    extensions: card.extensions || {},
  };
  if (card.characterBook?.entries?.length) {
    data.character_book = {
      name: card.characterBook.name || 'worldbook',
      entries: card.characterBook.entries.map((e, i) => ({
        id: e.id ?? i,
        keys: asArray(e.keys),
        secondary_keys: asArray(e.secondaryKeys),
        comment: e.name || `entry-${i}`,
        content: e.content || '',
        constant: !!e.constant,
        selective: !!e.selective,
        insertion_order: typeof e.order === 'number' ? e.order : 100,
        order: typeof e.order === 'number' ? e.order : 100,
        enabled: e.enabled !== false,
        position: 'before_char',
        extensions: {},
      })),
      extensions: {},
    };
  }
  return { spec: 'chara_card_v2', spec_version: '2.0', data };
}

// ---------- SSE streaming (OpenAI-compatible delta chunks) ----------
// Feed raw text chunks (may split mid-line / mid-JSON); onDelta(text) per token piece.
export function createSseParser(onDelta) {
  let buffer = '';
  let done = false;
  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') { done = true; return; }
    if (!payload) return;
    let json;
    try { json = JSON.parse(payload); } catch { return; }
    const delta = json?.choices?.[0]?.delta?.content
      ?? json?.choices?.[0]?.message?.content
      ?? json?.choices?.[0]?.text
      ?? '';
    if (delta) onDelta(delta);
  }
  return {
    feed(chunk) {
      buffer += String(chunk || '');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    },
    finish() {
      if (buffer) { handleLine(buffer); buffer = ''; }
      return done;
    },
    get done() { return done; },
  };
}

export function chunkText(text, size = 4) {
  const chars = [...String(text || '')];
  const out = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out.length ? out : [''];
}

// ---------- Reroll: versions on the last assistant message ----------
export function makeAssistantMessage(content) {
  return { role: 'assistant', content, versions: [content], versionIndex: 0 };
}

export function normalizeMessage(m) {
  if (m?.role === 'assistant' && !Array.isArray(m.versions)) {
    return { ...m, versions: [m.content], versionIndex: 0 };
  }
  return m;
}

export function canReroll(history) {
  if (!Array.isArray(history) || history.length < 2) return false;
  const last = history[history.length - 1];
  return last?.role === 'assistant' && history.some(m => m.role === 'user');
}

// Append a freshly generated version and make it current. Returns the message.
export function appendVersion(msg, content) {
  const m = normalizeMessage(msg);
  m.versions.push(content);
  m.versionIndex = m.versions.length - 1;
  m.content = content;
  return m;
}

// Move within existing versions (dir -1/+1), clamped at both ends.
export function switchVersion(msg, dir) {
  const m = normalizeMessage(msg);
  const next = Math.min(m.versions.length - 1, Math.max(0, m.versionIndex + dir));
  m.versionIndex = next;
  m.content = m.versions[next];
  return m;
}

// ---------- World book editor ops + SillyTavern export ----------
let worldEntrySeq = 0;
export function createWorldEntry(partial = {}) {
  return {
    id: partial.id ?? `entry-${Date.now()}-${worldEntrySeq++}`,
    name: partial.name || '新条目',
    keys: asArray(partial.keys),
    secondaryKeys: asArray(partial.secondaryKeys),
    selective: !!partial.selective,
    constant: !!partial.constant,
    content: partial.content || '',
    order: typeof partial.order === 'number' ? partial.order : 100,
    enabled: partial.enabled !== false,
    probability: typeof partial.probability === 'number' ? partial.probability : 100,
  };
}

// Insert or replace by id; returns a new array (editor state stays immutable-ish).
export function upsertWorldEntry(entries, entry) {
  const list = [...(entries || [])];
  const idx = list.findIndex(e => String(e.id) === String(entry.id));
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.push(entry);
  return list;
}

export function removeWorldEntry(entries, id) {
  return (entries || []).filter(e => String(e.id) !== String(id));
}

// SillyTavern world-info format: entries keyed by uid, key/keysecondary arrays,
// disable flag instead of enabled. parseWorldBook reads this back losslessly
// for the fields the editor exposes.
export function exportWorldBook(world) {
  const entries = {};
  (world?.entries || []).forEach((e, i) => {
    entries[i] = {
      uid: i,
      key: asArray(e.keys),
      keysecondary: asArray(e.secondaryKeys),
      comment: e.name || `entry-${i}`,
      content: e.content || '',
      constant: !!e.constant,
      selective: !!e.selective,
      order: typeof e.order === 'number' ? e.order : 100,
      disable: e.enabled === false,
      probability: typeof e.probability === 'number' ? e.probability : 100,
      position: 0,
      depth: 4,
      extensions: {},
    };
  });
  return { name: world?.name || 'worldbook', entries, extensions: {} };
}

// ---------- Variable persistence (per character card / chat) ----------
// storage is any localStorage-shaped object, injected for tests.
export function varsStorageKey(cardName) {
  return `yaoyao-tavern-vars:${cardName || 'default'}`;
}

export function loadVars(storage, cardName) {
  try {
    const raw = storage?.getItem(varsStorageKey(cardName));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

export function saveVars(storage, cardName, vars) {
  try { storage?.setItem(varsStorageKey(cardName), JSON.stringify(vars || {})); } catch { /* quota etc: non-fatal */ }
}

export function clearVars(storage, cardName) {
  try { storage?.removeItem(varsStorageKey(cardName)); } catch { /* non-fatal */ }
  return {};
}

// ---------- Regex scripts (SillyTavern minimal compat) ----------
// ST placement: 1 = user input, 2 = AI output. We only apply placement 2;
// other placements are kept on import but never applied (noted in the UI).
export const REGEX_PLACEMENT_AI_OUTPUT = 2;

export function parseRegexScripts(json) {
  let raw = [];
  if (Array.isArray(json)) raw = json;
  else if (Array.isArray(json?.scripts)) raw = json.scripts;
  else if (json && typeof json === 'object' && json.findRegex) raw = [json];
  else throw new Error('regex scripts must be an array or {scripts:[...]}');
  return raw.filter(s => s && typeof s === 'object').map((s, i) => ({
    id: s.id ?? `regex-${i}`,
    name: s.scriptName || s.name || `regex-${i}`,
    findRegex: String(s.findRegex || ''),
    replaceString: String(s.replaceString ?? ''),
    placement: Array.isArray(s.placement) ? s.placement.map(Number) : [REGEX_PLACEMENT_AI_OUTPUT],
    disabled: !!s.disabled,
  }));
}

function compileFindRegex(findRegex) {
  const m = /^\/(.+)\/([a-z]*)$/s.exec(findRegex);
  if (m) {
    const flags = m[2].includes('g') ? m[2] : m[2] + 'g';
    return new RegExp(m[1], flags);
  }
  return new RegExp(findRegex, 'g');
}

// Apply enabled AI-output scripts in order. Invalid patterns are skipped,
// never thrown into rendering. replaceString supports $1..$n, $& and {{match}}.
export function applyRegexScripts(text, scripts, placement = REGEX_PLACEMENT_AI_OUTPUT) {
  let out = String(text ?? '');
  for (const s of scripts || []) {
    if (!s || s.disabled || !s.findRegex) continue;
    if (!Array.isArray(s.placement) || !s.placement.includes(placement)) continue;
    let re;
    try { re = compileFindRegex(s.findRegex); } catch { continue; }
    const replacement = String(s.replaceString ?? '').replace(/\{\{match\}\}/gi, '$$&');
    out = out.replace(re, replacement);
  }
  return out;
}

// ---------- Context summary (old history -> summary in assembly) ----------
// coveredCount = how many leading history messages the summary already covers.
// planSummary decides whether the uncovered tail is over threshold and which
// slice to fold into the summary next, always keeping the recent tail verbatim.
export function historyTokens(history) {
  return (history || []).reduce((n, m) => n + estimateTokens(m?.content || ''), 0);
}

export function planSummary(history, {
  coveredCount = 0,
  thresholdTokens = 6000,
  keepRecent = 12,
} = {}) {
  const list = history || [];
  const covered = Math.min(Math.max(0, coveredCount), list.length);
  const uncovered = list.slice(covered);
  const tokens = historyTokens(uncovered);
  const foldCount = Math.max(0, uncovered.length - keepRecent);
  return {
    needed: tokens > thresholdTokens && foldCount > 0,
    tokens,
    coveredCount: covered,
    toSummarize: uncovered.slice(0, foldCount),
    newCoveredCount: covered + foldCount,
    keep: uncovered.slice(foldCount),
  };
}

export function buildSummaryPrompt({ cardName = '她', userName = '阿潇', previousSummary = '', messages = [] } = {}) {
  const lines = (messages || [])
    .map(m => `${m.role === 'user' ? userName : cardName}：${m.content}`)
    .join('\n');
  const prev = previousSummary?.trim()
    ? `已有前情摘要：\n${previousSummary.trim()}\n\n`
    : '';
  return [{
    role: 'system',
    content: '你是剧情摘要员。把下面的对话压成一段前情摘要，只记事实：发生了什么、现在在哪、姿势和距离、碰到哪一步、情绪和约定、称呼与谁占上风。不要续写剧情，不要加新情节，不要点评。300字以内。',
  }, {
    role: 'user',
    content: `${prev}需要并入摘要的对话：\n${lines}\n\n输出更新后的完整前情摘要一段。`,
  }];
}

export function summaryStorageKey(cardName) {
  return `yaoyao-tavern-summary:${cardName || 'default'}`;
}

export function loadSummary(storage, cardName) {
  try {
    const raw = storage?.getItem(summaryStorageKey(cardName));
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed.text === 'string') {
      return { text: parsed.text, coveredCount: Math.max(0, Number(parsed.coveredCount) || 0) };
    }
  } catch { /* corrupt -> fresh */ }
  return { text: '', coveredCount: 0 };
}

export function saveSummary(storage, cardName, summary) {
  try {
    storage?.setItem(summaryStorageKey(cardName), JSON.stringify({
      text: summary?.text || '',
      coveredCount: Math.max(0, Number(summary?.coveredCount) || 0),
    }));
  } catch { /* non-fatal */ }
}

export function clearSummary(storage, cardName) {
  try { storage?.removeItem(summaryStorageKey(cardName)); } catch { /* non-fatal */ }
  return { text: '', coveredCount: 0 };
}

// ---------- Model list (multi-model switching) ----------
// Accepts OpenAI-style {data:[{id}]}, plain arrays of strings/objects.
export function parseModelList(json) {
  const raw = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
  const ids = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item : item?.id;
    if (id && !ids.includes(String(id))) ids.push(String(id));
  }
  return ids;
}

// Fetched list + manual entry + current selection, deduped, current kept
// even if the provider no longer lists it.
export function mergeModelOptions(fetched = [], manual = '', current = '') {
  const out = [];
  for (const id of [...(fetched || []), manual, current]) {
    const v = String(id || '').trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

// ---------- History branches (fork at any message) ----------
// A branch: {id, name, cardName, history, summary, vars, parentId, forkIndex, createdAt}
let branchSeq = 0;
export function createBranch({ name = '主线', cardName = '', history = [], summary = null, vars = {}, parentId = null, forkIndex = null } = {}) {
  return {
    id: `branch-${Date.now()}-${branchSeq++}`,
    name, cardName,
    history: structuredClone(history),
    summary: summary ? { ...summary } : { text: '', coveredCount: 0 },
    vars: { ...vars },
    parentId, forkIndex,
    createdAt: Date.now(),
  };
}

// Fork a new branch from source branch, keeping messages up to index inclusive.
export function forkBranch(branches, sourceId, index, name) {
  const list = [...(branches || [])];
  const source = list.find(b => b.id === sourceId);
  if (!source) throw new Error('source branch not found');
  const at = Math.min(Math.max(0, index), source.history.length - 1);
  const branch = createBranch({
    name: name || `分支${list.length}（自${source.name}第${at + 1}条）`,
    cardName: source.cardName,
    history: source.history.slice(0, at + 1),
    summary: {
      text: source.summary?.text || '',
      coveredCount: Math.min(source.summary?.coveredCount || 0, at + 1),
    },
    vars: source.vars,
    parentId: source.id,
    forkIndex: at,
  });
  return { branches: [...list, branch], branch };
}

// Delete a branch; the last remaining branch cannot be deleted.
// Returns {branches, activeId} with active fixed up if it was deleted.
export function deleteBranch(branches, id, activeId) {
  const list = branches || [];
  if (list.length <= 1) return { branches: list, activeId, deleted: false };
  const next = list.filter(b => b.id !== id);
  if (next.length === list.length) return { branches: list, activeId, deleted: false };
  return {
    branches: next,
    activeId: activeId === id ? next[0].id : activeId,
    deleted: true,
  };
}

export function branchesStorageKey(cardName) {
  return `yaoyao-tavern-branches:${cardName || 'default'}`;
}

export function loadBranches(storage, cardName) {
  try {
    const raw = storage?.getItem(branchesStorageKey(cardName));
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.branches) && parsed.branches.length) {
      const branches = parsed.branches.filter(b => b && Array.isArray(b.history));
      if (branches.length) {
        const activeId = branches.some(b => b.id === parsed.activeId) ? parsed.activeId : branches[0].id;
        return { branches, activeId };
      }
    }
  } catch { /* corrupt -> fresh */ }
  return null;
}

export function saveBranches(storage, cardName, branches, activeId) {
  try {
    storage?.setItem(branchesStorageKey(cardName), JSON.stringify({ branches, activeId }));
  } catch { /* quota: non-fatal */ }
}

// ---------- Character card editor ----------
export const CARD_EDITABLE_FIELDS = ['name', 'description', 'personality', 'firstMes', 'systemPrompt', 'postHistoryInstructions'];

// Apply editor patch; only editable fields, strings trimmed for name.
// Returns a new card object (original untouched).
export function updateCard(card, patch = {}) {
  const next = { ...card };
  for (const field of CARD_EDITABLE_FIELDS) {
    if (patch[field] !== undefined) next[field] = String(patch[field] ?? '');
  }
  next.name = next.name.trim() || card.name || 'Unnamed';
  return next;
}

// ---------- Preset editor + SillyTavern export ----------
export function movePresetEntry(entries, index, dir) {
  const list = [...(entries || [])];
  const target = index + (dir < 0 ? -1 : 1);
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list;
  [list[index], list[target]] = [list[target], list[index]];
  return list;
}

export function updatePresetEntry(entries, index, patch = {}) {
  const list = [...(entries || [])];
  if (index < 0 || index >= list.length) return list;
  const next = { ...list[index] };
  if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
  if (patch.content !== undefined) next.content = String(patch.content ?? '');
  if (patch.name !== undefined) next.name = String(patch.name ?? '') || next.name;
  list[index] = next;
  return list;
}

// SillyTavern preset format; parsePreset(exportPreset(p)) round-trips
// entry order, enabled flags and content.
export function exportPreset(preset) {
  const entries = preset?.entries || [];
  return {
    ...(preset?.params || {}),
    prompts: entries.map(e => ({
      identifier: e.identifier,
      name: e.name,
      role: e.role || 'system',
      content: e.content || '',
      marker: !!e.marker,
      injection_depth: e.injectionDepth ?? 4,
    })),
    prompt_order: [{
      character_id: 100000,
      order: entries.map(e => ({ identifier: e.identifier, enabled: e.enabled !== false })),
    }],
  };
}

// ---------- Token breakdown (preview) ----------
// segments: [{label, text}] -> merged per label with tokens + percent.
export function tokenBreakdown(segments) {
  const byLabel = new Map();
  for (const s of segments || []) {
    const tokens = estimateTokens(s?.text || '');
    if (!tokens) continue;
    byLabel.set(s.label, (byLabel.get(s.label) || 0) + tokens);
  }
  const parts = [...byLabel.entries()].map(([label, tokens]) => ({ label, tokens }));
  const total = parts.reduce((n, p) => n + p.tokens, 0);
  for (const p of parts) p.percent = total ? Math.round((p.tokens / total) * 1000) / 10 : 0;
  return { total, parts };
}

export function formatTokenBreakdown(breakdown) {
  if (!breakdown?.total) return '估算 token：0';
  const parts = breakdown.parts.map(p => `${p.label} ${p.tokens}（${p.percent}%）`).join(' · ');
  return `估算 token 合计 ${breakdown.total}：${parts}`;
}

// ---------- Drag-drop import detection ----------
// Returns 'preset' | 'worldbook' | 'card' | 'regex' | 'png-card' | null.
export function detectImportKind(json, filename = '') {
  if (/\.png$/i.test(filename)) return 'png-card';
  if (!json || typeof json !== 'object') return null;
  if (Array.isArray(json)) {
    if (json.some(x => x && typeof x === 'object' && 'findRegex' in x)) return 'regex';
    if (json.some(x => x && typeof x === 'object' && ('key' in x || 'keys' in x) && 'content' in x)) return 'worldbook';
    return null;
  }
  if (Array.isArray(json.scripts) && json.scripts.some(x => x && 'findRegex' in x)) return 'regex';
  if (json.findRegex) return 'regex';
  if (Array.isArray(json.prompts) && json.prompts.some(p => p && p.identifier)) return 'preset';
  const d = json.data && typeof json.data === 'object' ? json.data : null;
  if (/chara_card/.test(json.spec || '') || (d && (d.name || d.first_mes))) return 'card';
  const entries = json.entries;
  const entryList = Array.isArray(entries) ? entries
    : (entries && typeof entries === 'object' ? Object.values(entries) : null);
  if (entryList && entryList.some(e => e && typeof e === 'object' && 'content' in e
      && ('key' in e || 'keys' in e || 'keysecondary' in e || 'constant' in e))) return 'worldbook';
  if (json.name && ('first_mes' in json || 'description' in json || 'personality' in json
      || 'mes_example' in json || 'system_prompt' in json)) return 'card';
  if (entryList) return 'worldbook';
  return null;
}

// ---------- Quick replies ----------
export const DEFAULT_QUICK_REPLIES = [
  { id: 'qr-continue', label: '继续', text: '继续', mode: 'send' },
  { id: 'qr-sao', label: '骚到底', text: '骚到底', mode: 'send' },
  { id: 'qr-restart', label: '重新开场', text: '重新开场，刚才的不算，按你的开场白从头来', mode: 'send' },
  { id: 'qr-tired', label: '累了想睡', text: '我累了，想睡了', mode: 'fill' },
];

let quickReplySeq = 0;
export function normalizeQuickReplies(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(x => x && typeof x === 'object' && String(x.text ?? '').trim())
    .map((x, i) => ({
      id: String(x.id || `qr-${i}`),
      label: String(x.label || x.text).trim().slice(0, 24) || '按钮',
      text: String(x.text),
      mode: x.mode === 'fill' ? 'fill' : 'send',
    }));
}

export function createQuickReply(partial = {}) {
  return normalizeQuickReplies([{
    id: partial.id || `qr-${Date.now()}-${quickReplySeq++}`,
    label: partial.label || '新按钮',
    text: partial.text || '新常用句',
    mode: partial.mode,
  }])[0];
}

export function upsertQuickReply(list, item) {
  const items = normalizeQuickReplies(list);
  const next = normalizeQuickReplies([item])[0];
  if (!next) return items;
  const idx = items.findIndex(x => x.id === next.id);
  if (idx >= 0) items[idx] = next; else items.push(next);
  return items;
}

export function removeQuickReply(list, id) {
  return normalizeQuickReplies(list).filter(x => x.id !== id);
}

export const QUICK_REPLIES_KEY = 'yaoyao-tavern-quick-replies';
export function loadQuickReplies(storage) {
  try {
    const raw = storage?.getItem(QUICK_REPLIES_KEY);
    if (raw) return normalizeQuickReplies(JSON.parse(raw));
  } catch { /* corrupt -> defaults */ }
  return normalizeQuickReplies(DEFAULT_QUICK_REPLIES);
}

export function saveQuickReplies(storage, list) {
  const items = normalizeQuickReplies(list);
  try { storage?.setItem(QUICK_REPLIES_KEY, JSON.stringify(items)); } catch { /* non-fatal */ }
  return items;
}

// ---------- Chat export (current branch) ----------
export function exportChatJson({ cardName = '', branchName = '主线', history = [], summary = null, vars = {}, exportedAt = null } = {}) {
  return {
    format: 'yaoyao-tavern-chat',
    version: 1,
    cardName, branchName,
    exportedAt: exportedAt || new Date().toISOString(),
    summary: summary?.text ? { text: summary.text, coveredCount: summary.coveredCount || 0 } : null,
    vars: { ...(vars || {}) },
    messages: (history || []).map(m => {
      const out = { role: m.role, content: m.content };
      if (Array.isArray(m.versions) && m.versions.length > 1) {
        out.versions = [...m.versions];
        out.versionIndex = m.versionIndex || 0;
      }
      return out;
    }),
  };
}

export function exportChatMarkdown({ cardName = '她', branchName = '主线', userName = '阿潇', history = [], summary = null } = {}) {
  const lines = [`# ${cardName} · ${branchName}`, ''];
  if (summary?.text) lines.push('> 前情摘要：' + summary.text.replace(/\n/g, ' '), '');
  for (const m of history || []) {
    lines.push(`**${m.role === 'user' ? userName : cardName}**`, '', String(m.content ?? ''), '');
  }
  return lines.join('\n').trimEnd() + '\n';
}
