// Themes that fill themselves in from the words in a note.
// A note joins a built-in theme when its words match at least twice (or once in the title),
// and one of your own themes when its word shows up once.
// You can also add a theme to a note yourself (note.themes) or remove a suggested one
// (note.noThemes). Your own new themes live in settings ('customThemes').

const W = s => new RegExp(String.raw`(^|[^A-Za-z])(?:${s})(?![A-Za-z])`, 'gi');

export const BUILTIN = [
  { id: 'water', name: 'Wells & living water',
    re: W(String.raw`wells|living water|waters?|thirst\w*|fountains?|cisterns?|springs? of|streams?|(?:the|a|this|that|jacob'?s|deep) well`) },
  { id: 'spirit', name: 'Holy Spirit',
    re: W(String.raw`holy spirit|spirit|holy ghost|pentecost|comforter|helper|advocate|filled with the spirit|tongues of fire`) },
  { id: 'prayer', name: 'Prayer',
    re: W(String.raw`pray\w*|intercess\w*|intercede\w*|petitions?|supplication`) },
  { id: 'worship', name: 'Worship',
    re: W(String.raw`worship\w*|prais\w*|sing|singing|songs?|hymns?|hallelujah|exalt\w*|adore|adoration|lift\w* (?:my |our |your )?hands`) },
  { id: 'waiting', name: 'Waiting & wilderness',
    re: W(String.raw`wait\w*|wilderness|desert|patien\w*|dry season|40 years|forty years|exile`) },
  { id: 'salvation', name: 'Salvation',
    re: W(String.raw`salvation|saved|savior|saviour|redeem\w*|redemption|born again|eternal life|justified|being saved`) },
  { id: 'prophecy', name: 'Prophecy',
    re: W(String.raw`prophe\w*|visions?|foretold|fulfill\w*|fulfil\w*`) },
  { id: 'words', name: 'Words & speech',
    re: W(String.raw`tongues?|words?|speech|speak\w*|spoke|spoken|mouth|lips|gossip\w*`) },
  { id: 'money', name: 'Money & generosity',
    re: W(String.raw`money|generos\w*|generous|giving|giver|tith\w*|offerings?|wealth|rich|riches|treasures?|greed\w*|steward\w*|mammon`) },
];

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Your own themes match their own name (and any extra words you give them).
export function customTheme(t) {
  const words = [t.name, ...(t.words || [])].map(w => w.trim()).filter(Boolean).map(w => escapeRe(w).replace(/\s+/g, '\\s+') + '\\w*');
  return { ...t, custom: true, re: W(words.join('|')) };
}

export const allThemes = custom => [...BUILTIN, ...(custom || []).map(customTheme)];

export function countHits(re, text) {
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text || '')) n++;
  return n;
}

// Which themes the words of a note point to, with how many hits.
export function autoThemes(note, themes) {
  const out = new Map();
  for (const t of themes) {
    const n = countHits(t.re, note.body) + 2 * countHits(t.re, note.title);
    // Built-in themes use everyday words, so they need 2 mentions. A theme you named
    // yourself joins on 1.
    if (n >= (t.custom ? 1 : 2)) out.set(t.id, n);
  }
  return out;
}

// The themes a note is in: suggested + added by you − removed by you.
export function noteThemes(note, themes) {
  const ids = new Set(autoThemes(note, themes).keys());
  for (const id of note.themes || []) ids.add(id);
  for (const id of note.noThemes || []) ids.delete(id);
  return themes.filter(t => ids.has(t.id));
}

// Lines of a text that mention a theme.
export function themeLines(text, theme) {
  return (text || '').split('\n').filter(l => countHits(theme.re, l) > 0);
}

// Wrap matches in <mark>. Takes plain text, returns safe HTML.
export function markHtml(text, regexes, esc) {
  const spans = [];
  for (const re of regexes) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const lead = m[1] ? m[1].length : 0;
      spans.push([m.index + lead, m.index + m[0].length]);
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  for (const [s, e] of spans) {
    if (s < pos) continue;
    out += esc(text.slice(pos, s)) + '<mark>' + esc(text.slice(s, e)) + '</mark>';
    pos = e;
  }
  return out + esc(text.slice(pos));
}

// Search: every word you type must appear (start of a word, any case).
export function searchRegexes(q) {
  return q.trim().split(/\s+/).filter(Boolean).map(w => new RegExp(`(^|[^A-Za-z0-9])${escapeRe(w)}`, 'gi'));
}
