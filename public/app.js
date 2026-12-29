import {
  parsePreset, parseWorldBook, parseCharacterCard, parsePngCard,
  triggerWorldBook, assemblePrompt, previewPrompt,
  exportCharacterCard, createSseParser,
  makeAssistantMessage, normalizeMessage, canReroll, appendVersion, switchVersion,
  createWorldEntry, upsertWorldEntry, removeWorldEntry, exportWorldBook,
  loadVars, saveVars, clearVars,
  parseRegexScripts, applyRegexScripts,
  planSummary, buildSummaryPrompt, loadSummary, saveSummary, clearSummary,
  parseModelList, mergeModelOptions,
} from './core.js';

const $ = id => document.getElementById(id);
const state = {
  cards: [],
  card: null,
  preset: null,
  world: { entries: [] },
  history: [],
  vars: {},
  regexScripts: [],
  summary: { text: '', coveredCount: 0 },
  models: [],
  busy: false,
};

function persistVars() {
  if (state.card) saveVars(localStorage, state.card.name, state.vars);
}

function displayContent(m) {
  if (m.role !== 'assistant' || !$('regexToggle')?.checked) return m.content;
  return applyRegexScripts(m.content, state.regexScripts);
}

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
    body.textContent = displayContent(m);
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
  state.vars = clearVars(localStorage, state.card.name);
  state.summary = clearSummary(localStorage, state.card.name);
  renderSummaryStatus();
  state.history = state.card.firstMes
    ? [makeAssistantMessage(state.card.firstMes)]
    : [];
  saveHistory();
  render();
}

function renderSummaryStatus() {
  const el = $('summaryStatus');
  if (!el) return;
  el.textContent = state.summary.text
    ? `已摘要前 ${state.summary.coveredCount} 条（${state.summary.text.length}字）`
    : '暂无摘要';
}

// Fold old history into the summary when the uncovered tail passes the
// threshold. Runs before generation; failure leaves history untouched.
async function maybeSummarize() {
  if (!$('summaryToggle')?.checked || !state.card) return;
  const threshold = Number($('summaryThreshold')?.value) || 6000;
  const plan = planSummary(state.history, {
    coveredCount: state.summary.coveredCount,
    thresholdTokens: threshold,
    keepRecent: 12,
  });
  if (!plan.needed) return;
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: buildSummaryPrompt({
        cardName: state.card.name,
        previousSummary: state.summary.text,
        messages: plan.toSummarize,
      }),
      mock: $('mockToggle').checked,
      model: currentModel(),
      stream: false,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.content) throw new Error(data.error || '摘要失败');
  state.summary = { text: data.content.trim(), coveredCount: plan.newCoveredCount };
  saveSummary(localStorage, state.card.name, state.summary);
  renderSummaryStatus();
}

function buildMessages(history = state.history) {
  const scan = history.slice(-6).map(m => m.content).join('\n');
  const worldEntries = triggerWorldBook(state.world.entries, scan);
  const summaryOn = $('summaryToggle')?.checked && state.summary.text;
  const covered = summaryOn ? Math.min(state.summary.coveredCount, history.length) : 0;
  const assembled = assemblePrompt({
    preset: state.preset,
    card: state.card,
    worldEntries,
    history: history.slice(covered),
    summary: summaryOn ? state.summary.text : '',
    innerVoice: $('innerToggle').checked,
    narration: $('narrationToggle').checked,
    wordBand: $('wordBand').value || null,
    saoLevel: Number($('saoLevel').value),
    vars: state.vars,
  });
  persistVars();
  return assembled.messages;
}

async function loadBuiltin() {
  for (const path of ['/examples/cards/s-mama.json', '/examples/cards/m-mama.json']) {
    const json = await (await fetch(path)).json();
    state.cards.push(parseCharacterCard(json));
  }
  const worldJson = await (await fetch('/examples/worldbook.json')).json();
  state.world = parseWorldBook(worldJson);
  renderWorldEditor();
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
  state.vars = loadVars(localStorage, state.card.name);
  state.summary = loadSummary(localStorage, state.card.name);
  renderSummaryStatus();
  loadRegexScripts();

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
  state.vars = loadVars(localStorage, state.card.name);
  state.summary = loadSummary(localStorage, state.card.name);
  renderSummaryStatus();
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
  renderWorldEditor();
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
  if (card.characterBook) { state.world = card.characterBook; renderWorldEditor(); }
  state.vars = loadVars(localStorage, state.card.name);
  state.summary = loadSummary(localStorage, state.card.name);
  renderSummaryStatus();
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
  renderModelOptions();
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
    body: JSON.stringify({ messages, mock: $('mockToggle').checked, model: currentModel(), stream: true }),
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
  await maybeSummarize().catch(() => {});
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

$('input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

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
    await maybeSummarize().catch(() => {});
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

// ---------- World book editor ----------
function refreshPreviewIfOpen() {
  const pre = $('preview');
  if (pre && !pre.hidden) pre.textContent = previewPrompt(buildMessages());
}

function renderWorldEditor() {
  const box = $('worldEditor');
  if (!box) return;
  box.innerHTML = '';
  state.world.entries.forEach(entry => {
    const wrap = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = entry.name || '条目';
    wrap.append(legend);
    const field = (labelText, input) => {
      const label = document.createElement('label');
      label.append(document.createTextNode(labelText), input);
      wrap.append(label);
      return input;
    };
    const text = (value, apply) => {
      const input = document.createElement('input');
      input.value = value;
      input.addEventListener('change', () => { apply(input.value); refreshPreviewIfOpen(); });
      return input;
    };
    const check = (labelText, value, apply) => {
      const input = document.createElement('input');
      input.type = 'checkbox'; input.checked = !!value;
      input.addEventListener('change', () => { apply(input.checked); refreshPreviewIfOpen(); });
      const label = document.createElement('label');
      label.className = 'row';
      label.append(input, document.createTextNode(labelText));
      wrap.append(label);
    };
    const patch = changes => {
      state.world.entries = upsertWorldEntry(state.world.entries, { ...entry, ...changes });
      Object.assign(entry, changes);
    };
    field('名称', text(entry.name, v => { patch({ name: v }); legend.textContent = v; }));
    field('主键（逗号分隔）', text(entry.keys.join(','), v => patch({ keys: v.split(',').map(x => x.trim()).filter(Boolean) })));
    field('次级键（逗号分隔）', text(entry.secondaryKeys.join(','), v => patch({ secondaryKeys: v.split(',').map(x => x.trim()).filter(Boolean) })));
    const content = document.createElement('textarea');
    content.rows = 3; content.value = entry.content;
    content.addEventListener('change', () => { patch({ content: content.value }); refreshPreviewIfOpen(); });
    field('内容', content);
    const order = document.createElement('input');
    order.type = 'number'; order.value = entry.order;
    order.addEventListener('change', () => { patch({ order: Number(order.value) || 100 }); refreshPreviewIfOpen(); });
    field('顺序 order', order);
    check('常驻 constant', entry.constant, v => patch({ constant: v }));
    check('次级键过滤 selective', entry.selective, v => patch({ selective: v }));
    check('启用', entry.enabled, v => patch({ enabled: v }));
    const del = document.createElement('button');
    del.type = 'button'; del.textContent = '删除条目';
    del.addEventListener('click', () => {
      state.world.entries = removeWorldEntry(state.world.entries, entry.id);
      renderWorldEditor();
      refreshPreviewIfOpen();
    });
    wrap.append(del);
    box.append(wrap);
  });
}

$('worldAddBtn')?.addEventListener('click', () => {
  state.world.entries = upsertWorldEntry(state.world.entries, createWorldEntry());
  renderWorldEditor();
  refreshPreviewIfOpen();
});

function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

$('exportWorldBtn')?.addEventListener('click', () => {
  downloadJson(`${state.world.name || 'worldbook'}.json`, exportWorldBook(state.world));
});

// ---------- Regex scripts ----------
function persistRegexScripts() {
  try {
    localStorage.setItem('yaoyao-tavern-regex', JSON.stringify({
      scripts: state.regexScripts,
      enabled: $('regexToggle').checked,
    }));
  } catch { /* non-fatal */ }
}

function loadRegexScripts() {
  try {
    const saved = JSON.parse(localStorage.getItem('yaoyao-tavern-regex') || 'null');
    if (saved?.scripts) {
      state.regexScripts = parseRegexScripts(saved.scripts.map(s => ({
        id: s.id, scriptName: s.name, findRegex: s.findRegex,
        replaceString: s.replaceString, placement: s.placement, disabled: s.disabled,
      })));
      $('regexToggle').checked = saved.enabled !== false;
    }
  } catch { /* fresh */ }
  renderRegexList();
}

function renderRegexList() {
  const box = $('regexList');
  if (!box) return;
  box.innerHTML = '';
  if (!state.regexScripts.length) {
    box.textContent = '暂无正则脚本。只应用 placement 含 2（AI 输出）的脚本，其余档位导入后忽略。';
    return;
  }
  state.regexScripts.forEach(script => {
    const label = document.createElement('label');
    label.className = 'row';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = !script.disabled;
    cb.addEventListener('change', () => {
      script.disabled = !cb.checked;
      persistRegexScripts();
      render();
    });
    const applies = script.placement.includes(2) ? 'AI输出' : `placement=${script.placement.join(',')}（忽略）`;
    label.append(cb, document.createTextNode(`${script.name}（${applies}）`));
    box.append(label);
  });
}

$('regexFile')?.addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  state.regexScripts = parseRegexScripts(await readJsonFile(file));
  persistRegexScripts();
  renderRegexList();
  render();
  alert(`正则脚本导入完成：${state.regexScripts.length} 条（只应用 AI 输出档）`);
});
$('regexToggle')?.addEventListener('change', () => { persistRegexScripts(); render(); });


// ---------- Multi-model switching ----------
function currentModel() {
  return $('modelSelect')?.value || $('cfgModel')?.value.trim() || '';
}

function renderModelOptions() {
  const sel = $('modelSelect');
  if (!sel) return;
  const current = currentModel();
  const options = mergeModelOptions(state.models, $('cfgModel').value, current);
  sel.innerHTML = '';
  for (const id of options) {
    const opt = document.createElement('option');
    opt.value = id; opt.textContent = id;
    sel.append(opt);
  }
  if (current && options.includes(current)) sel.value = current;
}

// Switching takes effect immediately: next request carries body.model, and
// the choice is also persisted to backend config in the background.
async function applyModel(model) {
  if (!model) return;
  $('cfgModel').value = model;
  renderModelOptions();
  $('modelSelect').value = model;
  $('modelStatus').textContent = `当前模型：${model}`;
  fetch('/api/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  }).catch(() => {});
}

$('modelSelect')?.addEventListener('change', e => applyModel(e.target.value));
$('cfgModel')?.addEventListener('change', e => applyModel(e.target.value.trim()));

$('fetchModelsBtn')?.addEventListener('click', async () => {
  $('modelStatus').textContent = '拉取中…';
  try {
    const res = await fetch('/api/models');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ? `${data.error} ${data.detail || ''}` : `请求失败 ${res.status}`);
    state.models = parseModelList({ data: (data.models || []).map(id => ({ id })) });
    renderModelOptions();
    $('modelStatus').textContent = data.mock
      ? '后端未配置 key/base_url，先保存配置再拉取；也可手动填模型'
      : `拉到 ${state.models.length} 个模型，切换即时生效`;
  } catch (err) {
    $('modelStatus').textContent = `拉取失败：${err.message}（可手动填模型）`;
  }
});

$('summaryToggle')?.addEventListener('change', renderSummaryStatus);

fetch('/api/config').then(r => r.json()).then(cfg => {
  $('cfgBase').value = cfg.base_url || '';
  $('cfgModel').value = cfg.model || '';
  renderModelOptions();
  if (cfg.model) $('modelStatus').textContent = `当前模型：${cfg.model}`;
  if (cfg.has_key) $('cfgStatus').textContent = '后端已有 key';
}).catch(() => {});

loadBuiltin();
