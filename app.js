// Cal Tracker: log calories, protein, carbs and fiber by hand or from a meal photo.
// All data lives in this browser's localStorage. Photos go to Claude only when you snap a meal.
// The Claude SDK is bundled in vendor/ and loaded only when a photo is analyzed,
// so manual logging, goals and history never depend on it.
let Anthropic = null;
async function loadSdk() {
  if (!Anthropic) Anthropic = (await import('./vendor/anthropic-sdk.js')).default;
  return Anthropic;
}

const MODEL = 'claude-opus-5-5';
const KEYS = { entries: 'ct.entries', goals: 'ct.goals', apiKey: 'ct.apiKey' };
const METRICS = [
  { k: 'cal', label: 'Calories', unit: 'kcal', color: 'var(--cal)' },
  { k: 'protein', label: 'Protein', unit: 'g', color: 'var(--protein)' },
  { k: 'carbs', label: 'Carbs', unit: 'g', color: 'var(--carbs)' },
  { k: 'fiber', label: 'Fiber', unit: 'g', color: 'var(--fiber)' },
];
const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snack'];
const DEFAULT_GOALS = { cal: 2000, protein: 120, carbs: 250, fiber: 30 };

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---------- storage ----------
const load = (k, fallback) => {
  try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; }
};
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
let entries = load(KEYS.entries, []);
let goals = { ...DEFAULT_GOALS, ...load(KEYS.goals, {}) };
const persist = () => save(KEYS.entries, entries);

// ---------- dates ----------
const iso = (d) => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
};
const today = () => iso(new Date());
const addDays = (isoDate, n) => {
  const d = new Date(isoDate + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return iso(d);
};
const prettyDay = (isoDate) => {
  if (isoDate === today()) return 'Today';
  if (isoDate === addDays(today(), -1)) return 'Yesterday';
  return new Date(isoDate + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};
let currentDay = today();

// ---------- helpers ----------
const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : 0;
};
const fmt = (n) => (Math.round(n * 10) / 10).toLocaleString();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const guessMeal = () => {
  const h = new Date().getHours();
  return h < 11 ? 'Breakfast' : h < 16 ? 'Lunch' : h < 21 ? 'Dinner' : 'Snack';
};
const totalsFor = (day) =>
  entries.filter((e) => e.date === day).reduce(
    (t, e) => { METRICS.forEach(({ k }) => (t[k] += e[k] || 0)); return t; },
    { cal: 0, protein: 0, carbs: 0, fiber: 0 }
  );
function toast(msg) {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 2400);
}

// ---------- tabs ----------
$$('.tabbar button').forEach((b) =>
  b.addEventListener('click', () => {
    $$('.tabbar button').forEach((x) => x.classList.toggle('on', x === b));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + b.dataset.view));
    if (b.dataset.view === 'history') renderHistory();
    if (b.dataset.view === 'settings') fillSettings();
  })
);

// ---------- today view ----------
function renderToday() {
  $('#day-label').textContent = prettyDay(currentDay);
  $('#next-day').disabled = currentDay >= today();
  $('#next-day').style.visibility = currentDay >= today() ? 'hidden' : 'visible';

  const t = totalsFor(currentDay);
  // One donut per macro: the arc fills toward the daily goal.
  const R = 48, C = 2 * Math.PI * R;
  $('#progress').innerHTML = METRICS.map(({ k, label, unit, color }) => {
    const goal = goals[k] || 0;
    const frac = goal ? Math.min(1, t[k] / goal) : 0;
    const over = goal && t[k] > goal;
    const left = goal - t[k];
    const pct = goal ? Math.round((t[k] / goal) * 100) : 0;
    const sub = !goal ? 'No goal set' : over ? `⚠ ${fmt(-left)} ${unit} over` : `${fmt(left)} ${unit} left`;
    return `<div class="ring" style="--c:${color}">
      <svg viewBox="0 0 120 120" role="img" aria-label="${label}: ${fmt(t[k])} of ${fmt(goal)} ${unit}, ${pct}% of goal">
        <title>${label}: ${fmt(t[k])} / ${fmt(goal)} ${unit} (${pct}%)</title>
        <circle class="track" cx="60" cy="60" r="${R}" fill="none" stroke-width="12" />
        ${frac > 0 ? `<circle class="arc" cx="60" cy="60" r="${R}" fill="none" stroke="${color}" stroke-width="12"
          stroke-linecap="round" stroke-dasharray="${(frac * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)" />` : ''}
        <text class="big" x="60" y="62" text-anchor="middle">${fmt(Math.round(t[k]))}</text>
        <text class="small" x="60" y="80" text-anchor="middle">of ${fmt(goal)} ${unit}</text>
      </svg>
      <div class="label"><i></i>${label}</div>
      <div class="sub ${over ? 'over' : ''}">${sub}</div>
    </div>`;
  }).join('');

  const dayEntries = entries.filter((e) => e.date === currentDay);
  if (!dayEntries.length) {
    $('#entries').innerHTML = `<div class="card empty muted">Nothing logged yet. Add food by hand or snap a photo of your meal.</div>`;
    return;
  }
  $('#entries').innerHTML = MEALS.map((meal) => {
    const list = dayEntries.filter((e) => e.meal === meal);
    if (!list.length) return '';
    const kcal = list.reduce((s, e) => s + e.cal, 0);
    return `<div class="meal-group"><h4>${meal} · ${fmt(kcal)} kcal</h4><div class="card" style="padding:0">
      ${list.map((e) => `<div class="entry" data-id="${e.id}">
        <div><div class="name">${e.source === 'photo' ? '📷 ' : ''}${esc(e.name)}</div>
          <div class="macros">P ${fmt(e.protein)}g · C ${fmt(e.carbs)}g · F ${fmt(e.fiber)}g fiber</div></div>
        <div class="row"><span class="kcal">${fmt(e.cal)} kcal</span>
          <span class="tools"><button data-act="edit" aria-label="Edit">✎</button><button data-act="del" aria-label="Delete">✕</button></span></div>
      </div>`).join('')}
    </div></div>`;
  }).join('');
}

$('#entries').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.closest('.entry').dataset.id;
  if (btn.dataset.act === 'del') {
    const e = entries.find((x) => x.id === id);
    if (confirm(`Delete "${e.name}"?`)) {
      entries = entries.filter((x) => x.id !== id);
      persist();
      renderToday();
    }
  } else {
    openEntryDialog(entries.find((x) => x.id === id));
  }
});
$('#prev-day').addEventListener('click', () => { currentDay = addDays(currentDay, -1); renderToday(); });
$('#next-day').addEventListener('click', () => { if (currentDay < today()) { currentDay = addDays(currentDay, 1); renderToday(); } });

// ---------- manual add / edit ----------
let editingId = null;
function openEntryDialog(entry) {
  const f = $('#entry-form');
  f.reset();
  editingId = entry?.id ?? null;
  $('#entry-title').textContent = entry ? 'Edit food' : 'Add food';
  f.name.value = entry?.name ?? '';
  f.meal.value = entry?.meal ?? guessMeal();
  f.cal.value = entry?.cal ?? '';
  f.protein.value = entry?.protein ?? 0;
  f.carbs.value = entry?.carbs ?? 0;
  f.fiber.value = entry?.fiber ?? 0;
  $('#lookup-box').hidden = !!entry;
  $('.or').hidden = !!entry;
  $('#lookup-query').value = '';
  $('#lookup-servings').value = 1;
  $('#lookup-status').textContent = '';
  $('#entry-dialog').showModal();
  (entry ? f.name : $('#lookup-query')).focus();
}
$('#open-manual').addEventListener('click', () => openEntryDialog(null));
$('#entry-form').addEventListener('submit', (ev) => {
  if (ev.submitter?.value !== 'save') return;
  const f = ev.target;
  const data = {
    name: f.name.value.trim() || 'Food',
    meal: f.meal.value,
    cal: num(f.cal.value),
    protein: num(f.protein.value),
    carbs: num(f.carbs.value),
    fiber: num(f.fiber.value),
  };
  if (editingId) {
    Object.assign(entries.find((x) => x.id === editingId), data);
  } else {
    entries.push({ id: uid(), date: currentDay, time: Date.now(), source: 'manual', ...data });
  }
  persist();
  renderToday();
});

// ---------- web lookup → Claude ----------
// Claude searches the web (or reads a pasted recipe link), then hands back its numbers
// through the report_nutrition tool, whose strict schema keeps the answer machine-readable.
const NUTRITION_TOOL = {
  name: 'report_nutrition',
  description: 'Report the nutrition you found, for the number of servings the user asked about. Call this once, at the end.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'servings', 'cal', 'protein', 'carbs', 'fiber', 'note', 'sources'],
    properties: {
      name: { type: 'string', description: 'Short food name for the log, e.g. "Chicken tikka masala (1 serving)"' },
      servings: { type: 'string', description: 'What the numbers cover, e.g. "1 serving (about 350 g)"' },
      cal: { type: 'number', description: 'kcal for the requested servings' },
      protein: { type: 'number', description: 'grams' },
      carbs: { type: 'number', description: 'grams' },
      fiber: { type: 'number', description: 'grams' },
      note: { type: 'string', description: 'One short sentence: where the numbers came from, or what is estimated. Empty string if nothing to add.' },
      sources: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'url'],
          properties: { title: { type: 'string' }, url: { type: 'string' } },
        },
      },
    },
  },
};

async function lookupNutrition(query, servings) {
  await loadSdk();
  const client = new Anthropic({ apiKey: localStorage.getItem(KEYS.apiKey), dangerouslyAllowBrowser: true });
  const isUrl = /^https?:\/\/\S+$/i.test(query.trim());
  const tools = [
    { type: 'web_search_20260318', name: 'web_search', max_uses: 4 },
    { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 3 },
    NUTRITION_TOOL,
  ];
  const messages = [{
    role: 'user',
    content:
      (isUrl
        ? `Here is a recipe link: ${query.trim()}\nRead the recipe. Use the nutrition facts it lists; if it has none, work them out from its ingredients and servings.`
        : `Find the nutrition for: ${query.trim()}\nSearch the web for a reliable source (a nutrition database, the brand or restaurant's own page, or a well-known recipe that lists nutrition facts).`) +
      `\n\nI want calories (kcal), protein (g), carbohydrates (g) and fiber (g) for ${servings} serving${servings == 1 ? '' : 's'}. ` +
      'Scale the numbers to that amount. If sources disagree, use the most typical values. ' +
      'When you are done, call report_nutrition once with the result and the pages you used. If you could not find anything useful, still call it with your best estimate and say so in note.',
  }];
  let container;
  for (let i = 0; i < 6; i++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      tools,
      messages,
      ...(container ? { container } : {}),
    });
    if (response.container?.id) container = response.container.id;
    const call = response.content.find((b) => b.type === 'tool_use' && b.name === 'report_nutrition');
    if (call) return call.input;
    if (response.stop_reason === 'pause_turn') { // server-side search loop paused; resume it
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    if (response.stop_reason === 'refusal') throw new Error("Claude couldn't look that up. Try wording it differently.");
    // Answered in text without the tool: ask once more for the structured report.
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    messages.push({ role: 'assistant', content: response.content });
    messages.push({ role: 'user', content: 'Please call report_nutrition now with those numbers.' });
    if (i >= 3) throw new Error(text || 'No nutrition info came back. Try again or enter it yourself.');
  }
  throw new Error('The lookup took too long. Try a more specific search.');
}

$('#lookup-go').addEventListener('click', async () => {
  const query = $('#lookup-query').value.trim();
  const servings = num($('#lookup-servings').value) || 1;
  const status = $('#lookup-status');
  if (!query) { $('#lookup-query').focus(); return; }
  if (!localStorage.getItem(KEYS.apiKey)) {
    status.textContent = 'Add your Anthropic API key in Settings to look foods up online.';
    return;
  }
  const btn = $('#lookup-go');
  btn.disabled = true;
  status.innerHTML = '<span class="spinner"></span>Searching the web… this can take 10–30 seconds.';
  try {
    const r = await lookupNutrition(query, servings);
    const f = $('#entry-form');
    f.name.value = r.name || query;
    f.cal.value = num(r.cal);
    f.protein.value = num(r.protein);
    f.carbs.value = num(r.carbs);
    f.fiber.value = num(r.fiber);
    const safe = (r.sources || []).filter((x) => /^https?:\/\//i.test(x.url)).slice(0, 4);
    status.innerHTML =
      `<b>Filled in for ${esc(r.servings || servings + ' serving(s)')}.</b> ${esc(r.note || '')} Check the numbers, then Save.` +
      (safe.length ? `<ul class="lookup-sources">${safe.map((x) =>
        `<li><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.url)}</a></li>`).join('')}</ul>` : '');
  } catch (err) {
    console.error(err);
    status.textContent = friendlyError(err);
  } finally {
    btn.disabled = false;
  }
});
$('#lookup-query').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('#lookup-go').click(); }
});

// ---------- photo → Claude ----------
const photoDialog = $('#photo-dialog');
const photoInput = $('#photo-input');
let photoItems = [];

$('#open-camera').addEventListener('click', () => {
  if (!localStorage.getItem(KEYS.apiKey)) {
    toast('Add your Anthropic API key in Settings first');
    $('.tabbar button[data-view="settings"]').click();
    return;
  }
  photoInput.value = '';
  photoInput.click();
});
$('#photo-retake').addEventListener('click', () => { photoInput.value = ''; photoInput.click(); });
$('#photo-cancel').addEventListener('click', () => photoDialog.close());

photoInput.addEventListener('change', async () => {
  const file = photoInput.files?.[0];
  if (!file) return;
  photoItems = [];
  renderPhotoItems();
  $('#photo-save').disabled = true;
  if (!photoDialog.open) photoDialog.showModal();
  const status = $('#photo-status');
  status.innerHTML = '<span class="spinner"></span>Analyzing your meal…';
  try {
    const { dataUrl, base64 } = await shrinkImage(file, 1024);
    const img = $('#photo-preview');
    img.src = dataUrl;
    img.hidden = false;
    const result = await analyzeMeal(base64);
    photoItems = result.items;
    status.textContent = photoItems.length
      ? (result.note ? result.note + ' ' : '') + 'These are estimates. Check and adjust the numbers before adding.'
      : result.note || "I couldn't spot any food in this photo. Try another shot, or add it by hand.";
    renderPhotoItems();
  } catch (err) {
    console.error(err);
    status.textContent = friendlyError(err);
  }
});

function friendlyError(err) {
  if (!Anthropic) return "Couldn't load the photo analyzer. Check your connection and try again.";
  if (err instanceof Anthropic.AuthenticationError) return 'Your API key was rejected. Check it in Settings.';
  if (err instanceof Anthropic.RateLimitError) return 'Too many requests right now. Wait a moment and try again.';
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check your internet connection.";
  if (err instanceof Anthropic.BadRequestError && /web.?(search|fetch)/i.test(err.message))
    return 'Web search is turned off for your Anthropic account. An admin can turn it on in the Claude Console settings. Until then, enter the numbers yourself.';
  if (err instanceof Anthropic.APIError) return `Claude returned an error (${err.status ?? '?'}): ${err.message}`;
  return err?.message || 'Something went wrong. Please try again.';
}

// Downscale to keep the upload small and fast.
function shrinkImage(file, maxSide) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', 0.85);
      resolve({ dataUrl, base64: dataUrl.split(',')[1] });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that image.")); };
    img.src = url;
  });
}

const MEAL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items', 'note'],
  properties: {
    note: { type: 'string', description: 'One short sentence on anything uncertain (hidden oils, portion size). Empty string if nothing to add.' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'portion', 'cal', 'protein', 'carbs', 'fiber'],
        properties: {
          name: { type: 'string' },
          portion: { type: 'string', description: 'Estimated amount, e.g. "1 cup (180 g)"' },
          cal: { type: 'number' },
          protein: { type: 'number' },
          carbs: { type: 'number' },
          fiber: { type: 'number' },
        },
      },
    },
  },
};

async function analyzeMeal(base64) {
  await loadSdk();
  const client = new Anthropic({
    apiKey: localStorage.getItem(KEYS.apiKey),
    dangerouslyAllowBrowser: true, // the key is the user's own and stays in their browser
  });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: MEAL_SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64 } },
        {
          type: 'text',
          text: 'This is a photo of food I am about to eat. List each distinct food or drink you can see, ' +
            'estimate the portion shown, and give its calories (kcal), protein (g), carbohydrates (g) and fiber (g) ' +
            'for that portion. Use typical nutrition values. If there is no food in the photo, return an empty items list ' +
            'and say so in note.',
        },
      ],
    }],
  });
  if (response.stop_reason === 'refusal') throw new Error("Claude couldn't analyze this photo. Try another one or add it by hand.");
  if (response.stop_reason === 'max_tokens') throw new Error('The answer was cut off. Please try again.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = JSON.parse(text);
  return {
    note: parsed.note || '',
    items: (parsed.items || []).map((it) => ({
      include: true,
      name: it.portion ? `${it.name} (${it.portion})` : it.name,
      cal: num(it.cal), protein: num(it.protein), carbs: num(it.carbs), fiber: num(it.fiber),
    })),
  };
}

function renderPhotoItems() {
  const box = $('#photo-items');
  if (!photoItems.length) { box.innerHTML = ''; $('#photo-save').disabled = true; return; }
  box.innerHTML = `<label class="muted">Meal <select id="photo-meal">${MEALS.map((m) =>
    `<option ${m === guessMeal() ? 'selected' : ''}>${m}</option>`).join('')}</select></label>` +
    photoItems.map((it, i) => `<div class="photo-item" data-i="${i}">
      <div class="head"><input type="checkbox" data-f="include" ${it.include ? 'checked' : ''} aria-label="Include" />
        <input type="text" data-f="name" value="${esc(it.name)}" /></div>
      <div class="grid4">${METRICS.map(({ k, label, unit }) =>
        `<label>${label} (${unit})<input type="number" min="0" step="0.1" inputmode="decimal" data-f="${k}" value="${it[k]}" /></label>`).join('')}</div>
    </div>`).join('');
  $('#photo-save').disabled = false;
}
$('#photo-items').addEventListener('input', (ev) => {
  const row = ev.target.closest('.photo-item');
  if (!row) return;
  const it = photoItems[+row.dataset.i];
  const f = ev.target.dataset.f;
  if (f === 'include') it.include = ev.target.checked;
  else if (f === 'name') it.name = ev.target.value;
  else it[f] = num(ev.target.value);
});
$('#photo-save').addEventListener('click', () => {
  const meal = $('#photo-meal')?.value || guessMeal();
  const chosen = photoItems.filter((it) => it.include);
  chosen.forEach((it) => entries.push({
    id: uid(), date: currentDay, time: Date.now(), source: 'photo', meal,
    name: it.name.trim() || 'Food', cal: it.cal, protein: it.protein, carbs: it.carbs, fiber: it.fiber,
  }));
  persist();
  photoDialog.close();
  renderToday();
  toast(`Added ${chosen.length} item${chosen.length === 1 ? '' : 's'}`);
});

// ---------- history ----------
let historyMetric = 'cal';
$('#history-metric').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  historyMetric = b.dataset.k;
  $$('#history-metric button').forEach((x) => x.classList.toggle('on', x === b));
  renderHistory();
});
function renderHistory() {
  const days = Array.from({ length: 7 }, (_, i) => addDays(today(), i - 6));
  const totals = days.map((d) => ({ d, ...totalsFor(d) }));
  const m = METRICS.find((x) => x.k === historyMetric);
  const goal = goals[m.k] || 0;
  const max = Math.max(goal, ...totals.map((t) => t[m.k]), 1) * 1.1;
  const chartH = 210 - 24 - 40; // card height minus padding and labels
  $('#chart').innerHTML =
    (goal ? `<div class="goal" style="bottom:${14 + 20 + (goal / max) * chartH}px"><span>goal ${fmt(goal)}</span></div>` : '') +
    totals.map((t) => `<div class="col" title="${prettyDay(t.d)}: ${fmt(t[m.k])} ${m.unit}">
      <span class="val">${t[m.k] ? fmt(t[m.k]) : ''}</span>
      <div class="b" style="height:${(t[m.k] / max) * chartH}px;background:${m.color}"></div>
      <span class="d">${new Date(t.d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
    </div>`).join('');
  const logged = totals.filter((t) => t.cal > 0);
  const avg = (k) => (logged.length ? logged.reduce((s, t) => s + t[k], 0) / logged.length : 0);
  $('#history-table').innerHTML = `<table>
    <tr><th>Day</th><th>kcal</th><th>Protein</th><th>Carbs</th><th>Fiber</th></tr>
    ${totals.slice().reverse().map((t) => `<tr><td>${prettyDay(t.d)}</td><td>${fmt(t.cal)}</td>
      <td>${fmt(t.protein)}g</td><td>${fmt(t.carbs)}g</td><td>${fmt(t.fiber)}g</td></tr>`).join('')}
    <tr><td><b>Avg (${logged.length} logged day${logged.length === 1 ? '' : 's'})</b></td><td><b>${fmt(avg('cal'))}</b></td>
      <td><b>${fmt(avg('protein'))}g</b></td><td><b>${fmt(avg('carbs'))}g</b></td><td><b>${fmt(avg('fiber'))}g</b></td></tr>
  </table>`;
}

// ---------- settings ----------
function fillSettings() {
  const f = $('#goals-form');
  METRICS.forEach(({ k }) => (f[k].value = goals[k]));
  $('#key-form').key.value = '';
  $('#key-form').key.placeholder = localStorage.getItem(KEYS.apiKey) ? 'Key saved ✓ (paste to replace)' : 'sk-ant-...';
}
$('#goals-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  METRICS.forEach(({ k }) => (goals[k] = num(ev.target[k].value)));
  save(KEYS.goals, goals);
  renderToday();
  toast('Goals saved');
});
$('#key-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const key = ev.target.key.value.trim();
  if (!key) return toast('Paste a key first');
  localStorage.setItem(KEYS.apiKey, key);
  fillSettings();
  toast('API key saved on this device');
});
$('#clear-key').addEventListener('click', () => { localStorage.removeItem(KEYS.apiKey); fillSettings(); toast('Key removed'); });
$('#export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ goals, entries }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cal-tracker-${today()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#import').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.entries)) throw new Error('bad file');
    const known = new Set(entries.map((e) => e.id));
    entries.push(...data.entries.filter((e) => e && e.id && e.date && !known.has(e.id)));
    if (data.goals) { goals = { ...goals, ...data.goals }; save(KEYS.goals, goals); }
    persist();
    renderToday();
    fillSettings();
    toast('Import complete');
  } catch {
    toast("That file isn't a Cal Tracker export");
  }
  ev.target.value = '';
});
$('#wipe').addEventListener('click', () => {
  if (confirm('Delete every logged entry? This cannot be undone.')) {
    entries = [];
    persist();
    renderToday();
    toast('All entries deleted');
  }
});

// ---------- boot ----------
renderToday();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
