// Verses tab: memorize verses with a short daily practice.
// Everything lives in its own "memorize" store (database version 3), so Sunday
// notes, journal entries and everything else are never touched.
//
// A verse record:
// { id, ref, text, saying, meaning, list: 'studying' | 'next' | 'known', order,
//   practiceCount, rightDays: ['YYYY-MM-DD'], lastPracticed,
//   knownAt, reviewStep, reviewDue, createdAt, updatedAt }

const STORE = 'memorize';
const STUDY_MIN = 3, STUDY_MAX = 5, DAYS_TO_KNOW = 3;
const REVIEW_GAPS = [7, 14, 28, 56];   // days until each review of a known verse

let H;   // helpers handed over by app.js
export function initVerses(helpers) { H = helpers; }

/* ---------- storage ---------- */

const allV = () => H.db.all(STORE);
const byList = (all, name) => all.filter(v => v.list === name).sort((a, b) => (a.order || 0) - (b.order || 0));
const maxOrder = all => all.reduce((m, v) => Math.max(m, v.order || 0), 0);

// Always re-read before saving, so two screens never overwrite each other's changes.
async function patch(id, changes) {
  const cur = await H.db.get(STORE, id);
  if (!cur) return null;
  const next = { ...cur, ...changes, updatedAt: Date.now() };
  await H.db.put(STORE, next);
  return next;
}

// Keep at least 3 verses in Studying while Up next has some.
async function fillStudying() {
  const all = await allV();
  const st = byList(all, 'studying'), nx = byList(all, 'next');
  let o = maxOrder(all);
  while (st.length < STUDY_MIN && nx.length) {
    const v = nx.shift();
    st.push(await patch(v.id, { list: 'studying', order: ++o }));
  }
}

// One verse leaves Studying for Known: the next one moves up.
async function promoteOne() {
  const all = await allV();
  const st = byList(all, 'studying'), nx = byList(all, 'next');
  if (st.length < STUDY_MAX && nx.length) await patch(nx[0].id, { list: 'studying', order: maxOrder(all) + 1 });
  await fillStudying();
}

async function makeKnown(id) {
  const t = H.todayId();
  await patch(id, { list: 'known', knownAt: t, reviewStep: 0, reviewDue: H.addDays(t, REVIEW_GAPS[0]) });
  await promoteOne();
}

async function backToStudying(id) {
  const all = await allV();
  const st = byList(all, 'studying');
  if (st.length < STUDY_MAX) await patch(id, { list: 'studying', order: maxOrder(all) + 1, rightDays: [] });
  else await patch(id, { list: 'next', order: Math.min(0, ...all.map(v => v.order || 0)) - 1, rightDays: [] });
}

/* ---------- words ---------- */

// Split into words and the spaces/dashes between them, so the text can be rebuilt.
const tokens = text => (String(text).match(/[^\s\-–—]+|[\s\-–—]+/g) || [])
  .map(t => ({ t, w: norm(t) }));
// Lowercase, no punctuation: "Lord," "lord" and "LORD" all match.
const norm = s => s.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}']/gu, '').replace(/^'+|'+$/g, '');
const wordsOf = text => tokens(text).filter(x => x.w).map(x => x.w);

// Which verse words were said, in order (longest common subsequence).
function matchWords(target, said) {
  const n = target.length, m = said.length;
  const d = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      d[i][j] = target[i] === said[j] ? d[i + 1][j + 1] + 1 : Math.max(d[i + 1][j], d[i][j + 1]);
  const got = new Array(n).fill(false);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (target[i] === said[j]) { got[i] = true; i++; j++; }
    else if (d[i + 1][j] >= d[i][j + 1]) i++;
    else j++;
  }
  return got;
}

// Same hidden words every time for a given practice number (so it doesn't jump around).
function hiddenSet(v) {
  const idx = tokens(v.text).map((x, i) => x.w ? i : -1).filter(i => i >= 0);
  const frac = Math.min(0.25 + 0.15 * (v.practiceCount || 0), 0.9);
  const k = Math.max(1, Math.round(idx.length * frac));
  let seed = 0;
  for (const c of v.id + ':' + (v.practiceCount || 0)) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return new Set(idx.slice(0, k));
}

/* ---------- pasting from YouVersion ----------
   A YouVersion copy looks like:  "verse text"  /  John 3:16 NIV  /  https://bible.com/...  */

function splitPaste(raw) {
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^https?:\/\//i.test(l) && !/bible\.com/i.test(l));
  let ref = '';
  const rest = [];
  for (const l of lines) {
    const r = H.findRefs(l)[0];
    // A line that is just a reference (plus a version like NIV) is the reference.
    if (!ref && r && r.start === 0 && l.slice(r.end).trim().length <= 12 && /^[\s(]*[A-Z]{0,8}[)\s]*$/.test(l.slice(r.end))) {
      ref = l.slice(0, r.end).trim();
      continue;
    }
    rest.push(l);
  }
  const text = rest.join(' ').replace(/\s+/g, ' ').replace(/^["“”]+|["“”]+$/g, '').trim();
  return { ref, text };
}

const parsedRef = v => H.findRefs(v.ref || '').find(r => r.valid) || null;
const label = v => { const r = parsedRef(v); return r ? r.label : (v.ref || 'Verse'); };

/* ---------- the page ---------- */

let app;

export async function renderVerses(el) {
  app = el;
  await fillStudying();
  const all = await allV();
  const st = byList(all, 'studying'), nx = byList(all, 'next');
  const kn = byList(all, 'known').sort((a, b) => (a.reviewDue || '').localeCompare(b.reviewDue || ''));
  const t = H.todayId();
  const esc = H.esc;

  const row = (v, sub) => `<li><a href="#/verses" data-open="${esc(v.id)}">
      <b>${esc(label(v))}</b>
      <div class="li-snippet">${esc(v.text.slice(0, 90))}${v.text.length > 90 ? '…' : ''}</div>
      ${sub ? `<div class="v-sub">${sub}</div>` : ''}</a></li>`;
  const dots = v => {
    const n = Math.min((v.rightDays || []).length, DAYS_TO_KNOW);
    return `<span class="dots" aria-label="${n} of ${DAYS_TO_KNOW} days right">${'●'.repeat(n)}${'○'.repeat(DAYS_TO_KNOW - n)}</span> days right from memory`;
  };

  app.innerHTML = `
    <h1 class="page-title">Verses</h1>
    <p class="sub">A short practice each day. Get a verse right from memory on ${DAYS_TO_KNOW} different days and it moves to Known.</p>
    <div id="practice"></div>
    <button class="btn primary wide" type="button" id="add">Add a verse</button>

    <h2 class="section">Studying <span class="count">${st.length} of ${STUDY_MAX}</span></h2>
    ${st.length ? `<ul class="note-list vlist">${st.map(v => row(v, dots(v))).join('')}</ul>` : '<p class="empty small">Add a verse to start.</p>'}

    <h2 class="section next">Up next <span class="count">${nx.length}</span></h2>
    ${nx.length ? `<ul class="note-list vlist">${nx.map(v => row(v)).join('')}</ul>` : '<p class="empty small">Nothing waiting. New verses go here once Studying has 3.</p>'}

    <h2 class="section known">Known <span class="count">${kn.length}</span></h2>
    ${kn.length ? `<ul class="note-list vlist">${kn.map(v => row(v, v.reviewDue <= t ? 'Review today' : `Next review ${esc(H.fmtShort(v.reviewDue))}`)).join('')}</ul>` : '<p class="empty small">Memorized verses land here and come back for review now and then.</p>'}
  `;

  app.querySelector('#add').onclick = () => openAdd();
  app.querySelectorAll('[data-open]').forEach(a => a.onclick = e => { e.preventDefault(); openVerse(a.dataset.open); });
  await drawPractice(app.querySelector('#practice'), all);
}

/* ---------- daily practice ---------- */

async function todaysPick(all) {
  const t = H.todayId();
  const st = byList(all, 'studying');
  const s = await H.db.get('settings', 'versesDaily');
  // Done today stays done, even if that verse just moved to Known.
  if (s && s.date === t && s.done && all.some(v => v.id === s.verseId)) return { v: all.find(v => v.id === s.verseId), done: true };
  if (s && s.date === t && st.some(v => v.id === s.verseId)) return { v: st.find(v => v.id === s.verseId), done: !!s.done };
  if (!st.length) return null;
  // The one practiced longest ago (never practiced comes first).
  const v = [...st].sort((a, b) => (a.lastPracticed || '').localeCompare(b.lastPracticed || '') || (a.order || 0) - (b.order || 0))[0];
  await H.db.put('settings', { id: 'versesDaily', date: t, verseId: v.id, done: false, updatedAt: Date.now() });
  return { v, done: false };
}

async function drawPractice(box, all) {
  const t = H.todayId();
  const pick = await todaysPick(all);
  const due = byList(all, 'known').filter(v => v.reviewDue && v.reviewDue <= t).sort((a, b) => a.reviewDue.localeCompare(b.reviewDue));
  const esc = H.esc;
  let html = '';
  if (pick && !pick.done) {
    html += `<div class="practice"><div class="p-kicker">Today's practice</div>
      <div class="p-ref">${esc(label(pick.v))}</div>
      <p class="prompt">Read it, fill the blanks, then say or type it from memory. About 2 minutes.</p>
      <button class="btn primary wide" type="button" data-start="${esc(pick.v.id)}">Start</button></div>`;
  } else if (pick) {
    html += `<div class="practice done"><div class="p-kicker">Today's practice</div>
      <p>Done for today: <b>${esc(label(pick.v))}</b>.</p>
      <button class="link-btn" type="button" data-start="${esc(pick.v.id)}">Practice it again</button></div>`;
  }
  if (due.length) {
    html += `<div class="practice review"><div class="p-kicker">Review a known verse</div>
      <div class="p-ref">${esc(label(due[0]))}</div>
      <p class="prompt">From memory only. ${due.length > 1 ? `${due.length} are due.` : ''}</p>
      <button class="btn wide" type="button" data-review="${esc(due[0].id)}">Review</button></div>`;
  }
  box.innerHTML = html;
  box.querySelectorAll('[data-start]').forEach(b => b.onclick = () => startPractice(b.dataset.start, 'daily'));
  box.querySelectorAll('[data-review]').forEach(b => b.onclick = () => startPractice(b.dataset.review, 'review'));
}

// mode: 'daily' (steps 1-3), 'review' (step 3 only)
async function startPractice(id, mode) {
  const v = await H.db.get(STORE, id);
  if (!v) return;
  const box = app.querySelector('#practice');
  box.scrollIntoView({ block: 'start' });
  if (mode === 'review') return stepMemory(box, v, mode);
  stepRead(box, v, mode);
}

const stepHead = (n, title, v) => `
  <div class="p-steps">${[1, 2, 3].map(i => `<span class="${i === n ? 'on' : i < n ? 'past' : ''}">${i}</span>`).join('')}<em>${title}</em></div>
  <div class="p-ref">${H.esc(label(v))}</div>`;

function stepRead(box, v, mode) {
  box.innerHTML = `<div class="practice">${stepHead(1, 'Read it', v)}
    <p class="v-text">${H.esc(v.text)}</p>
    <div class="row"><button class="btn" type="button" data-x>Stop</button><button class="btn primary" type="button" data-next>Fill the blanks</button></div></div>`;
  box.querySelector('[data-x]').onclick = () => renderVerses(app);
  box.querySelector('[data-next]').onclick = () => stepBlanks(box, v, mode);
}

function stepBlanks(box, v, mode) {
  const hide = hiddenSet(v);
  const toks = tokens(v.text);
  box.innerHTML = `<div class="practice">${stepHead(2, 'Fill the blanks', v)}
    <p class="prompt">Say each hidden word in your head, then tap to check. ${hide.size} of ${toks.filter(x => x.w).length} words hidden.</p>
    <p class="v-text">${toks.map((x, i) => hide.has(i)
      ? `<button class="blank" type="button" style="width:${Math.max(2, x.t.length) * 0.62}em" aria-label="Hidden word">${H.esc(x.t)}</button>`
      : H.esc(x.t)).join('')}</p>
    <div class="row"><button class="btn" type="button" data-back>Back</button><button class="btn primary" type="button" data-next>From memory</button></div></div>`;
  box.querySelectorAll('.blank').forEach(b => b.onclick = () => b.classList.add('shown'));
  box.querySelector('[data-back]').onclick = () => stepRead(box, v, mode);
  box.querySelector('[data-next]').onclick = async () => {
    // Each time through the blanks counts, so next time a few more are hidden.
    const nv = await patch(v.id, { practiceCount: (v.practiceCount || 0) + 1 });
    stepMemory(box, nv || v, mode);
  };
}

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function stepMemory(box, v, mode) {
  const review = mode === 'review';
  box.innerHTML = `<div class="practice${review ? ' review' : ''}">${review ? `<div class="p-kicker">Review</div><div class="p-ref">${H.esc(label(v))}</div>` : stepHead(3, 'From memory', v)}
    <p class="prompt">Nothing showing. ${SR ? 'Tap Speak and say it out loud, or type it.' : 'Type it (or use the keyboard mic).'} Capitals and punctuation don't count.</p>
    <textarea class="niv-in said" rows="5" placeholder="Say or type the verse"></textarea>
    <div class="row">${SR ? '<button class="btn" type="button" data-mic>Speak</button>' : ''}<button class="btn primary" type="button" data-check>Check</button></div>
    <p class="msg" data-msg></p>
    <div data-result></div></div>`;
  const ta = box.querySelector('.said'), msg = box.querySelector('[data-msg]');
  ta.addEventListener('input', () => H.autosize(ta));

  let rec = null;
  const micBtn = box.querySelector('[data-mic]');
  const stopMic = () => { if (rec) { try { rec.stop(); } catch {} } };
  if (micBtn) micBtn.onclick = () => {
    if (rec) return stopMic();
    const base = ta.value.trim();
    rec = new SR();
    rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true;
    rec.onresult = e => {
      let s = '';
      for (const r of e.results) s += r[0].transcript + ' ';
      ta.value = (base ? base + ' ' : '') + s.trim();
      H.autosize(ta);
    };
    rec.onerror = e => {
      msg.textContent = e.error === 'not-allowed' || e.error === 'service-not-allowed'
        ? 'The mic is blocked. Allow it in Settings, or type it instead.'
        : e.error === 'network' ? "Speaking needs internet. You can type it instead." : '';
    };
    rec.onend = () => { rec = null; micBtn.textContent = 'Speak'; micBtn.classList.remove('live'); };
    try {
      rec.start();
      micBtn.textContent = 'Stop'; micBtn.classList.add('live'); msg.textContent = 'Listening…';
    } catch { rec = null; msg.textContent = "The mic didn't start. You can type it instead."; }
  };

  box.querySelector('[data-check]').onclick = async () => {
    stopMic();
    msg.textContent = '';
    if (!wordsOf(ta.value).length) { msg.textContent = 'Say or type the verse first.'; return; }
    await showResult(box, v, mode, ta.value);
  };
}

async function showResult(box, v, mode, said) {
  const t = H.todayId();
  const toks = tokens(v.text);
  const target = toks.filter(x => x.w).map(x => x.w);
  const got = matchWords(target, wordsOf(said));
  const n = got.filter(Boolean).length, all = n === target.length;
  let k = 0;
  const shown = toks.map(x => x.w ? `<span class="${got[k++] ? 'got' : 'miss'}">${H.esc(x.t)}</span>` : H.esc(x.t)).join('');

  let note = '', buttons = '';
  if (mode === 'review') {
    if (all) {
      const step = Math.min((v.reviewStep || 0) + 1, REVIEW_GAPS.length - 1);
      const due = H.addDays(t, REVIEW_GAPS[step]);
      await patch(v.id, { reviewStep: step, reviewDue: due, lastReviewed: t });
      note = `Still known. Next review ${H.esc(H.fmtShort(due))}.`;
      buttons = '<button class="btn primary wide" type="button" data-done>Done</button>';
    } else {
      note = 'A few slipped. Try again, or move it back to Studying to practice it daily.';
      buttons = '<div class="row"><button class="btn" type="button" data-demote>Back to Studying</button><button class="btn primary" type="button" data-again>Try again</button></div>';
    }
  } else {
    const days = new Set(v.rightDays || []);
    if (all) days.add(t);
    const nv = await patch(v.id, { lastPracticed: t, rightDays: [...days].sort() });
    const s = await H.db.get('settings', 'versesDaily');
    if (s && s.verseId === v.id && s.date === t) await H.db.put('settings', { ...s, done: true, updatedAt: Date.now() });
    if (all && days.size >= DAYS_TO_KNOW && nv.list === 'studying') {
      await makeKnown(v.id);
      note = `All of it, on ${DAYS_TO_KNOW} different days. It moved to Known and comes back for review in ${REVIEW_GAPS[0]} days.`;
    } else if (all) {
      note = `Every word. That's ${days.size} of ${DAYS_TO_KNOW} days.${days.size < DAYS_TO_KNOW ? ' Come back another day.' : ''}`;
    } else {
      note = `Close. Today still counts as practice. Get every word on ${DAYS_TO_KNOW} different days to move it to Known.`;
    }
    buttons = `<div class="row">${all ? '' : '<button class="btn" type="button" data-again>Try again</button>'}<button class="btn primary" type="button" data-done>Done</button></div>`;
  }

  box.querySelector('[data-result]').innerHTML = `
    <div class="score"><b>${n}</b> of ${target.length} words</div>
    <p class="v-text result">${shown}</p>
    <p class="legend"><span class="got">got it</span> <span class="miss">missed</span></p>
    <p>${note}</p>${buttons}`;
  const r = box.querySelector('[data-result]');
  r.querySelector('[data-done]')?.addEventListener('click', () => renderVerses(app));
  r.querySelector('[data-again]')?.addEventListener('click', async () => stepMemory(box, (await H.db.get(STORE, v.id)) || v, mode));
  r.querySelector('[data-demote]')?.addEventListener('click', async () => { await backToStudying(v.id); renderVerses(app); });
  r.scrollIntoView({ block: 'nearest' });
}

/* ---------- add a verse ---------- */

function openAdd() {
  const body = H.showSheet('Add a verse', `
    <p class="prompt">In YouVersion, tap the verse, then Copy. Paste it here. The reference is pulled out for you.</p>
    <label class="sh-label" for="v-text">Verse</label>
    <textarea class="niv-in" id="v-text" rows="5" placeholder="Paste the verse"></textarea>
    <label class="sh-label" for="v-ref">Reference</label>
    <input class="niv-in" id="v-ref" placeholder="John 3:16" autocomplete="off">
    <p class="msg" data-msg></p>
    <button class="btn primary wide" type="button" data-save>Save verse</button>`);
  const ta = body.querySelector('#v-text'), ref = body.querySelector('#v-ref'), msg = body.querySelector('[data-msg]');
  const tidy = () => {
    const p = splitPaste(ta.value);
    if (p.ref && !ref.value.trim()) ref.value = p.ref;
    if (p.ref) ta.value = p.text;
    H.autosize(ta);
  };
  ta.addEventListener('paste', () => setTimeout(tidy, 0));
  ta.addEventListener('blur', tidy);
  body.querySelector('[data-save]').onclick = async () => {
    tidy();
    const text = ta.value.replace(/\s+/g, ' ').trim(), r = ref.value.trim();
    if (!text || !r) { msg.textContent = !text ? 'Paste the verse text.' : 'Add the reference, like John 3:16.'; return; }
    const all = await allV();
    const st = byList(all, 'studying');
    const now = Date.now();
    await H.db.put(STORE, {
      id: H.uid(), ref: r, text, saying: '', meaning: '',
      list: st.length < STUDY_MIN ? 'studying' : 'next', order: maxOrder(all) + 1,
      practiceCount: 0, rightDays: [], createdAt: now, updatedAt: now,
    });
    H.closeSheet();
    renderVerses(app);
  };
  setTimeout(() => ta.focus(), 50);
}

/* ---------- one verse ---------- */

async function openVerse(id) {
  const v = await H.db.get(STORE, id);
  if (!v) return;
  const esc = H.esc, t = H.todayId();
  const all = await allV();
  const nSt = byList(all, 'studying').length;
  const where = { studying: 'Studying', next: 'Up next', known: 'Known' }[v.list];
  const status = v.list === 'studying' ? `${Math.min((v.rightDays || []).length, DAYS_TO_KNOW)} of ${DAYS_TO_KNOW} days right from memory`
    : v.list === 'known' ? `since ${esc(H.fmtShort(v.knownAt || t))} · next review ${esc(H.fmtShort(v.reviewDue || t))}` : '';

  const actions = [];
  if (v.list === 'studying') actions.push(['practice', 'Practice now', 'primary'], ['known', 'I know it now'], ['later', 'Move to Up next']);
  if (v.list === 'next') { if (nSt < STUDY_MAX) actions.push(['study', 'Study now', 'primary']); actions.push(['top', 'Move to top of Up next']); }
  if (v.list === 'known') actions.push(['review', 'Review now', 'primary'], ['restudy', 'Study it again']);

  const body = H.showSheet(label(v), `
    <p class="v-sub">${where}${status ? ' · ' + status : ''}</p>
    <p class="v-text">${esc(v.text)}</p>
    <p><button class="link-btn muted" type="button" data-edit>Edit verse</button></p>
    <div data-editbox hidden>
      <input class="niv-in" data-eref value="${esc(v.ref)}" autocomplete="off">
      <textarea class="niv-in" data-etext rows="4">${esc(v.text)}</textarea>
      <button class="btn small" type="button" data-esave>Save</button>
    </div>

    <label class="sh-label" for="v-say">What it's saying</label>
    <textarea class="niv-in" id="v-say" rows="3" placeholder="In my own words">${esc(v.saying || '')}</textarea>
    <label class="sh-label" for="v-mean">What it means for me this week</label>
    <textarea class="niv-in" id="v-mean" rows="3">${esc(v.meaning || '')}</textarea>

    <div class="v-actions">${actions.map(([k, l, c]) => `<button class="btn ${c || ''}" type="button" data-act="${k}">${l}</button>`).join('')}</div>

    <h3 class="sh-label">Where it came up</h3>
    <div data-seen><p class="prompt">Looking…</p></div>

    <button class="btn quiet wide" type="button" data-del>Delete this verse</button>`);

  // Reflections save as you type.
  for (const [sel, key] of [['#v-say', 'saying'], ['#v-mean', 'meaning']]) {
    const ta = body.querySelector(sel);
    H.autosize(ta);
    const saver = H.makeSaver(() => patch(id, { [key]: ta.value }));
    ta.addEventListener('input', () => { H.autosize(ta); saver.touch(); });
    ta.addEventListener('blur', () => saver.flush());
  }

  body.querySelector('[data-edit]').onclick = () => { body.querySelector('[data-editbox]').hidden = false; };
  body.querySelector('[data-esave]').onclick = async () => {
    const r = body.querySelector('[data-eref]').value.trim(), tx = body.querySelector('[data-etext]').value.replace(/\s+/g, ' ').trim();
    if (!r || !tx) return;
    await patch(id, { ref: r, text: tx });
    H.closeSheet(); await renderVerses(app); openVerse(id);
  };

  body.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
    const k = b.dataset.act;
    H.closeSheet();
    if (k === 'practice') return startPractice(id, 'daily');
    if (k === 'review') return startPractice(id, 'review');
    const fresh = await allV();
    if (k === 'known') await makeKnown(id);
    if (k === 'later') { await patch(id, { list: 'next', order: maxOrder(fresh) + 1 }); await fillStudying(); }
    if (k === 'study') await patch(id, { list: 'studying', order: maxOrder(fresh) + 1 });
    if (k === 'top') await patch(id, { order: Math.min(0, ...fresh.map(x => x.order || 0)) - 1 });
    if (k === 'restudy') await backToStudying(id);
    renderVerses(app);
  });

  body.querySelector('[data-del]').onclick = async () => {
    if (!confirm(`Delete ${label(v)} and your notes on it? This can't be undone.`)) return;
    const wasStudying = v.list === 'studying';
    await H.db.del(STORE, id);
    H.closeSheet();
    if (wasStudying) await promoteOne();
    renderVerses(app);
  };

  drawSeen(body.querySelector('[data-seen]'), v);
}

// Sunday notes and journal entries that tag a verse overlapping this one.
async function drawSeen(el, v) {
  const r = parsedRef(v);
  if (!r) { el.innerHTML = `<p class="prompt">Couldn't read the reference "${H.esc(v.ref)}", so notes can't be matched. Edit it to something like John 3:16.</p>`; return; }
  const docs = (await H.allDocs()).sort((a, b) => b.date.localeCompare(a.date));
  const hits = [];
  for (const d of docs) {
    const refs = H.findRefs(d.body || '').filter(x => x.valid && H.overlaps(x, r));
    if (!refs.length) continue;
    const body = d.body;
    const x = refs[0];
    const ls = body.lastIndexOf('\n', x.start - 1) + 1, le = body.indexOf('\n', x.end);
    const line = body.slice(ls, le < 0 ? body.length : le).trim();
    hits.push({ d, line });
  }
  el.innerHTML = hits.length
    ? `<ul class="seen-list">${hits.map(h => `<li><a href="${H.docHref(h.d.id)}">${H.docLabel(h.d)}<span class="ctx-next">${H.esc(h.line.slice(0, 140))}</span></a></li>`).join('')}</ul>`
    : `<p class="prompt">Not in your Sunday notes or journal yet. When you write ${H.esc(r.label)} in a note, it shows up here.</p>`;
}
