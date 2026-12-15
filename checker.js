// Wrong-verse check. Two jobs:
// 1. A reference that can't exist (Psalms 39:18): suggest real verses with nearby numbers.
// 2. A reference that exists but doesn't fit what you wrote next to it
//    (Psalms 36:5 next to "confession"): mark it softly as "maybe".
// Suggestions are ranked by how many of your words appear in the verse (rare words count
// more than common ones like "Lord") and by how small the number change is.
// Nothing here ever changes your text.

import { BOOKS } from './books.js';
import { findRefs, refKey, refLabel, loadBSB } from './verses.js';

const STOP = new Set(`a an the and or but if then so of to in on at by for from with into onto upon out up down over under
about as is are was were be been being am do does did done have has had having will shall would should can could may might must
i me my mine myself you your yours we us our ours he him his she her hers it its they them their theirs this that these those
who whom whose which what when where why how all any each every some no not nor only own same than too very just also
there here again once more most other such both few s t don now let said says say one two three verse verses chapter ch v vs
like get got go going went come came really thing things way even still yet well back much many make made know`.split(/\s+/));

const SUFFIXES = ['ations', 'ation', 'ings', 'ing', 'ions', 'ion', 'ness', 'ments', 'ment', 'edly', 'ied', 'ies', 'ed', 'es', 'ly', 's'];

export function stem(word) {
  let w = word.toLowerCase().replace(/'s$/, '').replace(/[^a-z]/g, '');
  for (const s of SUFFIXES) {
    if (w.endsWith(s) && w.length - s.length >= 3) {
      if (s === 's' && w.endsWith('ss')) break;
      w = w.slice(0, -s.length) + (s === 'ies' || s === 'ied' ? 'y' : '');
      break;
    }
  }
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

// Returns Map stem -> one original word (for showing "matches confess").
function words(text) {
  const out = new Map();
  for (const raw of text.match(/[A-Za-z']+/g) || []) {
    const lw = raw.toLowerCase().replace(/'s$/, '');
    if (lw.length < 3 || STOP.has(lw)) continue;
    const s = stem(lw);
    if (s.length >= 3 && !STOP.has(s) && !out.has(s)) out.set(s, lw);
  }
  return out;
}

let idfPromise = null;
function loadIdf() {
  if (!idfPromise) {
    idfPromise = loadBSB().then(bsb => {
      const df = new Map();
      let n = 0;
      for (const code in bsb) for (const ch of bsb[code]) for (const t of ch) {
        if (!t) continue;
        n++;
        for (const s of words(t).keys()) df.set(s, (df.get(s) || 0) + 1);
      }
      return { bsb, df, n };
    }).catch(e => { idfPromise = null; throw e; });
  }
  return idfPromise;
}

const idf = (ix, s) => Math.log(ix.n / (1 + (ix.df.get(s) || 0)));

function passageText(ix, r) {
  const ch = ix.bsb[BOOKS[r.book].code][r.c - 1] || [];
  if (r.v1 == null) return '';
  const out = [];
  for (let v = r.v1; v <= (r.v2 || r.v1); v++) out.push(ch[v - 1] || '');
  return out.join(' ');
}

// Score: sum of rarity of your words found in the verse.
function score(ix, ctx, r) {
  const vw = words(passageText(ix, r));
  let sc = 0;
  const hit = [];
  for (const [s, orig] of ctx) if (vw.has(s)) { sc += idf(ix, s); hit.push(orig); }
  return { sc, hit };
}

// Numbers you might have meant: off by one or two, one digit wrong, missing,
// extra, or two digits swapped.
function nearNumbers(n, max) {
  const out = new Map();
  const add = (x, cost) => {
    if (!Number.isInteger(x) || x < 1 || x > max || x === n) return;
    if (!out.has(x) || out.get(x) > cost) out.set(x, cost);
  };
  add(n - 1, 1); add(n + 1, 1); add(n - 2, 2); add(n + 2, 2);
  const s = String(n);
  const num = t => (t && t[0] !== '0' ? +t : NaN);
  for (let i = 0; i < s.length; i++) {
    add(num(s.slice(0, i) + s.slice(i + 1)), 1);
    for (let d = 0; d <= 9; d++) add(num(s.slice(0, i) + d + s.slice(i + 1)), 1);
    if (i < s.length - 1) add(num(s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2)), 1);
  }
  for (let i = 0; i <= s.length; i++) for (let d = 0; d <= 9; d++) add(num(s.slice(0, i) + d + s.slice(i)), 1);
  return out;
}

function candidates(r) {
  const b = BOOKS[r.book];
  const out = [];
  const span = r.v2 ? r.v2 - r.v1 : 0;
  const push = (c, v1, cost) => {
    if (c < 1 || c > b.v.length) return;
    if (v1 != null && (v1 < 1 || v1 + span > b.v[c - 1])) return;
    const cand = { book: r.book, c, v1, v2: v1 != null && span ? v1 + span : null };
    cand.key = refKey(cand);
    cand.label = refLabel(cand);
    if (cand.key !== r.key) out.push({ ref: cand, cost });
  };
  // Change the chapter, keep the verse.
  for (const [c, cost] of nearNumbers(r.c, b.v.length)) push(c, r.v1, cost);
  // Keep the chapter, change the verse.
  if (r.v1 != null && r.c <= b.v.length) {
    for (const [v, cost] of nearNumbers(r.v1, b.v[r.c - 1])) push(r.c, v, cost);
  }
  return out;
}

// The words you wrote around a reference: its own line (minus any references) and the next line.
function contextOf(text, r) {
  const s = text.lastIndexOf('\n', r.start - 1) + 1;
  let e = text.indexOf('\n', r.end);
  if (e < 0) e = text.length;
  let line = text.slice(s, e);
  for (const x of findRefs(line).reverse()) line = line.slice(0, x.start) + ' ' + line.slice(x.end);
  // The next line counts too, unless it has its own verse (then its words belong to that one).
  let next = e < text.length ? text.slice(e + 1).split('\n')[0] : '';
  if (findRefs(next).length) next = '';
  return words(line + ' ' + next);
}

const MAYBE_MIN = 4.5;   // how strong a better match must be before a real verse gets a "maybe"

// A real verse only gets a "maybe" when another verse clearly fits better.
// Same chapter needs 2 of your words to match, because notes often name the
// story around a verse ("Nicodemus" next to John 3:16).
function clearlyBetter(c, r) {
  if (c.sc < MAYBE_MIN) return false;
  return c.ref.c !== r.c || c.hit.length >= 2;
}

// Full analysis for one reference (used by the verse card).
export async function analyze(text, r) {
  const ix = await loadIdf();
  const ctx = contextOf(text, r);
  const own = r.valid && r.v1 != null ? score(ix, ctx, r) : { sc: 0, hit: [] };
  const list = candidates(r).map(c => {
    const { sc, hit } = score(ix, ctx, c.ref);
    const closeness = Math.abs((c.ref.c * 200 + (c.ref.v1 || 0)) - (r.c * 200 + (r.v1 || 0)));
    return { ...c, sc, hit, rank: sc - 0.5 * c.cost, closeness };
  });
  const matched = list.filter(c => c.sc > 0).sort((a, b) => b.rank - a.rank || a.closeness - b.closeness);
  let suggestions;
  if (matched.length) suggestions = matched.slice(0, 3);
  else if (!r.valid) suggestions = list.sort((a, b) => a.cost - b.cost || a.closeness - b.closeness).slice(0, 4);
  else suggestions = [];
  const maybe = r.valid && r.v1 != null && ctx.size > 0 && own.sc === 0 && matched.some(c => clearlyBetter(c, r));
  for (const s of suggestions) s.text = passageText(ix, s.ref);
  return { maybe, suggestions: r.valid && !maybe ? [] : suggestions, ownHit: own.hit, context: [...ctx.values()] };
}

// Quick pass over a whole note: which real references look like they don't fit?
export async function findMaybes(text, refs) {
  const ix = await loadIdf();
  return refs.map(r => {
    if (!r.valid || r.v1 == null) return false;
    const ctx = contextOf(text, r);
    if (!ctx.size || score(ix, ctx, r).sc > 0) return false;
    return candidates(r).some(c => clearlyBetter({ ...c, ...score(ix, ctx, c.ref) }, r));
  });
}
