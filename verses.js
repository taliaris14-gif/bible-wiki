// Finds Bible references in messy, typed-in-church text.
// Handles: Isiah 12;2 · Hebrewss 10:23 · Hebrews 415 · 1 Peter 1;3-5 · Psalms 90:1-2
//          Psalm 139 23-24 · Matthew chapter 23:23 · James chapter 1 2-3 · Psalms 103 · Acts 2
// It never changes the text. It only reports where references are and what they point to.

import { BOOKS } from './books.js';

const ALIAS = new Map();      // 'hebrews' -> book index
const FUZZY = [];             // [key, index] for spelling-mistake matching
BOOKS.forEach((b, i) => {
  for (const a of b.aliases) {
    ALIAS.set(a, i);
    if (a.replace(/^\d/, '').length >= 4) FUZZY.push([a, i]);
  }
});

// Book words that are also everyday words or names: only count them when capitalized
// (or when they have a number in front, like "1 John").
const NEEDS_CAP = new Set(['numbers', 'num', 'judges', 'ruth', 'job', 'song', 'songs', 'dan', 'mark', 'john',
  'acts', 'act', 'james', 'jude', 'revelation', 'revelations', 'ex', 'mat', 'lam', 'hab', 'col', 'gal', 'tit',
  'hag', 'mal', 'joel', 'amos', 'jon', 'mic', 'rev', 'luke', 'est', 'pro', 'ps']);

const PREFIX = { '1': '1', '2': '2', '3': '3', '1st': '1', '2nd': '2', '3rd': '3', i: '1', ii: '2', iii: '3', first: '1', second: '2', third: '3' };

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

function findBook(prefix, word) {
  const w = word.toLowerCase().replace(/\s+/g, '');
  const key = (prefix || '') + w;
  if (ALIAS.has(key)) {
    if (!prefix && NEEDS_CAP.has(w) && word[0] !== word[0].toUpperCase()) return -1;
    return ALIAS.get(key);
  }
  // Spelling mistakes ("Isiah", "Hebrewss"): only for longer, capitalized words.
  if (w.length < 5 || (!prefix && word[0] !== word[0].toUpperCase())) return -1;
  const max = w.length >= 8 ? 2 : 1;
  let best = -1, bestD = 99, tie = false;
  for (const [a, i] of FUZZY) {
    if (!a.startsWith(prefix || '') || (!prefix && /^\d/.test(a))) continue;
    const d = editDistance(key, a);
    if (d < bestD) { best = i; bestD = d; tie = false; }
    else if (d === bestD && i !== best) tie = true;
  }
  return bestD <= max && !tie ? best : -1;
}

// Spaces only ([ \t]), never line breaks, so a reference always stays on one line.
const RE = /(^|[^A-Za-z0-9])(?:(1st|2nd|3rd|[123])[ \t]*|(iii|ii|i|first|second|third)[ \t]+)?([A-Za-z]+(?:[ \t]+of[ \t]+(?:Solomon|Songs))?)\.?[ \t]*(?:(?:chapter|chap|ch)\.?[ \t]*)?(\d{1,6})(?!\d)(?:([ \t]*[:;.][ \t]*|[ \t]+(?:v|vs|verse|verses)\.?[ \t]*|[ \t]+)(\d{1,3})(?!\d)(?:[ \t]*[-–—][ \t]*(\d{1,3})(?!\d))?)?/gi;

// Returns a list of references found in the text:
// { start, end, raw, book, c, v1, v2, valid, problem, key, label }
export function findRefs(text) {
  const out = [];
  RE.lastIndex = 0;
  let m;
  while ((m = RE.exec(text))) {
    const lead = m[1].length;
    const start = m.index + lead;
    const p = m[2] || m[3];
    const pre = p ? PREFIX[p.toLowerCase()] : '';
    const bi = findBook(pre, m[4]);
    // Not a book: step forward one character and keep looking, so a near-miss
    // like "verse 1" can't swallow the start of a real reference after it.
    if (bi < 0) { RE.lastIndex = m.index + 1; continue; }
    const book = BOOKS[bi];
    let raw = m[0].slice(lead);
    let c = +m[5], v1 = m[7] ? +m[7] : null, v2 = m[8] ? +m[8] : null;
    const end = start + raw.length;

    if (v1 == null) {
      if (book.v.length === 1 && c <= book.v[0] && c !== 1) {
        // One-chapter book: "Jude 3" means verse 3.
        v1 = c; c = 1;
      } else if (c > book.v.length && String(c).length >= 2) {
        // Missing colon: "Hebrews 415" -> 4:15. Keep the split that exists.
        const s = String(c);
        let pick = null;
        for (let k = s.length - 1; k >= 1; k--) {
          const cc = +s.slice(0, k), vv = +s.slice(k);
          if (s[k] === '0' && s.length - k > 1) continue;
          if (cc >= 1 && cc <= book.v.length && vv >= 1 && vv <= book.v[cc - 1]) { pick = [cc, vv]; break; }
        }
        if (pick) [c, v1] = pick;
      }
    }

    const ref = { start, end, raw, book: bi, c, v1, v2 };
    check(ref);
    out.push(ref);
  }
  return out;
}

function check(ref) {
  const b = BOOKS[ref.book];
  ref.valid = true;
  ref.problem = '';
  if (ref.c < 1 || ref.c > b.v.length) {
    ref.valid = false;
    ref.problem = `${b.name} has ${b.v.length} ${b.v.length === 1 ? 'chapter' : 'chapters'}.`;
  } else if (ref.v1 != null) {
    const n = b.v[ref.c - 1];
    const top = Math.max(ref.v1, ref.v2 || 0);
    if (ref.v1 < 1 || top > n) {
      ref.valid = false;
      ref.problem = `${chapterName(b, ref.c)} has ${n} verses.`;
    } else if (ref.v2 != null && ref.v2 < ref.v1) {
      ref.v2 = null;
    } else if (ref.v2 === ref.v1) ref.v2 = null;
  }
  ref.key = refKey(ref);
  ref.label = refLabel(ref);
}

function chapterName(b, c) {
  return `${b.code === 'PSA' ? 'Psalm' : b.name} ${c}`;
}

export function refKey(r) {
  const b = BOOKS[r.book];
  return r.v1 == null ? `${b.code}.${r.c}` : `${b.code}.${r.c}.${r.v1}${r.v2 ? '-' + r.v2 : ''}`;
}

export function refLabel(r) {
  const b = BOOKS[r.book];
  if (b.v.length === 1 && r.v1 != null) return `${b.name} ${r.v1}${r.v2 ? '–' + r.v2 : ''}`;
  const name = b.code === 'PSA' ? 'Psalm' : b.name;
  return r.v1 == null ? `${name} ${r.c}` : `${name} ${r.c}:${r.v1}${r.v2 ? '–' + r.v2 : ''}`;
}

export function youVersionUrl(r) {
  return `https://www.bible.com/bible/111/${refKey(r)}.NIV`;
}

// Do two references share any verse? (A whole chapter overlaps every verse in it.)
export function overlaps(a, b) {
  if (a.book !== b.book || a.c !== b.c) return false;
  if (a.v1 == null || b.v1 == null) return true;
  const a2 = a.v2 || a.v1, b2 = b.v2 || b.v1;
  return a.v1 <= b2 && b.v1 <= a2;
}

/* ---------- BSB text (loaded only when first needed) ---------- */

let bsbPromise = null;
export function loadBSB() {
  if (!bsbPromise) {
    bsbPromise = fetch('bsb.json').then(r => {
      if (!r.ok) throw new Error('Bible text not available');
      return r.json();
    }).catch(e => { bsbPromise = null; throw e; });
  }
  return bsbPromise;
}

// Returns [{ v, text }] for the reference (whole chapter when no verse given).
export async function bsbVerses(r) {
  const bsb = await loadBSB();
  const ch = bsb[BOOKS[r.book].code][r.c - 1] || [];
  const from = r.v1 || 1, to = r.v1 == null ? ch.length : (r.v2 || r.v1);
  const out = [];
  for (let v = from; v <= to && v <= ch.length; v++) out.push({ v, text: ch[v - 1] });
  return out;
}
