import {
  parsePreset, parseWorldBook, parseCharacterCard, parsePngCard,
  triggerWorldBook, assemblePrompt, previewPrompt,
  exportCharacterCard, createSseParser,
  makeAssistantMessage, normalizeMessage, canReroll, appendVersion, switchVersion,
} from './core.js';

const $ = id => document.getElementById(id);
const state = {
  cards: [],
  card: null,
  preset: null,
  world: { entries: [] },
  history: [],
  vars: {},
  busy: false,
};

function saveHistory() {
  localStorage.setItem('yaoyao-tavern-history', JSON.stringify({
    cardName: state.card?.name, history: state.history,
  }));
}

function render() {
  const chat = $('chat');
  chat.innerHTML = '';
  state.history = state.history.map(normalizeMessage);
  state.history.forEach((m, i) => {
    const div = document.createElement('div');
    div.className = `msg ${m.role}`;
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = m.role === 'user' ? '阿潇' : state.card.name;
    const body = document.createElement('div');
    body.textContent = m.content;
    div.append(who, body);
    // Reroll + version switch only on the last assistant message.
    if (i === state.history.length - 1 && canReroll(state.history)) {
      const bar = document.createElement('div');
      bar.className = 'msg-actions';
      if (m.versions.length > 1) {
        const prev = document.createElement('button');
        prev.type = 'button'; prev.textContent = '‹';
        prev.disabled = state.busy || m.versionIndex === 0;
        prev.addEventListener('click', () => { switchVersion(m, -1); saveHistory(); render(); });
        const label = document.createElement('span');
        label.textContent = `${m.versionIndex + 1}/${m.versions.length}`;
        const next = document.createElement('button');
        next.type = 'button'; next.textContent = '›';
        next.disabled = state.busy || m.versionIndex === m.versions.length - 1;
        next.addEventListener('click', () => { switchVersion(m, 1); saveHistory(); render(); });
        bar.append(prev, label, next);
      }
      const reroll = document.createElement('button');
      reroll.type = 'button'; reroll.textContent = '重新生成';
      reroll.disabled = state.busy;
      reroll.addEventListener('click', rerollLast);
      bar.append(reroll);
      div.append(bar);
    }
    chat.append(div);
  });
  chat.scrollTop = chat.scrollHeight;
}

function restart() {
  state.history = state.card.firstMes
    ? [makeAssistantMessage(state.card.firstMes)]
    : [];
  saveHistory();
  render();
}

function buildMessages(history = state.history) {
  const scan = history.slice(-6).map(m => m.content).join('\n');
  const worldEntries = triggerWorldBook(state.world.entries, scan);
  return assemblePrompt({
    preset: state.preset,
    card: state.card,
    worldEntries,
    history,
    innerVoice: $('innerToggle').checked,
    narration: $('narrationToggle').checked,
    wordBand: $('wordBand').value || null,
    saoLevel: Number($('saoLevel').value),
    vars: state.vars,
  }).messages;
}

async function loadBuiltin() {
  for (const path of ['/examples/cards/s-mama.json', '/examples/cards/m-mama.json']) {
    const json = await (await fetch(path)).json();
    state.cards.push(parseCharacterCard(json));
  }
  const worldJson = await (await fetch('/examples/worldbook.json')).json();
  state.world = parseWorldBook(worldJson);
  const presetJson = await (await fetch('/examples/preset.json')).json();
  state.preset = parsePreset(presetJson);
  renderPresetEntries();

  const sel = $('cardSelect');
  sel.innerHTML = '';
  state.cards.forEach((c, i) => {
    const opt = document.createElement('option');
    opt.value = i; opt.textContent = c.name;
    sel.append(opt);
  });
  state.card = state.cards[0];

  try {
    const saved = JSON.parse(localStorage.getItem('yaoyao-tavern-history') || 'null');
    if (saved?.history?.length && saved.cardName === state.card.name) {
      state.history = saved.history;
      render();
      return;
    }
  } catch { /* fresh start */ }
  restart();
}

function renderPresetEntries() {
  const box = $('presetEntries');
  box.innerHTML = '<h3>预设条目</h3>';
  if (!state.preset) return;
  state.preset.entries.forEach((e, i) => {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = e.enabled;
    cb.addEventListener('change', () => { state.preset.entries[i].enabled = cb.checked; });
    label.append(cb, document.createTextNode(`${e.name}（${e.content.length}字）`));
    box.append(label);
  });
}

async function readJsonFile(file) {
  return JSON.parse(await file.text());
}

$('cardSelect').addEventListener('change', e => {
  state.card = state.cards[Number(e.target.value)];
  restart();
});
$('restartBtn').addEventListener('click', restart);
$('settingsBtn').addEventListener('click', () => { $('settings').hidden = !$('settings').hidden; });

$('presetFile').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  state.preset = parsePreset(await readJsonFile(file));
  renderPresetEntries();
  alert(`预设导入完成：${state.preset.entries.length} 条`);
});
$('worldFile').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  state.world = parseWorldBook(await readJsonFile(file));
  alert(`世界书导入完成：${state.world.entries.length} 条`);
});
$('cardFile').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  const card = file.name.toLowerCase().endsWith('.png')
    ? parsePngCard(new Uint8Array(await file.arrayBuffer()))
    : parseCharacterCard(await readJsonFile(file));
  state.cards.push(card);
  const opt = document.createElement('option');
  opt.value = state.cards.length - 1; opt.textContent = card.name;
  $('cardSelect').append(opt);
  $('cardSelect').value = opt.value;
  state.card = card;
  if (card.characterBook) state.world = card.characterBook;
  restart();
});

$('cfgSave').addEventListener('click', async () => {
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      base_url: $('cfgBase').value,
      api_key: $('cfgKey').value,
      model: $('cfgModel').value,
    }),
  });
  const data = await res.json();
  $('cfgStatus').textContent = data.ok ? '已保存' : '保存失败';
  $('cfgKey').value = '';
});

$('previewBtn').addEventListener('click', () => {
  const pre = $('preview');
  pre.hidden = !pre.hidden;
  if (!pre.hidden) pre.textContent = previewPrompt(buildMessages());
});

// Stream one reply; onDelta receives each text piece as it arrives.
async function streamChat(messages, onDelta) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages, mock: $('mockToggle').checked, stream: true }),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ? `${data.error} ${data.detail || ''}` : `请求失败 ${res.status}`);
  }
  if ((res.headers.get('content-type') || '').includes('application/json')) {
    const data = await res.json();
    if (data.content) onDelta(data.content);
    return;
  }
  const parser = createSseParser(onDelta);
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.feed(decoder.decode(value, { stream: true }));
  }
  parser.feed(decoder.decode());
  parser.finish();
}

async function generateInto(msg, messages) {
  state.busy = true;
  render();
  try {
    await streamChat(messages, piece => {
      msg.content += piece;
      msg.versions[msg.versionIndex] = msg.content;
      render();
    });
    if (!msg.content) msg.content = msg.versions[msg.versionIndex] = '（空回复）';
  } finally {
    state.busy = false;
    saveHistory();
    render();
  }
}

async function rerollLast() {
  if (state.busy || !canReroll(state.history)) return;
  const last = state.history[state.history.length - 1];
  const messages = buildMessages(state.history.slice(0, -1));
  appendVersion(last, '');
  try {
    await generateInto(last, messages);
  } catch (err) {
    // Drop the failed version, restore the previous one.
    last.versions.pop();
    switchVersion(last, 0);
    last.versionIndex = last.versions.length - 1;
    last.content = last.versions[last.versionIndex];
    saveHistory();
    render();
    alert(`重新生成失败：${err.message}`);
  }
}

$('composer').addEventListener('submit', async e => {
  e.preventDefault();
  if (state.busy) return;
  const text = $('input').value.trim();
  if (!text) return;
  $('input').value = '';
  state.history.push({ role: 'user', content: text });
  const reply = makeAssistantMessage('');
  state.history.push(reply);
  render();
  try {
    await generateInto(reply, buildMessages(state.history.slice(0, -1)));
  } catch (err) {
    reply.content = reply.versions[0] = `出错了：${err.message}`;
    saveHistory();
    render();
  }
});

$('exportCardBtn')?.addEventListener('click', () => {
  const json = JSON.stringify(exportCharacterCard(state.card), null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.card.name}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

fetch('/api/config').then(r => r.json()).then(cfg => {
  $('cfgBase').value = cfg.base_url || '';
  $('cfgModel').value = cfg.model || '';
  if (cfg.has_key) $('cfgStatus').textContent = '后端已有 key';
}).catch(() => {});

loadBuiltin();
