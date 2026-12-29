import {
  parsePreset, parseWorldBook, parseCharacterCard, parsePngCard,
  triggerWorldBook, assemblePrompt, previewPrompt,
} from './core.js';

const $ = id => document.getElementById(id);
const state = {
  cards: [],
  card: null,
  preset: null,
  world: { entries: [] },
  history: [],
  vars: {},
};

function saveHistory() {
  localStorage.setItem('yaoyao-tavern-history', JSON.stringify({
    cardName: state.card?.name, history: state.history,
  }));
}

function render() {
  const chat = $('chat');
  chat.innerHTML = '';
  for (const m of state.history) {
    const div = document.createElement('div');
    div.className = `msg ${m.role}`;
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = m.role === 'user' ? '阿潇' : state.card.name;
    const body = document.createElement('div');
    body.textContent = m.content;
    div.append(who, body);
    chat.append(div);
  }
  chat.scrollTop = chat.scrollHeight;
}

function restart() {
  state.history = state.card.firstMes
    ? [{ role: 'assistant', content: state.card.firstMes }]
    : [];
  saveHistory();
  render();
}

function buildMessages() {
  const scan = state.history.slice(-6).map(m => m.content).join('\n');
  const worldEntries = triggerWorldBook(state.world.entries, scan);
  return assemblePrompt({
    preset: state.preset,
    card: state.card,
    worldEntries,
    history: state.history,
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

$('composer').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text) return;
  $('input').value = '';
  state.history.push({ role: 'user', content: text });
  render();
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: buildMessages(), mock: $('mockToggle').checked }),
  });
  const data = await res.json();
  state.history.push({
    role: 'assistant',
    content: data.content || `出错了：${data.error || '未知错误'} ${data.detail || ''}`,
  });
  saveHistory();
  render();
});

fetch('/api/config').then(r => r.json()).then(cfg => {
  $('cfgBase').value = cfg.base_url || '';
  $('cfgModel').value = cfg.model || '';
  if (cfg.has_key) $('cfgStatus').textContent = '后端已有 key';
}).catch(() => {});

loadBuiltin();
