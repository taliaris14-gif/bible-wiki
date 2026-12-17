import { db } from './db.js';
import { splitNotes, buildNotes } from './importer.js';
import { findRefs, overlaps, youVersionUrl, bsbVerses } from './verses.js';
import { analyze, findMaybes } from './checker.js';
import { noteLines, answerId } from './thoughts.js';
import { allThemes, autoThemes, noteThemes, themeLines, markHtml, searchRegexes, countHits } from './themes.js';
import { makeZip, noteToMarkdown, journalToMarkdown } from './export.js';
import { initVerses, renderVerses } from './memorize.js';

const app = document.getElementById('app');

/* ---------- small helpers ---------- */

const pad = n => String(n).padStart(2, '0');
const dateId = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayId = () => dateId(new Date());
const parseId = id => { const [y, m, d] = id.split('-').map(Number); return new Date(y, m - 1, d); };
const isDateId = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(parseId(s)) && dateId(parseId(s)) === s;
const fmtLong = id => parseId(id).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const fmtShort = id => parseId(id).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const fmtDay = id => parseId(id).toLocaleDateString('en-US', { weekday: 'short' });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- Sunday notes and journal entries together ----------
   Search, themes, questions and "seen before" look at both. A journal entry's id
   there is 'j:YYYY-MM-DD' so it never mixes with the Sunday note of the same date. */

const JP = 'j:';
const isJ = id => String(id).startsWith(JP);
const docDate = id => isJ(id) ? id.slice(JP.length) : id;
const docHref = id => isJ(id) ? `#/journal/${docDate(id)}` : `#/note/${id}`;
const journalBody = e => [e.verses || '', e.thoughts || ''].filter(s => s.trim()).join('\n');
const kindTag = id => isJ(id) ? '<span class="kind j">Journal</span>' : '<span class="kind s">Sunday</span>';

// Every Sunday note and journal entry, as { id, date, title, body, ... }.
async function allDocs({ sundays = true, journal = true } = {}) {
  const [notes, entries] = await Promise.all([sundays ? db.all('notes') : [], journal ? db.all('journal') : []]);
  return [
    ...notes.map(n => ({ ...n, date: n.id })),
    ...entries.filter(e => journalBody(e).trim()).map(e => ({ ...e, id: JP + e.id, date: e.id, title: '', speaker: '', body: journalBody(e) })),
  ];
}
// "Dec 16, 2026 · Living water" for a Sunday, "Dec 16, 2026 · Journal" for an entry.
const docLabel = d => `${esc(fmtShort(d.date))}${isJ(d.id) ? '' : d.title ? ` · ${esc(d.title)}` : ''} ${kindTag(d.id)}`;

function autosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
}

/* ---------- saving ----------
   Each editable thing gets a "saver". Typing marks it pending; it writes to
   IndexedDB shortly after you stop, and right away when the app is hidden,
   closed, or you switch pages. */

const savers = new Set();
function makeSaver(saveFn, delay = 350) {
  let timer = null, pending = false;
  const s = {
    get isPending() { return pending; },
    touch() { pending = true; clearTimeout(timer); timer = setTimeout(() => s.flush(), delay); },
    async flush() {
      clearTimeout(timer);
      if (!pending) return;
      pending = false;
      await saveFn();
    },
  };
  savers.add(s);
  return s;
}
const flushAll = () => Promise.all([...savers].map(s => s.flush().catch(console.error)));

// Safety net: the note being typed is also copied into localStorage on every
// keystroke (synchronous), so nothing is lost even if the app is killed mid-save.
const draftKey = id => 'bw-draft:' + id;
function writeDraft(id, d) { try { localStorage.setItem(draftKey(id), JSON.stringify(d)); } catch {} }
function readDraft(id) { try { return JSON.parse(localStorage.getItem(draftKey(id))); } catch { return null; } }
function clearDraft(id, updatedAt) {
  const d = readDraft(id);
  if (d && d.updatedAt === updatedAt) localStorage.removeItem(draftKey(id));
}

// Recover any leftover drafts (e.g. app closed before the save finished).
async function recoverDrafts() {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('bw-draft:')) continue;
    const key = k.slice(9);
    const d = readDraft(key);
    const store = isJ(key) ? 'journal' : 'notes';
    const id = docDate(key);
    if (!d || !isDateId(id)) { localStorage.removeItem(k); continue; }
    const cur = await db.get(store, id);
    if (!cur || (d.updatedAt || 0) > (cur.updatedAt || 0)) {
      await db.put(store, { createdAt: d.updatedAt, ...cur, ...d, id });
    }
    localStorage.removeItem(k);
  }
}

addEventListener('pagehide', flushAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });

// Hide the bottom tabs while typing so they don't sit on top of the keyboard.
document.addEventListener('focusin', e => { if (e.target.matches('input:not([type=file]):not([type=date]), textarea')) document.body.classList.add('typing'); });
document.addEventListener('focusout', () => setTimeout(() => {
  if (!document.activeElement || !document.activeElement.matches('input, textarea')) document.body.classList.remove('typing');
}, 50));

/* ---------- router ---------- */

function setTab(name) {
  document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('active', a.dataset.tab === name));
}

async function route() {
  closeSheet();
  await flushAll();
  savers.clear();
  const [view, arg, extra] = location.hash.replace(/^#\/?/, '').split('/');
  window.scrollTo(0, 0);
  if (view === 'notes') { setTab('notes'); return renderList(); }
  if (view === 'backup') { setTab('notes'); return renderBackup(); }
  if (view === 'import') { setTab('notes'); return renderImport(); }
  if (view === 'thoughts') { setTab('thoughts'); return renderThoughts(); }
  if (view === 'questions') { setTab('questions'); return renderQuestions(); }
  if (view === 'themes') { setTab('themes'); return renderThemes(); }
  if (view === 'well') { setTab('today'); return renderWell(); }
  if (view === 'journal') { setTab('journal'); return renderJournal(isDateId(arg) ? arg : todayId()); }
  if (view === 'theme') { setTab('themes'); return renderTheme(decodeURIComponent(arg || '')); }
  if (view === 'verses') { setTab('verses'); return renderVerses(app); }
  const id = view === 'note' && isDateId(arg) ? arg : todayId();
  setTab(id === todayId() ? 'today' : 'notes');
  return renderNote(id, { reflect: extra === 'reflect' });
}

async function getThemes() {
  const s = await db.get('settings', 'customThemes');
  return allThemes(s?.list || []);
}

/* ---------- note page ---------- */

async function renderNote(id, opts = {}) {
  const today = todayId();
  // On Sunday the page is for taking notes, so the well and flashback sit at the bottom.
  // During the week they sit at the top.
  const isSunday = parseId(today).getDay() === 0;
  let stored = await db.get('notes', id);
  const note = stored ? { ...stored } : { id, title: '', speaker: '', body: '' };

  const keys = (await db.keys('notes')).sort();
  const prev = [...keys].reverse().find(k => k < id);
  let next = keys.find(k => k > id);
  if (!next && id < today) next = today;

  // Notebook number: this note's place among all your Sundays.
  const no = keys.filter(k => k < id).length + 1;
  const weekday = parseId(id).toLocaleDateString('en-US', { weekday: 'short' });

  app.innerHTML = `
    <div class="meta-strip">
      <a class="nav-arrow" ${prev ? `href="#/note/${prev}"` : 'aria-disabled="true"'} aria-label="Previous note">&#8249;</a>
      <div class="cells">
        <span>No. ${no}</span><span>${weekday}</span>
        ${id === today ? '<span class="today-tag">Today</span>' : ''}
        <h1>${esc(fmtShort(id))}</h1>
      </div>
      <a class="nav-arrow" ${next ? `href="#/note/${next}"` : 'aria-disabled="true"'} aria-label="Next note">&#8250;</a>
    </div>
    <header class="note-top">
      <a class="well-mini" href="#/well" id="well-mini" aria-label="Open your well"></a>
      <div class="tfields">
        <label class="sr-only" for="title">Sermon title</label>
        <input id="title" class="title-in" placeholder="Sermon title" autocomplete="off" autocapitalize="words" enterkeyhint="next">
        <label class="sr-only" for="speaker">Speaker or pastor</label>
        <input id="speaker" class="speaker-in" placeholder="Speaker / pastor" autocomplete="off" autocapitalize="words" enterkeyhint="next">
      </div>
    </header>
    ${id === today && !isSunday ? '<div id="home" class="home"></div>' : ''}
    <div class="hl-head"><span class="hl pink">sermon notes</span></div>
    <textarea id="body" class="notes" placeholder="Type your notes here…" autocapitalize="sentences"></textarea>
    <div id="view" class="notes view" hidden></div>
    <p class="status" id="status" aria-live="polite"></p>
    <div id="sorted" class="sorted"></div>
    <div id="verse-row" hidden></div>
    <div id="theme-row" class="theme-row"></div>

    <section class="reflection" id="reflection">
      <h2>weekly reflection</h2>
      <p class="prompt">Did anything from Sunday show up in your week?</p>
      <div id="reflections"></div>
      <button class="btn" id="add-ref" type="button">+ Add a reflection</button>
    </section>
    ${id === today && isSunday ? '<div id="home" class="home bottom"></div>' : ''}
    <div id="claude"></div>
  `;
  if (id === today) drawHome(app.querySelector('#home'), today);
  drawMiniWell(app.querySelector('#well-mini'));

  const $title = app.querySelector('#title');
  const $speaker = app.querySelector('#speaker');
  const $body = app.querySelector('#body');
  const $status = app.querySelector('#status');
  $title.value = note.title || '';
  $speaker.value = note.speaker || '';
  $body.value = note.body || '';
  requestAnimationFrame(() => autosize($body));

  const saver = makeSaver(async () => {
    const snapshot = { ...note };
    const empty = !snapshot.title.trim() && !snapshot.speaker.trim() && !snapshot.body.trim();
    try {
      if (empty) {
        if (stored) await db.del('notes', id);
        stored = null;
      } else {
        if (!snapshot.createdAt) snapshot.createdAt = note.createdAt = Date.now();
        await db.put('notes', snapshot);
        stored = snapshot;
      }
      clearDraft(id, snapshot.updatedAt);
      if (!saver.isPending) $status.textContent = empty ? '' : 'Saved on this phone';
    } catch (err) {
      console.error(err);
      $status.textContent = 'Could not save to the app yet. Your text is kept in a safety copy.';
    }
  });

  const onInput = () => {
    note.title = $title.value;
    note.speaker = $speaker.value;
    note.body = $body.value;
    note.updatedAt = Date.now();
    writeDraft(id, {
      title: note.title, speaker: note.speaker, body: note.body,
      okRefs: note.okRefs || [], unmarked: note.unmarked || [],
      themes: note.themes || [], noThemes: note.noThemes || [],
      beforeEdit: note.beforeEdit ?? null,
      updatedAt: note.updatedAt,
    });
    $status.textContent = 'Saving…';
    saver.touch();
  };
  $title.addEventListener('input', onInput);
  $speaker.addEventListener('input', onInput);
  $body.addEventListener('input', () => { autosize($body); onInput(); });
  [$title, $speaker, $body].forEach(el => el.addEventListener('blur', () => saver.flush()));
  $title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $speaker.focus(); } });
  $speaker.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); editAt($body.value.length); } });

  // Reading view with verse tags. While typing you get a plain page with no
  // pop-ups; tags show once you leave the notes, and open only when tapped.
  const $view = app.querySelector('#view');
  const $row = app.querySelector('#verse-row');
  let refs = [];
  let checkRun = 0;

  // References you chose to keep as written (per note), so they stop being flagged.
  const ignored = new Set(note.okRefs || []);
  const actions = {
    use(r, cand) {
      const text = $body.value;
      if (text.slice(r.start, r.end) !== r.raw) return;
      $body.value = text.slice(0, r.start) + cand.label.replace(/–/g, '-') + text.slice(r.end);
      onInput();
      saver.flush();
      closeSheet();
      showView();
    },
    ignore(r) {
      ignored.add(r.key);
      note.okRefs = [...ignored];
      onInput();
      saver.flush();
      closeSheet();
      showView();
    },
  };

  // Thought lines you unmarked in this note (by line text).
  const unmarked = new Set(note.unmarked || []);
  const linesOf = text => noteLines({ body: text, unmarked: [...unmarked] });
  function toggleThought(key) {
    if (unmarked.has(key)) unmarked.delete(key); else unmarked.add(key);
    note.unmarked = [...unmarked];
    onInput();
    saver.flush();
    showView();
  }

  function showView() {
    refs = findRefs($body.value);
    refs.forEach(r => { r.ignored = ignored.has(r.key); });
    drawVerseRow();
    drawThemeRow();
    drawSorted();
    checkMaybes();
    if (!$body.value.trim()) { $view.hidden = true; $body.hidden = false; return; }
    $view.innerHTML = renderView($body.value, refs, linesOf($body.value));
    $body.hidden = true;
    $view.hidden = false;
  }
  // Second, slower pass: real verses that don't seem to fit the words around them.
  async function checkMaybes() {
    const run = ++checkRun, list = refs, text = $body.value;
    if (!list.some(r => r.valid && r.v1 != null && !r.ignored)) return;
    let flags;
    try { flags = await findMaybes(text, list); } catch { return; }
    if (run !== checkRun) return;
    let changed = false;
    list.forEach((r, i) => { if (flags[i] && !r.ignored) { r.maybe = true; changed = true; } });
    if (!changed) return;
    if (!$view.hidden) $view.innerHTML = renderView(text, list, linesOf(text));
    drawVerseRow();
  }
  function editAt(offset) {
    $view.hidden = true;
    $body.hidden = false;
    autosize($body);
    $body.focus({ preventScroll: true });
    $body.setSelectionRange(offset, offset);
  }
  function drawVerseRow() {
    const seen = new Set();
    const chips = refs.map((r, i) => {
      if (seen.has(r.key)) return '';
      seen.add(r.key);
      return `<button type="button" class="chip${refFlag(r)}" data-i="${i}">${esc(r.label)}</button>`;
    }).join('');
    $row.innerHTML = chips ? `<div class="sh-label">Verses in this note</div>${chips}` : '';
  }
  // Your thoughts and questions from this note, sorted into their own boxes.
  const $sorted = app.querySelector('#sorted');
  function drawSorted() {
    const lines = linesOf($body.value).filter(l => l.text.trim());
    const thoughts = lines.filter(l => l.thought && !l.question);
    const qs = lines.filter(l => l.question);
    if (!thoughts.length && !qs.length) { $sorted.innerHTML = ''; return; }
    const list = (ls, none) => ls.length ? `<ul>${ls.map(l => `<li>${esc(l.text.trim())}</li>`).join('')}</ul>` : `<p class="none">${none}</p>`;
    $sorted.innerHTML = `
      <div class="obox"><div class="bt">MY THOUGHTS</div>${list(thoughts, 'None yet')}</div>
      <div class="obox q"><a class="bt" href="#/questions">QUESTIONS <span>&#8250;</span></a>${list(qs, 'None yet')}</div>`;
  }

  // Themes for this note: suggested from your words, plus any you add, minus any you remove.
  const $themeRow = app.querySelector('#theme-row');
  const current = () => ({ title: $title.value, body: $body.value, themes: note.themes, noThemes: note.noThemes });
  async function drawThemeRow() {
    const themes = await getThemes();
    const list = noteThemes(current(), themes);
    $themeRow.innerHTML = `<div class="sh-label">themes</div>`
      + list.map((t, i) => `<a class="chip theme c${i % 5}" href="#/theme/${encodeURIComponent(t.id)}">${esc(t.name)}</a>`).join('')
      + `<button type="button" class="chip ghost" data-themes>${list.length ? 'Edit' : '+ Add a theme'}</button>`;
  }
  $themeRow.addEventListener('click', e => { if (e.target.closest('[data-themes]')) openThemePicker(); });
  async function openThemePicker() {
    const themes = await getThemes();
    const body = showSheet('Themes for this Sunday', '');
    const draw = () => {
      const auto = autoThemes(current(), themes);
      const on = new Set(noteThemes(current(), themes).map(t => t.id));
      body.innerHTML = `<p class="sub">Suggested themes come from the words in your note. Tap to add or remove.</p>
        <ul class="pick">${themes.map(t => `
          <li><button type="button" class="pick-btn${on.has(t.id) ? ' on' : ''}" data-id="${esc(t.id)}">
            <span class="tick">${on.has(t.id) ? '✓' : ''}</span>
            <span>${esc(t.name)}${auto.has(t.id) ? '<small>suggested from your words</small>' : ''}</span>
          </button></li>`).join('')}
        </ul>
        <a class="link-btn" href="#/themes">Make a new theme</a>`;
      body.querySelectorAll('.pick-btn').forEach(b => b.addEventListener('click', () => {
        const tid = b.dataset.id;
        const isAuto = auto.has(tid);
        const mine = new Set(note.themes || []), off = new Set(note.noThemes || []);
        if (on.has(tid)) { mine.delete(tid); if (isAuto) off.add(tid); }
        else { off.delete(tid); if (!isAuto) mine.add(tid); }
        note.themes = [...mine];
        note.noThemes = [...off];
        onInput();
        saver.flush();
        draw();
        drawThemeRow();
      }));
    };
    draw();
  }

  $row.addEventListener('click', e => {
    const b = e.target.closest('.chip');
    if (b) openVerse(refs[+b.dataset.i], id, $body.value, actions);
  });
  $view.addEventListener('click', e => {
    const mark = e.target.closest('.tmark');
    if (mark) { toggleThought(mark.dataset.key); return; }
    const tag = e.target.closest('.ref');
    if (tag) { openVerse(refs[+tag.dataset.i], id, $body.value, actions); return; }
    editAt(offsetFromPoint($view, e.clientX, e.clientY, $body.value.length));
  });
  $body.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== $body) showView();
  }, 0));
  showView();

  // Reflections
  const $refs = app.querySelector('#reflections');
  const reflList = (await db.byNote('reflections', id)).sort((a, b) => a.createdAt - b.createdAt);
  reflList.forEach(r => $refs.append(reflectionCard(r, true)));
  app.querySelector('#add-ref').addEventListener('click', () => {
    const r = { id: uid(), noteId: id, date: todayId(), text: '', createdAt: Date.now(), updatedAt: Date.now() };
    const card = reflectionCard(r, false);
    $refs.append(card);
    card.querySelector('textarea').focus();
  });
  // Copy for Claude, at the very bottom so the top of the page stays the same.
  claudeRow(app.querySelector('#claude'), {
    journal: false,
    getParts: () => ({ body: $body.value }),
    setParts: p => { $body.value = p.body; onInput(); saver.flush(); showView(); },
    getBefore: () => note.beforeEdit || null,
    setBefore: b => { note.beforeEdit = b; },
  });

  // Coming from the "this week's reflection" prompt: open a new reflection right away.
  if (opts.reflect) {
    app.querySelector('#reflection').scrollIntoView({ block: 'start' });
    app.querySelector('#add-ref').click();
  }
}

/* ---------- journal ---------- */

// One lined box (Verses or Thoughts) with the same verse tags as Sunday notes:
// plain typing while you write, tags once you leave it, tap a tag to read the verse.
function editorBox(host, o) {
  host.innerHTML = `<textarea class="notes short" placeholder="${esc(o.placeholder)}" autocapitalize="sentences"></textarea>
    <div class="notes view" hidden></div>`;
  const ta = host.querySelector('textarea'), view = host.querySelector('.view');
  ta.value = o.value || '';
  let refs = [], run = 0;
  const actions = {
    use(r, cand) {
      const t = ta.value;
      if (t.slice(r.start, r.end) !== r.raw) return;
      ta.value = t.slice(0, r.start) + cand.label.replace(/–/g, '-') + t.slice(r.end);
      o.onInput(); o.flush(); closeSheet(); show();
    },
    ignore(r) { o.okRefs.add(r.key); o.onInput(); o.flush(); closeSheet(); show(); },
  };
  // In the journal every line is yours, so lines aren't highlighted as thoughts;
  // questions still get their mint highlight.
  const lines = t => noteLines({ body: t }).map(l => ({ ...l, thought: false, autoThought: false }));
  function show() {
    refs = findRefs(ta.value);
    refs.forEach(r => { r.ignored = o.okRefs.has(r.key); });
    o.onShow();
    if (!ta.value.trim()) { view.hidden = true; ta.hidden = false; requestAnimationFrame(() => autosize(ta)); return; }
    view.innerHTML = renderView(ta.value, refs, lines(ta.value));
    ta.hidden = true;
    view.hidden = false;
    maybes();
  }
  async function maybes() {
    const mine = ++run, list = refs, text = ta.value;
    if (!list.some(r => r.valid && r.v1 != null && !r.ignored)) return;
    let flags;
    try { flags = await findMaybes(text, list); } catch { return; }
    if (mine !== run) return;
    let changed = false;
    list.forEach((r, i) => { if (flags[i] && !r.ignored) { r.maybe = true; changed = true; } });
    if (changed && !view.hidden) view.innerHTML = renderView(text, list, lines(text));
  }
  function editAt(off) {
    view.hidden = true; ta.hidden = false; autosize(ta);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(off, off);
  }
  ta.addEventListener('input', () => { autosize(ta); o.onInput(); });
  ta.addEventListener('blur', () => { o.flush(); setTimeout(() => { if (document.activeElement !== ta) show(); }, 0); });
  view.addEventListener('click', e => {
    const tag = e.target.closest('.ref');
    if (tag) { openVerse(refs[+tag.dataset.i], o.noteKey, ta.value, actions); return; }
    editAt(offsetFromPoint(view, e.clientX, e.clientY, ta.value.length));
  });
  show();
  return { get value() { return ta.value; }, set value(v) { ta.value = v; show(); }, focus: () => editAt(ta.value.length) };
}

async function renderJournal(id) {
  const today = todayId();
  let stored = await db.get('journal', id);
  const entry = stored ? { ...stored } : { id, verses: '', thoughts: '' };
  const all = (await db.all('journal')).filter(e => journalBody(e).trim()).sort((a, b) => b.id.localeCompare(a.id));
  const keys = all.map(e => e.id).sort();
  const prev = [...keys].reverse().find(k => k < id);
  let next = keys.find(k => k > id);
  if (!next && id < today) next = today;
  const earlier = all.filter(e => e.id !== id).slice(0, 30);

  app.innerHTML = `
    <div class="meta-strip">
      <a class="nav-arrow" ${prev ? `href="#/journal/${prev}"` : 'aria-disabled="true"'} aria-label="Previous entry">&#8249;</a>
      <div class="cells">
        <span class="j-cell">Journal</span><span>${fmtDay(id)}</span>
        ${id === today ? '<span class="today-tag">Today</span>' : ''}
        <h1>${esc(fmtShort(id))}</h1>
      </div>
      <a class="nav-arrow" ${next ? `href="#/journal/${next}"` : 'aria-disabled="true"'} aria-label="Next entry">&#8250;</a>
    </div>
    <header class="note-top j-top">
      <div class="tfields">
        <div class="title-in j-title">Journal</div>
        <div class="speaker-in">${esc(fmtLong(id))}</div>
      </div>
    </header>
    <div class="hl-head"><span class="hl sky">verses</span></div>
    <div id="jv"></div>
    <div class="hl-head"><span class="hl lilac">thoughts</span></div>
    <div id="jt"></div>
    <p class="status" id="status" aria-live="polite"></p>
    <div id="sorted" class="sorted"></div>
    <div id="theme-row" class="theme-row"></div>
    <div id="claude"></div>
    <h2 class="section">Earlier entries</h2>
    <label class="goto">Open a date <input type="date" id="goto" value="${id}"></label>
    ${earlier.length ? `<ul class="note-list">${earlier.map(e => `<li><a href="#/journal/${e.id}">
        <div class="li-date">${esc(fmtShort(e.id))}</div>
        <div class="li-title">${esc(fmtDay(e.id))}${e.id === today ? ' · Today' : ''}</div>
        <div class="li-snippet">${esc(journalBody(e).replace(/\s+/g, ' ').trim().slice(0, 110))}</div>
      </a></li>`).join('')}</ul>` : '<p class="sub">Your past entries show up here.</p>'}
  `;
  app.querySelector('#goto').addEventListener('change', e => {
    if (isDateId(e.target.value)) location.hash = '#/journal/' + e.target.value;
  });

  const $status = app.querySelector('#status');
  const ok = new Set(entry.okRefs || []);
  const saver = makeSaver(async () => {
    const snap = { ...entry };
    const empty = !(snap.verses || '').trim() && !(snap.thoughts || '').trim();
    try {
      if (empty) {
        if (stored) await db.del('journal', id);
        stored = null;
      } else {
        if (!snap.createdAt) snap.createdAt = entry.createdAt = Date.now();
        await db.put('journal', snap);
        stored = snap;
      }
      clearDraft(JP + id, snap.updatedAt);
      if (!saver.isPending) $status.textContent = empty ? '' : 'Saved on this phone';
    } catch (err) {
      console.error(err);
      $status.textContent = 'Could not save to the app yet. Your text is kept in a safety copy.';
    }
  });
  let V = null, T = null;
  const onInput = () => {
    if (V) entry.verses = V.value;
    if (T) entry.thoughts = T.value;
    entry.okRefs = [...ok];
    entry.updatedAt = Date.now();
    writeDraft(JP + id, { verses: entry.verses, thoughts: entry.thoughts, okRefs: entry.okRefs, beforeEdit: entry.beforeEdit ?? null, updatedAt: entry.updatedAt });
    $status.textContent = 'Saving…';
    saver.touch();
  };
  const flush = () => saver.flush();

  // Questions from this entry, and its themes (from your words, same as Sundays).
  const $sorted = app.querySelector('#sorted'), $themes = app.querySelector('#theme-row');
  let themesP = getThemes();
  async function drawExtras() {
    const body = journalBody(entry);
    const qs = noteLines({ body }).filter(l => l.question && l.text.trim());
    $sorted.innerHTML = qs.length ? `<div class="obox q"><a class="bt" href="#/questions">QUESTIONS <span>&#8250;</span></a>
      <ul>${qs.map(l => `<li>${esc(l.text.trim())}</li>`).join('')}</ul></div>` : '';
    const list = noteThemes({ title: '', body }, await themesP);
    $themes.innerHTML = list.length ? `<div class="sh-label">themes</div>`
      + list.map((t, i) => `<a class="chip theme c${i % 5}" href="#/theme/${encodeURIComponent(t.id)}">${esc(t.name)}</a>`).join('') : '';
  }
  const box = (sel, value, placeholder) => editorBox(app.querySelector(sel), {
    value, placeholder, okRefs: ok, noteKey: JP + id, onInput, flush, onShow: () => { if (V && T) drawExtras(); },
  });
  V = box('#jv', entry.verses, 'Verses you read today…');
  T = box('#jt', entry.thoughts, 'What you’re thinking…');
  drawExtras();

  claudeRow(app.querySelector('#claude'), {
    journal: true,
    getParts: () => ({ verses: V.value, thoughts: T.value }),
    setParts: p => { V.value = p.verses; T.value = p.thoughts; onInput(); flush(); drawExtras(); },
    getBefore: () => entry.beforeEdit || null,
    setBefore: b => { entry.beforeEdit = b; },
  });
}

/* ---------- Copy for Claude ----------
   Free: nothing is sent anywhere by the app. It copies your text with these
   instructions, you paste it into Claude yourself, then paste the reply back here. */

const CLAUDE_PROMPT = "Fix grammar and spelling only. Keep my words, my voice and my ideas. Don't add new ideas or make it sound academic. No em dashes. Never start a sentence with 'But.' Avoid run-on sentences; use periods instead. Keep verse references but fix their formatting (e.g. Isiah 12;2 -> Isaiah 12:2). Send back only the edited text.";
const CLAUDE_LABELS = 'Keep the VERSES: and THOUGHTS: labels exactly where they are.';

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
    ta.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.append(ta);
    ta.select(); ta.setSelectionRange(0, text.length);
    let done = false;
    try { done = document.execCommand('copy'); } catch {}
    ta.remove();
    return done;
  }
}

// Word-by-word before/after: removed words struck out, new words highlighted.
function wordDiff(a, b) {
  const A = a.match(/\s+|\S+/g) || [], B = b.match(/\s+|\S+/g) || [];
  const n = A.length, m = B.length;
  if (n * m > 4e6) return { before: esc(a), after: esc(b) };
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const w = (t, tag) => /^\s+$/.test(t) ? esc(t) : `<${tag}>${esc(t)}</${tag}>`;
  let i = 0, j = 0, before = '', after = '';
  while (i < n && j < m) {
    if (A[i] === B[j]) { before += esc(A[i]); after += esc(B[j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) before += w(A[i++], 'del');
    else after += w(B[j++], 'ins');
  }
  while (i < n) before += w(A[i++], 'del');
  while (j < m) after += w(B[j++], 'ins');
  return { before, after };
}

// The Copy for Claude / Paste edited version / Undo row, for a Sunday note or a journal entry.
function claudeRow(el, o) {
  const toText = p => o.journal ? `VERSES:\n${p.verses.trim()}\n\nTHOUGHTS:\n${p.thoughts.trim()}` : p.body.trim();
  const fromText = t => {
    t = t.replace(/^\s*```[a-z]*\n?/i, '').replace(/\n?```\s*$/, '').trim();
    if (!o.journal) return { body: t };
    const m = t.match(/VERSES:[ \t]*\n?([\s\S]*?)\n?[ \t]*THOUGHTS:[ \t]*\n?([\s\S]*)$/i);
    return m ? { verses: m[1].trim(), thoughts: m[2].trim() } : null;
  };
  const draw = () => {
    const b = o.getBefore();
    el.innerHTML = `<div class="claude-row">
      <div class="sh-label">edit with claude</div>
      <div class="claude-btns">
        <button class="btn small" type="button" data-copy>Copy for Claude</button>
        <button class="btn small" type="button" data-paste>Paste edited version</button>
      </div>
      ${b ? `<button class="link-btn muted" type="button" data-undo>Undo the edit from ${esc(fmtShort(b.on))}</button>` : ''}
      <p class="msg" data-msg aria-live="polite"></p>
    </div>`;
  };
  draw();
  el.addEventListener('click', async e => {
    const $msg = () => el.querySelector('[data-msg]');
    if (e.target.closest('[data-copy]')) {
      const text = toText(o.getParts());
      if (!text.replace(/VERSES:|THOUGHTS:/g, '').trim()) { $msg().textContent = 'Write something first.'; return; }
      const done = await copyText(`${CLAUDE_PROMPT}${o.journal ? ' ' + CLAUDE_LABELS : ''}\n\n${text}`);
      $msg().textContent = done ? 'Copied. Paste it into Claude, then copy what it sends back.' : 'Copy didn’t work here. Try again.';
    }
    if (e.target.closest('[data-undo]')) {
      const b = o.getBefore();
      if (!b || !confirm('Put back your original words from before the edit?')) return;
      o.setBefore(null);
      o.setParts(b.parts);
      draw();
      $msg().textContent = 'Original put back.';
    }
    if (e.target.closest('[data-paste]')) openPaste();
  });

  function openPaste() {
    const body = showSheet('Paste edited version', `
      <p class="sub">Paste what Claude sent back. Nothing changes until you tap Accept.</p>
      <textarea class="niv-in" rows="7" data-in placeholder="Paste Claude’s reply here"></textarea>
      <div class="row">
        ${navigator.clipboard?.readText ? '<button class="btn" type="button" data-clip>Paste from clipboard</button>' : ''}
        <button class="btn primary" type="button" data-cmp>Compare</button>
      </div>
      <p class="msg" data-err></p>
      <div data-diff></div>`);
    const $in = body.querySelector('[data-in]'), $err = body.querySelector('[data-err]'), $diff = body.querySelector('[data-diff]');
    body.querySelector('[data-clip]')?.addEventListener('click', async () => {
      try { $in.value = await navigator.clipboard.readText(); compare(); }
      catch { $err.textContent = 'Press and hold in the box, then tap Paste.'; }
    });
    body.querySelector('[data-cmp]').addEventListener('click', compare);
    function compare() {
      $err.textContent = '';
      if (!$in.value.trim()) { $err.textContent = 'Paste Claude’s reply first.'; return; }
      const next = fromText($in.value);
      if (!next) { $err.textContent = 'I couldn’t find the VERSES: and THOUGHTS: labels. Ask Claude to keep them, then paste again.'; return; }
      const cur = o.getParts();
      const parts = o.journal ? [['Verses', 'verses'], ['Thoughts', 'thoughts']] : [['Notes', 'body']];
      const same = parts.every(([, k]) => cur[k].trim() === next[k].trim());
      $diff.innerHTML = same ? '<p class="sub">No changes. Claude sent back the same words.</p>' : `
        ${parts.map(([label, k]) => {
          const d = wordDiff(cur[k].trim(), next[k].trim());
          return `<div class="diff">
            <div class="sh-label">${label}: before</div><div class="diff-box before">${d.before || '<em>empty</em>'}</div>
            <div class="sh-label">${label}: after</div><div class="diff-box after">${d.after || '<em>empty</em>'}</div>
          </div>`;
        }).join('')}
        <div class="row">
          <button class="btn" type="button" data-keep>Keep original</button>
          <button class="btn primary" type="button" data-accept>Accept</button>
        </div>`;
      $diff.querySelector('[data-keep]')?.addEventListener('click', closeSheet);
      $diff.querySelector('[data-accept]')?.addEventListener('click', () => {
        o.setBefore({ parts: cur, on: todayId() });
        o.setParts(next);
        closeSheet();
        draw();
        el.querySelector('[data-msg]').textContent = 'Edit saved. You can undo it here.';
      });
      $diff.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

/* ---------- sheets (cards that slide up from the bottom) ---------- */

function showSheet(title, html) {
  closeSheet();
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2>${esc(title)}</h2><button class="btn small" type="button" data-close>Done</button></div>
    <div data-body>${html}</div>
  </div>`;
  document.body.append(back);
  document.body.classList.add('sheet-open');
  sheetEl = back;
  back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-close]')) closeSheet(); });
  return back.querySelector('[data-body]');
}

/* ---------- home: the well, this week's reflection, flashback ---------- */

const DAY = 86400000;
const addDays = (id, n) => dateId(new Date(parseId(id).getTime() + n * DAY + 12 * 3600000));
const lastSunday = id => addDays(id, -parseId(id).getDay());
const mdLabel = id => parseId(id).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

// A note close to a target date (within 3 days), so "4 Sundays ago" still works
// if a note was filed on Saturday or Monday.
function noteNear(notes, target) {
  let best = null, gap = 4;
  for (const n of notes) {
    const g = Math.abs(parseId(n.id) - parseId(target)) / DAY;
    if (g < gap) { gap = g; best = n; }
  }
  return best;
}

function previewLines(n) {
  const lines = noteLines(n).filter(l => l.text.trim());
  const pick = lines.filter(l => l.thought).slice(0, 2);
  return (pick.length ? pick : lines.slice(0, 2)).map(l => l.text.trim());
}

async function drawHome(el, today) {
  if (!el) return;
  const [notes, refls, answers] = await Promise.all([db.all('notes'), db.all('reflections'), db.all('answers')]);
  const withText = notes.filter(n => (n.body || '').trim() || (n.title || '').trim());
  const past = withText.filter(n => n.id < today).sort((a, b) => b.id.localeCompare(a.id));
  const parts = [];

  // This week's reflection: on weekdays, for the most recent Sunday's note.
  const isSunday = parseId(today).getDay() === 0;
  const last = past[0];
  if (!isSunday && last && (parseId(today) - parseId(last.id)) / DAY <= 7) {
    const mine = refls.filter(r => r.noteId === last.id && r.text.trim());
    parts.push(`<div class="hcard">
      <div class="sh-label">This week's reflection</div>
      <p class="hc-title">Did anything from Sunday show up in your week?</p>
      <p class="hc-from">${esc(fmtShort(last.id))}${last.title ? ` · ${esc(last.title)}` : ''}${mine.length ? ` · you've reflected ${mine.length}x` : ''}</p>
      <a class="btn small" href="#/note/${last.id}/reflect">${mine.length ? 'Add another' : 'Write a reflection'}</a>
    </div>`);
  }

  // Flashback: what you wrote 4 Sundays ago, and this week last year.
  const base = lastSunday(today);
  const flash = (label, n) => n ? `<a class="hcard flash" href="#/note/${n.id}">
      <div class="sh-label">${label}</div>
      <p class="hc-title">${esc(n.title || fmtShort(n.id))}</p>
      ${previewLines(n).map(t => `<p class="hc-line">${esc(t)}</p>`).join('')}
      <p class="hc-from">${esc(fmtShort(n.id))}</p>
    </a>` : '';
  const ago4 = noteNear(withText, addDays(base, -28));
  const lastYear = noteNear(withText, addDays(base, -364));
  if (ago4) parts.push(flash('What you wrote 4 Sundays ago', ago4));
  if (lastYear) parts.push(flash('This week last year', lastYear));

  el.innerHTML = parts.join('');
}

/* ---------- the well ---------- */

// Every drop in the well: a small one for each Sunday with notes, a bigger one
// for each reflection or answered question. Oldest first.
async function wellDrops() {
  const [notes, refls, answers] = await Promise.all([db.all('notes'), db.all('reflections'), db.all('answers')]);
  const drops = [];
  for (const n of notes) if ((n.body || '').trim() || (n.title || '').trim())
    drops.push({ big: false, kind: 'Sunday notes', date: n.id, title: n.title || 'Untitled', text: previewLines(n)[0] || '', href: `#/note/${n.id}` });
  for (const r of refls) if (r.text.trim())
    drops.push({ big: true, kind: 'Reflection', date: r.date, title: `About ${fmtShort(r.noteId)}`, text: r.text.trim(), href: `#/note/${r.noteId}` });
  for (const a of answers) if (a.status === 'answered' && !isJ(a.noteId))   // the well is church-only
    drops.push({ big: true, kind: 'Answered question', date: a.answeredOn || a.noteId, title: a.question, text: a.answer || '', href: '#/questions' });
  return drops.sort((a, b) => a.date.localeCompare(b.date));
}

// The well drawing. The water rises as drops are added and is always moving a little.
// interactive = the big well page, where each drop can be tapped.
function wellSvg(drops, { interactive = false, uidPrefix = 'w' } = {}) {
  const small = drops.filter(d => !d.big).length, big = drops.length - small;
  const level = Math.min(1, 0.22 + (small + big * 3) / 150);   // always a little water
  const top = 54, bottom = 90;
  const waterY = bottom - 7 - level * (bottom - top - 10);
  let seed = 11;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const shown = drops.slice(-(interactive ? 90 : 40));
  const dots = shown.map((d, i) => {
    const r = interactive ? (d.big ? 3.2 : 2.1) : (d.big ? 2.6 : 1.6);
    const x = 34 + rnd() * 52, y = waterY + 4 + rnd() * Math.max(2, bottom - waterY - 9);
    const delay = (rnd() * -6).toFixed(1);
    return interactive
      ? `<circle class="drop float ${d.big ? 'd-big' : 'd-small'}" data-d="${drops.length - shown.length + i}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" stroke="transparent" stroke-width="5" style="animation-delay:${delay}s" tabindex="0" role="button" aria-label="${esc(d.kind)}, ${esc(fmtShort(d.date))}"/>`
      : `<circle class="float ${d.big ? 'd-big' : 'd-small'}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" style="animation-delay:${delay}s"/>`;
  }).join('');
  const wave = (y, cls) => `<path class="${cls}" d="M0 ${y} q7.5 -2.5 15 0 t15 0 t15 0 t15 0 t15 0 t15 0 t15 0 t15 0 V100 H0 Z"/>`;
  const clip = `${uidPrefix}-in`;
  return `<svg viewBox="8 0 104 100" aria-hidden="${interactive ? 'false' : 'true'}">
    <defs><clipPath id="${clip}"><path d="M30 ${top} H90 V${bottom - 6} Q90 ${bottom} 84 ${bottom} H36 Q30 ${bottom} 30 ${bottom - 6} Z"/></clipPath></defs>
    <path d="M16 24 L60 6 L104 24" class="w-roof"/>
    <line x1="25" y1="21" x2="25" y2="48" class="w-post"/><line x1="95" y1="21" x2="95" y2="48" class="w-post"/>
    <line x1="25" y1="22" x2="95" y2="22" class="w-rope"/>
    <g class="bob"><line x1="60" y1="22" x2="60" y2="33" class="w-rope"/><path d="M55 33 h10 l-1.5 8 h-7 z" class="w-bucket"/></g>
    <path d="M20 48 H100 V${bottom} Q100 ${bottom + 8} 92 ${bottom + 8} H28 Q20 ${bottom + 8} 20 ${bottom} Z" class="w-stone"/>
    <path d="M20 62 h10 M20 76 h10 M25 69 v-7 M25 83 v-7 M90 62 h10 M90 76 h10 M95 69 v-7 M95 83 v-7" class="w-line"/>
    <g clip-path="url(#${clip})" class="well-in">
      <rect x="30" y="${top}" width="60" height="${bottom - top}" class="w-inside"/>
      <g class="wave b">${wave((waterY - 1).toFixed(1), 'w-water2')}</g>
      <g class="wave">${wave((waterY + 1).toFixed(1), 'w-water')}</g>
      <g class="drops">${dots}</g>
      <g class="ripples"></g>
    </g>
    <ellipse cx="60" cy="48" rx="42" ry="6" class="w-rim"/>
    <ellipse cx="60" cy="48" rx="33" ry="3.2" class="w-dark"/>
  </svg>`;
}

async function drawMiniWell(el) {
  if (!el) return;
  const drops = await wellDrops();
  el.innerHTML = wellSvg(drops, { uidPrefix: 'mini' }) + `<span>${drops.length} ${drops.length === 1 ? 'drop' : 'drops'}</span>`;
}

// The well page: tap a drop to see what it is, tap the water to make a ripple.
async function renderWell() {
  const drops = await wellDrops();
  const small = drops.filter(d => !d.big).length, big = drops.length - small;
  app.innerHTML = `
    <a class="back" href="#/">&#8249; Today</a>
    <h1 class="page-title">Your well</h1>
    <p class="sub">${small} ${small === 1 ? 'Sunday' : 'Sundays'} · ${big} ${big === 1 ? 'reflection or answer' : 'reflections and answers'}</p>
    <div class="well-page">
      <div class="well-stage" id="stage">${wellSvg(drops, { interactive: true, uidPrefix: 'big' })}</div>
      <div class="well-legend"><span><i style="width:8px;height:8px"></i>a Sunday</span><span><i style="width:12px;height:12px"></i>a reflection or answer</span></div>
    </div>
    <div class="drop-card" id="drop-card">
      <p class="hint">${drops.length ? 'Tap a drop to see what it is.' : 'Your first Sunday of notes adds the first drop.'}</p>
    </div>`;
  const svg = app.querySelector('#stage svg');
  const $card = app.querySelector('#drop-card');
  const ripples = svg.querySelector('.ripples');
  const ripple = (x, y) => {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', 16); c.setAttribute('class', 'ripple');
    ripples.append(c);
    setTimeout(() => c.remove(), 1300);
  };
  const show = (i, el) => {
    const d = drops[i];
    svg.querySelectorAll('.drop.on').forEach(e => e.classList.remove('on'));
    el.classList.add('on');
    $card.innerHTML = `<a class="hcard" href="${d.href}">
      <div class="sh-label">${esc(d.kind)}</div>
      <p class="hc-title">${esc(d.title)}</p>
      ${d.text ? `<p class="hc-line">${esc(d.text.length > 160 ? d.text.slice(0, 157) + '…' : d.text)}</p>` : ''}
      <p class="hc-from">${esc(fmtShort(d.date))} · open</p>
    </a>`;
  };
  svg.addEventListener('click', e => {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    const drop = e.target.closest('.drop');
    if (drop) show(+drop.dataset.d, drop);
    if (p.x > 30 && p.x < 90 && p.y > 54) ripple(p.x.toFixed(1), p.y.toFixed(1));
  });
  svg.addEventListener('keydown', e => {
    const drop = e.target.closest('.drop');
    if (drop && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); show(+drop.dataset.d, drop); }
  });
}

function reflectionCard(r, saved) {
  const card = document.createElement('div');
  card.className = 'ref-card';
  card.innerHTML = `<div class="ref-date">Written ${esc(fmtShort(r.date))}</div>
    <textarea rows="2" placeholder="What happened this week?" autocapitalize="sentences"></textarea>`;
  const ta = card.querySelector('textarea');
  ta.value = r.text;
  requestAnimationFrame(() => autosize(ta));
  const saver = makeSaver(async () => {
    if (!r.text.trim()) {
      if (saved) await db.del('reflections', r.id);
      saved = false;
      return;
    }
    await db.put('reflections', { ...r });
    saved = true;
  });
  ta.addEventListener('input', () => { autosize(ta); r.text = ta.value; r.updatedAt = Date.now(); saver.touch(); });
  ta.addEventListener('blur', async () => {
    await saver.flush();
    if (!r.text.trim()) card.remove();
  });
  return card;
}

/* ---------- verse tags ---------- */

// bad = can't exist (red wavy underline), maybe = real but doesn't seem to fit (dotted),
// kept = can't exist but you chose to keep it as written (no underline).
function refFlag(r) {
  if (!r.valid) return r.ignored ? ' kept' : ' bad';
  return r.maybe && !r.ignored ? ' maybe' : '';
}

// Same text as typed, one block per line. References become tags, and lines that
// are probably your own thoughts get a soft highlight with a bar you tap to unmark.
// Every piece keeps its character offset (data-o) so tapping the text puts the cursor there.
function renderView(text, refs, lines) {
  const seg = (s, o) => `<span data-o="${o}">${esc(s)}</span>`;
  let ri = 0;
  // Each line is a row on lined paper: verses from that line sit in the left margin
  // (Cornell style), and the line itself is on the right.
  return lines.map(ln => {
    const end = ln.start + ln.text.length;
    let html = '', cue = '', pos = ln.start;
    while (ri < refs.length && refs[ri].start < end) {
      const r = refs[ri];
      if (r.start > pos) html += seg(text.slice(pos, r.start), pos);
      html += `<span class="ref${refFlag(r)}" data-i="${ri}" data-o="${r.start}" role="button" tabindex="0">${esc(r.raw)}</span>`;
      cue += `<span class="ref${refFlag(r)}" data-i="${ri}" role="button" tabindex="-1">${esc(r.valid ? r.label : r.raw)}</span>`;
      pos = r.end;
      ri++;
    }
    if (pos < end) html += seg(text.slice(pos, end), pos);
    if (!ln.text) html = `<span data-o="${ln.start}" data-empty>​</span>`;
    const mark = ln.autoThought
      ? `<button type="button" class="tmark${ln.thought ? '' : ' off'}" data-key="${esc(ln.key)}" aria-label="${ln.thought ? 'Unmark: not my own thought' : 'Mark as my own thought'}"></button>`
      : '';
    const kind = ln.question ? ' question' : ln.thought ? ' thought' : '';
    return `<div class="ln${kind}"><div class="cue" data-o="${ln.start}" data-empty>${cue}</div><div class="txt">${mark}${html}</div></div>`;
  }).join('');
}

function offsetFromPoint(view, x, y, fallback) {
  let node = null, off = 0;
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; off = r.startOffset; }
  } else if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    if (p) { node = p.offsetNode; off = p.offset; }
  }
  if (!node || !view.contains(node)) return fallback;
  const host = node.nodeType === 3 ? node.parentElement : node;
  if (!host || host.dataset.o == null) return fallback;
  return host.hasAttribute('data-empty') ? +host.dataset.o : Math.min(+host.dataset.o + off, fallback);
}

function lineAround(text, r) {
  const s = text.lastIndexOf('\n', r.start - 1) + 1;
  let e = text.indexOf('\n', r.end);
  if (e < 0) e = text.length;
  const line = text.slice(s, e);
  const next = e < text.length ? text.slice(e + 1).split('\n')[0] : '';
  return `${esc(line.slice(0, r.start - s))}<b>${esc(r.raw)}</b>${esc(line.slice(r.end - s))}`
    + (next.trim() ? `<span class="ctx-next">${esc(next)}</span>` : '');
}

let sheetEl = null;
function closeSheet() {
  if (!sheetEl) return;
  sheetEl.remove();
  sheetEl = null;
  document.body.classList.remove('sheet-open');
}
addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

async function openVerse(ref, noteId, text = '', actions = null) {
  if (!ref) return;
  closeSheet();
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(ref.label)}">
      <div class="sheet-head">
        <h2>${esc(ref.label)}</h2>
        <button class="btn small" type="button" data-close>Done</button>
      </div>
      ${ref.valid ? '' : `<p class="warn">This verse doesn't exist. ${esc(ref.problem)}</p>`}
      <div data-suggest></div>
      ${ref.valid ? `
        <section class="sh">
          <div class="sh-label">Berean Standard Bible</div>
          <div class="bsb" data-bsb>Loading…</div>
        </section>
        <section class="sh">
          <div class="sh-label">NIV</div>
          <div data-niv></div>
        </section>` : ''}
      <section class="sh">
        <div class="sh-label">Seen before</div>
        <div data-seen>…</div>
      </section>
      ${ref.valid ? `<a class="btn wide yv" href="${youVersionUrl(ref)}" target="_blank" rel="noopener">Open in YouVersion (NIV)</a>` : ''}
    </div>`;
  document.body.append(back);
  document.body.classList.add('sheet-open');
  sheetEl = back;
  back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-close]')) closeSheet(); });

  if (!ref.valid || ref.maybe) drawSuggestions(back.querySelector('[data-suggest]'), ref, text, actions);

  if (ref.valid) {
    const $bsb = back.querySelector('[data-bsb]');
    bsbVerses(ref).then(vs => {
      $bsb.innerHTML = vs.map(x => `<span class="vn">${x.v}</span>${x.text ? esc(x.text)
        : '<em class="omit">Not in the BSB. This verse is missing from the oldest manuscripts.</em>'}`).join(' ');
    }).catch(() => {
      $bsb.textContent = 'The Bible text could not load. Open the app once with internet so it can save a copy.';
    });
    drawNiv(back.querySelector('[data-niv]'), ref, false);
  }

  // Seen before: other Sundays and journal entries with a reference that shares a verse with this one.
  const $seen = back.querySelector('[data-seen]');
  const hits = [];
  for (const n of await allDocs()) {
    if (n.id === noteId) continue;
    const r = findRefs(n.body || '').find(x => ref.valid ? x.valid && overlaps(x, ref) : x.key === ref.key);
    if (r) hits.push({ n, r });
  }
  hits.sort((a, b) => a.n.date.localeCompare(b.n.date) || (isJ(a.n.id) ? 1 : -1));
  if (sheetEl !== back) return;
  const md = d => parseId(d.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + (isJ(d.id) ? ' (journal)' : '');
  $seen.innerHTML = hits.length ? `
    <p class="seen-sum">${esc(ref.label)} · seen ${hits.length}x: ${hits.map(h => esc(md(h.n))).join(', ')}</p>
    <ul class="seen-list">${hits.map(h => `
      <li><a href="${docHref(h.n.id)}">
        <div class="li-date">${docLabel(h.n)}</div>
        <div class="ctx">${lineAround(h.n.body, h.r)}</div>
      </a></li>`).join('')}
    </ul>` : '<p class="sub">This is the first time it shows up in your notes.</p>';
}

// "Did you mean" list. You pick one (it replaces just that reference in your note)
// or keep what you wrote. Nothing changes on its own.
async function drawSuggestions(el, ref, text, actions) {
  el.innerHTML = '<p class="sub">Looking for what you meant…</p>';
  let a;
  try { a = await analyze(text, ref); }
  catch { el.innerHTML = '<p class="sub">Suggestions need the Bible text. Open the app once with internet.</p>'; return; }
  if (!el.isConnected) return;
  const quote = list => list.slice(0, 3).map(w => `“${esc(w)}”`).join(', ');
  let intro = '';
  if (ref.valid) {
    const mine = a.context.length ? ` Your note says ${quote(a.context)}, but ${esc(ref.label)} doesn't.` : '';
    intro = `<p class="warn soft">This might not be the verse you meant.${mine}</p>`;
  }
  if (!a.suggestions.length) {
    el.innerHTML = intro + (ref.valid ? '' : '<p class="sub">No close match found.</p>');
    return;
  }
  el.innerHTML = `${intro}
    <section class="sh">
      <div class="sh-label">Did you mean</div>
      <ul class="sugg">${a.suggestions.map((s, i) => `
        <li>
          <div class="sg-head">
            <b>${esc(s.ref.label)}</b>
            ${s.hit && s.hit.length ? `<span class="why">matches ${quote(s.hit)}</span>` : ''}
          </div>
          <div class="sg-text">${esc(s.text.length > 150 ? s.text.slice(0, 150).replace(/\s+\S*$/, '') + '…' : s.text)}</div>
          ${actions ? `<button class="btn small" type="button" data-use="${i}">Use ${esc(s.ref.label)}</button>` : ''}
        </li>`).join('')}
      </ul>
      ${actions && !ref.ignored ? `<button class="link-btn" type="button" data-keep>${ref.valid ? 'It’s right, stop flagging it' : 'Keep it as I wrote it'}</button>` : ''}
      ${ref.ignored ? '<p class="sub">You chose to keep this as written.</p>' : ''}
    </section>`;
  el.querySelectorAll('[data-use]').forEach(b => b.addEventListener('click', () => actions.use(ref, a.suggestions[+b.dataset.use].ref)));
  el.querySelector('[data-keep]')?.addEventListener('click', () => actions.ignore(ref));
}

async function drawNiv(el, ref, editing) {
  const rec = await db.get('verses', ref.key);
  if (rec?.niv && !editing) {
    el.innerHTML = `<p class="niv-text">${esc(rec.niv)}</p>
      <button class="link-btn" type="button" data-edit>Edit NIV</button>`;
    el.querySelector('[data-edit]').addEventListener('click', () => drawNiv(el, ref, true));
    return;
  }
  el.innerHTML = `<textarea class="niv-in" rows="3" placeholder="Paste the NIV here from your Bible app. It's saved and shows every time this verse comes up."></textarea>
    <button class="btn small" type="button" data-save>Save NIV</button>`;
  const ta = el.querySelector('textarea');
  ta.value = rec?.niv || '';
  el.querySelector('[data-save]').addEventListener('click', async () => {
    const niv = ta.value.trim();
    if (niv) await db.put('verses', { id: ref.key, label: ref.label, niv, updatedAt: Date.now() });
    else if (rec) await db.del('verses', ref.key);
    drawNiv(el, ref, false);
  });
}

/* ---------- all notes ---------- */

async function renderList() {
  const notes = (await db.all('notes')).sort((a, b) => b.id.localeCompare(a.id));
  const items = notes.map(n => {
    const snippet = (n.body || '').replace(/\s+/g, ' ').trim().slice(0, 110);
    return `<li><a href="#/note/${n.id}">
      <div class="li-date">${esc(fmtShort(n.id))}${n.id === todayId() ? ' · Today' : ''}</div>
      <div class="li-title">${esc(n.title || 'Untitled')}${n.speaker ? ` <span class="li-speaker">· ${esc(n.speaker)}</span>` : ''}</div>
      ${snippet ? `<div class="li-snippet">${esc(snippet)}</div>` : ''}
    </a></li>`;
  }).join('');

  const msg = flash; flash = '';
  app.innerHTML = `
    <h1 class="page-title">All notes</h1>
    <p class="sub">${notes.length} ${notes.length === 1 ? 'Sunday' : 'Sundays'}</p>
    ${msg ? `<p class="msg">${esc(msg)}</p>` : ''}
    <input type="search" id="q" class="search" placeholder="Search notes, thoughts, questions, verses" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search">
    <div id="results"></div>
    <div id="browse">
      <label class="goto">Open a date <input type="date" id="goto" value="${todayId()}"></label>
      ${notes.length ? `<ul class="note-list">${items}</ul>`
        : `<p class="empty">No notes yet. Today's page is ready when you are.</p>`}
      <div class="row">
        <a class="btn quiet" href="#/import">Import old notes</a>
        <a class="btn quiet" href="#/backup">Backup &amp; Obsidian</a>
      </div>
    </div>
  `;
  app.querySelector('#goto').addEventListener('change', e => {
    if (isDateId(e.target.value)) location.hash = '#/note/' + e.target.value;
  });
  const $q = app.querySelector('#q'), $results = app.querySelector('#results'), $browse = app.querySelector('#browse');
  let timer = null, run = 0;
  const update = async () => {
    searchQ = $q.value;
    const mine = ++run;
    if (!searchQ.trim()) { $results.innerHTML = ''; $browse.hidden = false; return; }
    const html = await searchHtml(searchQ);
    if (mine !== run) return;
    $browse.hidden = true;
    $results.innerHTML = html;
  };
  $q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 150); });
  $q.addEventListener('keydown', e => { if (e.key === 'Enter') $q.blur(); });
  if (searchQ) { $q.value = searchQ; update(); }
}

/* ---------- search ---------- */

let searchQ = '';

// Searches notes (title, speaker, every line), reflections, and questions + answers.
// Typing a verse ("Acts 1:8") finds every Sunday with that verse, however it was typed.
async function searchHtml(q) {
  const [notes, refls, answers] = await Promise.all([allDocs(), db.all('reflections'), db.all('answers')]);
  notes.sort((a, b) => b.date.localeCompare(a.date) || (isJ(a.id) ? 1 : -1));
  const noteLink = n => `<a class="tg-head" href="${docHref(n.id)}">${docLabel(n)}</a>`;
  // "2 Sundays, 1 journal entry"
  const countDocs = list => {
    const j = list.filter(x => isJ(x.n.id)).length, s = list.length - j;
    return [s ? `${s} ${s === 1 ? 'Sunday' : 'Sundays'}` : '', j ? `${j} journal ${j === 1 ? 'entry' : 'entries'}` : ''].filter(Boolean);
  };

  const verse = findRefs(q).filter(r => r.valid);
  if (verse.length && q.trim().length <= verse[0].raw.length + 3) {
    const hits = [];
    for (const n of notes) {
      const body = n.body || '';
      const rs = findRefs(body).filter(r => r.valid && verse.some(v => overlaps(v, r)));
      if (rs.length) hits.push({ n, lines: [...new Set(rs.map(r => lineAround(body, r)))] });
    }
    return `<p class="sub">${esc(verse[0].label)} · ${countDocs(hits).join(', ') || '0 Sundays'}</p>`
      + (hits.length ? hits.map(h => `<section class="tgroup">${noteLink(h.n)}
          <ul class="rlist">${h.lines.map(l => `<li class="ctx">${l}</li>`).join('')}</ul></section>`).join('')
        : '<p class="empty">Not in your notes yet.</p>');
  }

  const res = searchRegexes(q);
  if (!res.length) return '';
  const has = t => res.every(re => { re.lastIndex = 0; return re.test(t || ''); });
  const any = t => res.some(re => { re.lastIndex = 0; return re.test(t || ''); });
  const mark = t => markHtml(t, res, esc);

  const sundays = [];
  for (const n of notes) {
    if (!has(`${n.title}\n${n.speaker}\n${n.body}`)) continue;
    const lines = noteLines(n).filter(l => any(l.text));
    sundays.push({ n, lines });
  }
  const rHits = refls.filter(r => has(r.text)).sort((a, b) => b.date.localeCompare(a.date));
  const aHits = answers.filter(a => a.status !== 'hidden' && has(`${a.question}\n${a.answer}`));

  const total = sundays.length + rHits.length + aHits.length;
  if (!total) return `<p class="empty">Nothing found for “${esc(q.trim())}”.</p>`;
  const bits = countDocs(sundays);
  if (rHits.length) bits.push(`${rHits.length} ${rHits.length === 1 ? 'reflection' : 'reflections'}`);
  if (aHits.length) bits.push(`${aHits.length} ${aHits.length === 1 ? 'answer' : 'answers'}`);
  const byNote = new Map(notes.map(n => [n.id, n]));

  return `<p class="sub">“${esc(q.trim())}” · ${bits.join(', ')}</p>
    ${sundays.map(s => `<section class="tgroup">${noteLink(s.n)}
      ${s.n.speaker && any(s.n.speaker) ? `<p class="r-meta">Speaker: ${mark(s.n.speaker)}</p>` : ''}
      ${s.n.title && any(s.n.title) && !s.lines.length ? `<p class="r-meta">Title: ${mark(s.n.title)}</p>` : ''}
      <ul class="rlist">${s.lines.slice(0, 5).map(l => `<li class="${l.thought && !isJ(s.n.id) ? 'is-thought' : ''}"><a href="${docHref(s.n.id)}">${mark(l.text.trim())}</a></li>`).join('')}
      ${s.lines.length > 5 ? `<li class="more">+ ${s.lines.length - 5} more lines</li>` : ''}</ul>
    </section>`).join('')}
    ${rHits.length ? `<h2 class="section">Reflections</h2>${rHits.map(r => `<section class="tgroup">
      <a class="tg-head" href="#/note/${r.noteId}">Written ${esc(fmtShort(r.date))} · about ${esc(mdLabel(r.noteId))}${byNote.get(r.noteId)?.title ? ` · ${esc(byNote.get(r.noteId).title)}` : ''}</a>
      <p class="r-text">${mark(r.text)}</p></section>`).join('')}` : ''}
    ${aHits.length ? `<h2 class="section">Questions &amp; answers</h2>${aHits.map(a => `<section class="tgroup">
      <a class="tg-head" href="#/questions">Asked ${esc(fmtShort(docDate(a.noteId)))}${a.answeredOn ? ` · answered ${esc(fmtShort(a.answeredOn))}` : ''} ${kindTag(a.noteId)}</a>
      <p class="r-q">${mark(a.question)}</p>${a.answer ? `<p class="r-text">${mark(a.answer)}</p>` : ''}</section>`).join('')}` : ''}`;
}

/* ---------- themes ---------- */

async function themeIndex() {
  const [themes, notes] = await Promise.all([getThemes(), allDocs()]);
  const members = new Map(themes.map(t => [t.id, []]));
  for (const n of notes) for (const t of noteThemes(n, themes)) members.get(t.id)?.push(n);
  return { themes, notes, members };
}

async function renderThemes() {
  const { themes, members } = await themeIndex();
  app.innerHTML = `
    <h1 class="page-title">Themes</h1>
    <p class="sub">These fill themselves in from the words in your notes. You can add or remove a theme on any note (the themes row under your notes).</p>
    <ul class="theme-list">${themes.map(t => {
      const m = members.get(t.id), j = m.filter(d => isJ(d.id)).length, n = m.length - j;
      return `<li><a href="#/theme/${encodeURIComponent(t.id)}"><b>${esc(t.name)}</b><span>${n} ${n === 1 ? 'Sunday' : 'Sundays'}${j ? ` · ${j} journal` : ''}</span></a></li>`;
    }).join('')}</ul>
    <h2 class="section">New theme</h2>
    <p class="sub">Name it with the word you'd write in your notes (like “grace” or “fear”). Notes that use it join on their own.</p>
    <div class="row"><input id="new-theme" class="search" placeholder="Theme name" autocomplete="off"><button class="btn primary" id="add-theme" type="button">Add</button></div>
    <p class="msg" id="msg"></p>
  `;
  app.querySelector('#add-theme').addEventListener('click', async () => {
    const name = app.querySelector('#new-theme').value.trim();
    if (!name) return;
    if (themes.some(t => t.name.toLowerCase() === name.toLowerCase())) { app.querySelector('#msg').textContent = 'That theme is already here.'; return; }
    const s = (await db.get('settings', 'customThemes')) || { id: 'customThemes', list: [] };
    s.list = [...(s.list || []), { id: 'c-' + uid().slice(0, 8), name }];
    s.updatedAt = Date.now();
    await db.put('settings', s);
    renderThemes();
  });
}

async function renderTheme(tid) {
  const { themes, members } = await themeIndex();
  const t = themes.find(x => x.id === tid);
  if (!t) { app.innerHTML = '<a class="back" href="#/themes">&#8249; Themes</a><p class="empty">That theme isn’t here anymore.</p>'; return; }
  const notes = members.get(t.id).sort((a, b) => b.date.localeCompare(a.date) || (isJ(a.id) ? 1 : -1));
  const [refls, answers] = await Promise.all([db.all('reflections'), db.all('answers')]);
  const ids = new Set(notes.map(n => n.id));
  const rHits = refls.filter(r => r.text.trim() && (countHits(t.re, r.text) || ids.has(r.noteId))).sort((a, b) => b.date.localeCompare(a.date));
  const aHits = answers.filter(a => a.status !== 'hidden' && countHits(t.re, `${a.question}\n${a.answer}`));
  const mark = s => markHtml(s, [t.re], esc);
  const sundays = notes.filter(n => !isJ(n.id));
  const nJ = notes.length - sundays.length;
  const thoughts = sundays.reduce((s, n) => s + noteLines(n).filter(l => l.thought).length, 0);

  app.innerHTML = `
    <a class="back" href="#/themes">&#8249; Themes</a>
    <h1 class="page-title">${esc(t.name)}</h1>
    <p class="sub">${sundays.length} ${sundays.length === 1 ? 'Sunday' : 'Sundays'}${nJ ? ` · ${nJ} journal ${nJ === 1 ? 'entry' : 'entries'}` : ''} · ${thoughts} ${thoughts === 1 ? 'thought' : 'thoughts'} · ${rHits.length} ${rHits.length === 1 ? 'reflection' : 'reflections'}</p>
    ${notes.length ? notes.map(n => {
      const j = isJ(n.id);
      const lines = noteLines(n).filter(l => countHits(t.re, l.text));
      const extra = j ? [] : noteLines(n).filter(l => l.thought && !countHits(t.re, l.text));
      const shown = lines.length ? lines : noteLines(n).filter(l => l.text.trim()).slice(0, 2);
      return `<section class="tgroup">
        <a class="tg-head" href="${docHref(n.id)}">${docLabel(n)}${!lines.length ? ' · added by you' : ''}</a>
        <ul class="rlist">${shown.map(l => `<li class="${l.thought && !j ? 'is-thought' : ''}"><a href="${docHref(n.id)}">${mark(l.text.trim())}</a></li>`).join('')}
        ${extra.map(l => `<li class="is-thought"><a href="${docHref(n.id)}">${esc(l.text.trim())}</a></li>`).join('')}</ul>
      </section>`;
    }).join('') : '<p class="empty">Nothing in this theme yet.</p>'}
    ${rHits.length ? `<h2 class="section">Reflections</h2>${rHits.map(r => `<section class="tgroup">
      <a class="tg-head" href="#/note/${r.noteId}">Written ${esc(fmtShort(r.date))} · about ${esc(mdLabel(r.noteId))}</a>
      <p class="r-text">${mark(r.text)}</p></section>`).join('')}` : ''}
    ${aHits.length ? `<h2 class="section">Questions &amp; answers</h2>${aHits.map(a => `<section class="tgroup">
      <a class="tg-head" href="#/questions">Asked ${esc(fmtShort(docDate(a.noteId)))} ${kindTag(a.noteId)}</a>
      <p class="r-q">${mark(a.question)}</p>${a.answer ? `<p class="r-text">${mark(a.answer)}</p>` : ''}</section>`).join('')}` : ''}
    ${t.custom ? '<button class="link-btn muted" type="button" id="del-theme">Delete this theme</button>' : ''}
  `;
  app.querySelector('#del-theme')?.addEventListener('click', async () => {
    if (!confirm(`Delete the theme “${t.name}”? Your notes don't change.`)) return;
    const s = await db.get('settings', 'customThemes');
    s.list = (s.list || []).filter(x => x.id !== t.id);
    s.updatedAt = Date.now();
    await db.put('settings', s);
    location.hash = '#/themes';
  });
}

/* ---------- my thoughts ---------- */

async function renderThoughts() {
  const notes = (await db.all('notes')).sort((a, b) => b.id.localeCompare(a.id));
  const groups = notes.map(n => ({ n, lines: noteLines(n).filter(l => l.thought) })).filter(g => g.lines.length);
  const total = groups.reduce((s, g) => s + g.lines.length, 0);
  app.innerHTML = `
    <h1 class="page-title">My Thoughts</h1>
    <p class="sub">${total} ${total === 1 ? 'thought' : 'thoughts'}${groups.length ? ` from ${groups.length} ${groups.length === 1 ? 'Sunday' : 'Sundays'}` : ''}.
      Lines with a question mark, or with I, me or my, are marked for you. If one isn't yours, tap its bar in the note to unmark it.</p>
    ${groups.length ? groups.map(g => `
      <section class="tgroup">
        <a class="tg-head" href="#/note/${g.n.id}">${esc(fmtShort(g.n.id))}${g.n.title ? ` · ${esc(g.n.title)}` : ''}</a>
        <ul class="tlist">${g.lines.map(l => `
          <li${l.question ? ' class="q"' : ''}><a href="#/note/${g.n.id}">${esc(l.text.trim())}</a></li>`).join('')}
        </ul>
      </section>`).join('') : '<p class="empty">No thoughts marked yet. They show up here as you write.</p>'}
  `;
}

/* ---------- questions ---------- */

let qFilter = 'open';

async function renderQuestions() {
  // Sunday notes and journal entries both (a journal entry's id is 'j:YYYY-MM-DD').
  const notes = (await allDocs()).sort((a, b) => b.date.localeCompare(a.date));
  const byId = new Map(notes.map(n => [n.id, n]));
  const recs = new Map((await db.all('answers')).map(r => [r.id, r]));
  const items = [];
  const seen = new Set();
  for (const n of notes) {
    for (const l of noteLines(n)) {
      if (!l.question) continue;
      const id = answerId(n.id, l.key);
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({ id, noteId: n.id, note: n, text: l.text.trim(), rec: recs.get(id) });
    }
  }
  // If a question was lightly edited in its note, its answer follows the new wording.
  const wordSet = s => new Set(s.toLowerCase().match(/[a-z']+/g) || []);
  const similar = (a, b) => {
    const A = wordSet(a), B = wordSet(b);
    const both = [...A].filter(w => B.has(w)).length;
    return both / Math.max(1, new Set([...A, ...B]).size) >= 0.6;
  };
  for (const it of items) {
    if (it.rec) continue;
    const old = [...recs.values()].find(r => r.noteId === it.noteId && !seen.has(r.id) && similar(r.question, it.text));
    if (!old) continue;
    const moved = { ...old, id: it.id, question: it.text, updatedAt: Date.now() };
    await db.put('answers', moved);
    await db.del('answers', old.id);
    recs.delete(old.id);
    recs.set(moved.id, moved);
    it.rec = moved;
  }

  // An answer is never lost: if its question was changed a lot in the note, it still shows here.
  for (const r of recs.values()) {
    if (seen.has(r.id) || (!r.answer && r.status !== 'answered')) continue;
    items.push({ id: r.id, noteId: r.noteId, note: byId.get(r.noteId), text: r.question, rec: r, orphan: true });
  }
  items.sort((a, b) => docDate(b.noteId).localeCompare(docDate(a.noteId)) || (isJ(a.noteId) ? 1 : -1));
  const status = it => it.rec?.status || 'open';
  const count = s => items.filter(it => status(it) === s).length;
  const shown = items.filter(it => qFilter === 'all' ? status(it) !== 'hidden' : status(it) === qFilter);
  const tab = (key, label, n) => `<button type="button" class="seg${qFilter === key ? ' on' : ''}" data-filter="${key}">${label}${n != null ? ` <span>${n}</span>` : ''}</button>`;
  const nHidden = count('hidden');

  app.innerHTML = `
    <h1 class="page-title">Questions</h1>
    <p class="sub">Every line with a question mark, from Sunday notes and your journal. Each one stays where you wrote it too.</p>
    <div class="segs">
      ${tab('open', 'Open', count('open'))}${tab('answered', 'Answered', count('answered'))}${tab('all', 'All', items.length - nHidden)}
    </div>
    ${shown.length ? `<ul class="qlist">${shown.map(qItem).join('')}</ul>`
      : `<p class="empty">${qFilter === 'answered' ? 'No answered questions yet.' : qFilter === 'hidden' ? 'Nothing hidden.' : 'No open questions.'}</p>`}
    ${nHidden && qFilter !== 'hidden' ? `<button class="link-btn" type="button" data-filter="hidden">${nHidden} hidden (not my questions) · show</button>` : ''}
  `;

  function qItem(it) {
    const r = it.rec;
    const st = status(it);
    return `<li class="qitem${st === 'answered' ? ' done' : ''}" data-id="${esc(it.id)}">
      <div class="q-text">${esc(it.text)}</div>
      <a class="q-from" href="${docHref(it.noteId)}">${isJ(it.noteId) ? 'From your journal' : 'Asked'} ${esc(fmtShort(docDate(it.noteId)))}${it.note?.title ? ` · ${esc(it.note.title)}` : ''}${it.orphan ? ` · since changed in the ${isJ(it.noteId) ? 'entry' : 'note'}` : ''} ${kindTag(it.noteId)}</a>
      <div class="q-ans">
        ${r?.answer ? `
          <div class="ans-date">Thought about ${esc(fmtShort(r.answeredOn))}</div>
          <p class="ans-text">${esc(r.answer)}</p>
          <button class="link-btn" type="button" data-act="edit">Edit answer</button>`
        : `<button class="link-btn" type="button" data-act="edit">+ Write an answer</button>`}
      </div>
      <div class="q-actions">
        ${st === 'answered' ? '<button class="btn small" type="button" data-act="reopen">Reopen</button>'
          : st === 'hidden' ? '<button class="btn small" type="button" data-act="reopen">Unhide</button>'
          : '<button class="btn small" type="button" data-act="answered">Mark answered</button>'}
        ${st === 'open' ? '<button class="link-btn muted" type="button" data-act="hide">Not my question</button>' : ''}
      </div>
    </li>`;
  }

  async function save(it, patch) {
    const now = Date.now();
    const rec = { id: it.id, noteId: it.noteId, question: it.text, answer: '', status: 'open', createdAt: now, ...it.rec, ...patch, updatedAt: now };
    await db.put('answers', rec);
    it.rec = rec;
  }

  app.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => { qFilter = b.dataset.filter; renderQuestions(); }));
  app.querySelectorAll('.qitem').forEach(li => {
    const it = items.find(x => x.id === li.dataset.id);
    li.addEventListener('click', async e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'answered') { await save(it, { status: 'answered', statusOn: todayId() }); return renderQuestions(); }
      if (act === 'reopen') { await save(it, { status: 'open' }); return renderQuestions(); }
      if (act === 'hide') { await save(it, { status: 'hidden' }); return renderQuestions(); }
      if (act === 'edit') {
        const box = li.querySelector('.q-ans');
        box.innerHTML = `<textarea class="niv-in" rows="3" placeholder="What you think now. It gets today's date, separate from the sermon date."></textarea>
          <button class="btn small" type="button" data-act="save">Save answer</button>
          <button class="link-btn muted" type="button" data-act="cancel">Cancel</button>`;
        const ta = box.querySelector('textarea');
        ta.value = it.rec?.answer || '';
        ta.focus();
      }
      if (act === 'cancel') return renderQuestions();
      if (act === 'save') {
        const answer = li.querySelector('textarea').value.trim();
        await save(it, answer ? { answer, answeredOn: todayId() } : { answer: '' });
        return renderQuestions();
      }
    });
  });
}

/* ---------- import old notes ---------- */

let flash = '';

async function renderImport() {
  app.innerHTML = `
    <a class="back" href="#/notes">&#8249; All notes</a>
    <h1 class="page-title">Import old notes</h1>
    <p class="sub">Paste all your old notes at once, or choose a text file. The app splits them into Sundays at each date line, like “May 24th 2026”, “-July 5”, “11/22” or “Sep 20th- Lifting hands”. A title on the same line as the date goes in the title field. Nothing is saved until you check the list.</p>
    <label class="goto">Year for dates without one <input id="year" type="number" inputmode="numeric" value="2026" min="2000" max="2100"></label>
    <textarea id="paste" class="paste" placeholder="Paste your notes here…" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
    <div class="row">
      <button class="btn" id="pick" type="button">Choose a file</button>
      <button class="btn primary" id="scan" type="button">Find Sundays</button>
    </div>
    <input type="file" id="file" accept=".txt,.md,text/plain,text/markdown" hidden>
    <p class="msg" id="msg" aria-live="polite"></p>
    <div id="preview"></div>
  `;
  const $paste = app.querySelector('#paste');
  const $msg = app.querySelector('#msg');
  const $preview = app.querySelector('#preview');
  const $file = app.querySelector('#file');
  let split = null, existing = new Map();

  app.querySelector('#pick').addEventListener('click', () => $file.click());
  $file.addEventListener('change', async () => {
    const f = $file.files[0];
    $file.value = '';
    if (!f) return;
    $paste.value = await f.text();
    scan();
  });
  app.querySelector('#scan').addEventListener('click', scan);

  async function scan() {
    $msg.textContent = '';
    if (!$paste.value.trim()) { $msg.textContent = 'Paste your notes first.'; $preview.innerHTML = ''; return; }
    const year = parseInt(app.querySelector('#year').value, 10) || 2026;
    split = splitNotes($paste.value, year);
    existing = new Map((await db.all('notes')).map(n => [n.id, n]));
    if (!split.parts.length) {
      $msg.textContent = 'No date lines found. Each Sunday should start with a line like “May 24th” or “11/22”.';
      $preview.innerHTML = '';
      return;
    }
    drawPreview();
    $preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function drawPreview() {
    const { notes, leftover } = buildNotes(split);
    const off = split.parts.filter(p => !p.checked).length;
    const rows = split.parts.map((p, i) => {
      const first = p.lines.find(l => l.trim()) || '';
      const count = p.lines.filter(l => l.trim()).length;
      return `<li class="imp${p.checked ? '' : ' off'}">
        <label>
          <input type="checkbox" data-i="${i}" ${p.checked ? 'checked' : ''}>
          <div>
            <div class="li-date">${esc(fmtShort(p.id))}
              ${p.sunday ? '' : '<span class="flag">not a Sunday</span>'}
              ${existing.has(p.id) ? '<span class="flag">already has a note</span>' : ''}</div>
            <div class="li-title">${esc(p.title || 'No title')}</div>
            <div class="li-snippet">Line ${p.lineNo}: “${esc(p.raw.trim())}”</div>
            ${first ? `<div class="li-snippet">${esc(first.trim().slice(0, 90))} · ${count} ${count === 1 ? 'line' : 'lines'}</div>` : ''}
          </div>
        </label>
      </li>`;
    }).join('');
    $preview.innerHTML = `
      <h2 class="section">${notes.length} ${notes.length === 1 ? 'Sunday' : 'Sundays'} found</h2>
      <p class="sub">Untick a line if it isn't really a new Sunday. Its text stays with the Sunday above it.${off ? ` ${off} unticked.` : ''}
        If a date already has a note, the old text is added below it. Nothing is replaced.</p>
      ${leftover ? (n => `<p class="warn">There is text before the first date (${n} ${n === 1 ? 'line' : 'lines'}). It will go at the top of the first Sunday so nothing is lost.</p>`)(leftover.split('\n').filter(l => l.trim()).length) : ''}
      <ul class="imp-list">${rows}</ul>
      <button class="btn primary wide" id="go" type="button" ${notes.length ? '' : 'disabled'}>Import ${notes.length} ${notes.length === 1 ? 'Sunday' : 'Sundays'}</button>
    `;
    $preview.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', () => {
      split.parts[+cb.dataset.i].checked = cb.checked;
      drawPreview();
    }));
    $preview.querySelector('#go').addEventListener('click', doImport);
  }

  async function doImport() {
    const { notes, leftover } = buildNotes(split);
    if (leftover && notes.length) notes[0].body = [leftover, notes[0].body].filter(Boolean).join('\n\n');
    let added = 0, merged = 0, same = 0;
    try {
      for (const n of notes) {
        if (!n.title && !n.body.trim()) continue;
        const now = Date.now();
        const ex = await db.get('notes', n.id);
        const exBody = (ex?.body || '').trim();
        if (!ex) {
          await db.put('notes', { id: n.id, title: n.title, speaker: '', body: n.body, createdAt: now, updatedAt: now, source: 'import' });
          added++;
        } else if (n.body.trim() && exBody.includes(n.body.trim())) {
          same++;
        } else {
          const body = !exBody ? n.body : !n.body.trim() ? ex.body : `${ex.body.trimEnd()}\n\n--- Imported ---\n${n.body}`;
          await db.put('notes', { ...ex, title: ex.title || n.title, body, updatedAt: now });
          merged++;
        }
      }
    } catch (err) {
      console.error(err);
      $msg.textContent = 'Import stopped: ' + err.message;
      return;
    }
    flash = `Imported ${added} new ${added === 1 ? 'Sunday' : 'Sundays'}`
      + (merged ? `, added text to ${merged} existing` : '')
      + (same ? `, ${same} already imported` : '') + '.';
    location.hash = '#/notes';
  }
}

/* ---------- backup ---------- */

// On iPhone: the share sheet (Save to Files / iCloud Drive). On a computer: a download.
// Returns false if you cancelled.
async function saveFile(file) {
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

async function renderBackup() {
  const [nNotes, nRefs, last, persisted, nJournal] = await Promise.all([
    db.count('notes'), db.count('reflections'), db.get('settings', 'lastBackup'),
    navigator.storage?.persisted ? navigator.storage.persisted() : Promise.resolve(null),
    db.count('journal'),
  ]);
  const nMem = await db.count('memorize');

  app.innerHTML = `
    <a class="back" href="#/notes">&#8249; All notes</a>
    <h1 class="page-title">Backup &amp; export</h1>
    <p class="sub">Everything lives on this phone and works with no internet. Save a backup file now and then (to Files or iCloud Drive) so your notes are safe if the phone is lost.</p>

    <div class="card">
      <div class="stat"><b>${nNotes}</b> ${nNotes === 1 ? 'note' : 'notes'}</div>
      <div class="stat"><b>${nRefs}</b> ${nRefs === 1 ? 'reflection' : 'reflections'}</div>
      <div class="stat"><b>${nJournal}</b> journal ${nJournal === 1 ? 'entry' : 'entries'}</div>
      <div class="stat"><b>${nMem}</b> ${nMem === 1 ? 'verse' : 'verses'} memorizing</div>
      <div class="last">Last backup: ${last ? esc(new Date(last.at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })) : 'never'}</div>
    </div>
    <button class="btn primary wide" id="export" type="button">Back up everything</button>

    <h2 class="section">Restore</h2>
    <p class="sub">Bring notes in from a backup file. Nothing on this phone is deleted. If the same Sunday is in both, the most recent edit is kept.</p>
    <button class="btn wide" id="import" type="button">Import backup</button>
    <input type="file" id="file" accept=".json,application/json" hidden>
    <p class="msg" id="msg" aria-live="polite"></p>

    <h2 class="section">Send to Obsidian</h2>
    <p class="sub">One Markdown file per Sunday, named by date, all in one zip. Verses become [[links]], themes become #tags, and your thoughts, questions and reflections get their own sections. Journal entries go in their own “Journal” folder. Unzip it and drop both folders into your vault.</p>
    <button class="btn wide" id="obsidian" type="button">Export to Obsidian</button>
    <p class="msg" id="obs-msg" aria-live="polite"></p>

    <h2 class="section">Storage</h2>
    <p class="sub" id="persist">${persisted === true ? 'This browser has agreed to keep the app’s data and not clear it on its own.'
      : persisted === false ? 'Add this app to your Home Screen (Share → Add to Home Screen) so iPhone keeps its data.'
      : ''}</p>
  `;

  const $msg = app.querySelector('#msg');
  app.querySelector('#export').addEventListener('click', async () => {
    try {
      const data = await db.exportAll();
      const json = JSON.stringify({ app: 'bible-wiki', version: 1, exportedAt: new Date().toISOString(), data }, null, 1);
      const name = `bible-wiki-backup-${todayId()}.json`;
      const file = new File([json], name, { type: 'application/json' });
      if (!(await saveFile(file))) return;
      await db.put('settings', { id: 'lastBackup', at: Date.now(), updatedAt: Date.now() });
      renderBackup().then(() => { app.querySelector('#msg').textContent = `Backup saved: ${name}`; });
    } catch (err) {
      console.error(err);
      $msg.textContent = 'Backup failed: ' + err.message;
    }
  });

  app.querySelector('#obsidian').addEventListener('click', async () => {
    const $m = app.querySelector('#obs-msg');
    try {
      const [notes, themes, refls, answers] = await Promise.all([db.all('notes'), getThemes(), db.all('reflections'), db.all('answers')]);
      const ans = new Map(answers.map(a => [a.id, a]));
      const files = notes.filter(n => (n.body || '').trim() || (n.title || '').trim()).map(n => ({
        name: `Sermon Notes/${n.id}.md`,
        text: noteToMarkdown(n, {
          themes: noteThemes(n, themes),
          lines: noteLines(n),
          refsIn: findRefs,
          reflections: refls.filter(r => r.noteId === n.id),
          answers: ans,
          answerIdOf: l => answerId(n.id, l.key),
          fmt: fmtShort,
        }),
      }));
      const nSun = files.length;
      for (const e of await db.all('journal')) {
        const body = journalBody(e);
        if (!body.trim()) continue;
        files.push({
          name: `Journal/${e.id}.md`,
          text: journalToMarkdown(e, {
            themes: noteThemes({ title: '', body }, themes),
            lines: noteLines({ body }),
            refsIn: findRefs,
            answers: ans,
            answerIdOf: l => answerId(JP + e.id, l.key),
            fmt: fmtShort,
          }),
        });
      }
      if (!files.length) { $m.textContent = 'No notes to export yet.'; return; }
      const nJ = files.length - nSun;
      const name = `bible-wiki-obsidian-${todayId()}.zip`;
      const saved = await saveFile(new File([makeZip(files)], name, { type: 'application/zip' }));
      if (saved) $m.textContent = `Saved ${nSun} ${nSun === 1 ? 'Sunday' : 'Sundays'}${nJ ? ` and ${nJ} journal ${nJ === 1 ? 'entry' : 'entries'}` : ''}: ${name}`;
    } catch (err) {
      console.error(err);
      $m.textContent = 'Export failed: ' + err.message;
    }
  });

  const $file = app.querySelector('#file');
  app.querySelector('#import').addEventListener('click', () => $file.click());
  $file.addEventListener('change', async () => {
    const f = $file.files[0];
    $file.value = '';
    if (!f) return;
    let parsed;
    try { parsed = JSON.parse(await f.text()); } catch { $msg.textContent = 'That file is not a Bible Wiki backup.'; return; }
    if (!parsed || parsed.app !== 'bible-wiki' || typeof parsed.data !== 'object') {
      $msg.textContent = 'That file is not a Bible Wiki backup.';
      return;
    }
    const plan = await db.planImport(parsed.data);
    const n = plan.add.length + plan.update.length;
    if (!n) { $msg.textContent = 'Nothing new in that backup. Everything is already here.'; return; }
    const ok = confirm(`From ${f.name}:\n• ${plan.add.length} new item(s) will be added\n• ${plan.update.length} item(s) will be updated with newer edits\n• ${plan.same} already up to date\n\nNothing will be deleted. Continue?`);
    if (!ok) return;
    try {
      await db.applyImport(plan);
      await renderBackup();
      app.querySelector('#msg').textContent = `Imported ${n} item(s).`;
    } catch (err) {
      console.error(err);
      $msg.textContent = 'Import failed: ' + err.message;
    }
  });
}

/* ---------- start ---------- */

if ('serviceWorker' in navigator) {
  const hadOld = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    // A Home Screen app on iPhone often resumes instead of reloading, so look
    // for an update each time you come back to it.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch(console.error);
  // When an update is ready, save everything and reload once so you see it,
  // but never in the middle of typing: then it waits until you next open the app.
  let pending = false;
  const reloadNow = () => flushAll().then(() => location.reload());
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadOld || pending) return;
    pending = true;
    if (document.body.classList.contains('typing') || sheetEl) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reloadNow();
      }, { once: true });
    } else reloadNow();
  });
}
navigator.storage?.persist?.().catch(() => {});

initVerses({ db, esc, uid, todayId, addDays, fmtShort, autosize, makeSaver, showSheet, closeSheet, allDocs, docHref, docLabel, findRefs, overlaps });
addEventListener('hashchange', route);
recoverDrafts().catch(console.error).finally(route);
