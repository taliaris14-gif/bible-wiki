// Splits one big pasted text of old notes into separate Sundays by date lines.
// Handles how the notes were actually typed, e.g.
//   May 24th 2026 · May 31st · -July 5 · Aug 23 Ezekiel 22:30 gap in wall
//   Sep 20th- Lifting hands · 11/22 · Nov29th · Dec 6th · June 7th 2026- Broken walls

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const LEAD = String.raw`^[\s\-–—*#•>_~]*`;
const NAMED = new RegExp(
  LEAD +
  String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*` +
  String.raw`(\d{1,2})(?:st|nd|rd|th)?(?!\d)` +
  String.raw`(?:\s*,?\s*(20\d{2})(?!\d))?` +
  '(.*)$', 'i');
const NUMERIC = new RegExp(LEAD + String.raw`(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d\/])(.*)$`);

const pad = n => String(n).padStart(2, '0');
const TITLE_MAX = 80;

function makeId(y, m, d) {
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return { id: `${y}-${pad(m)}-${pad(d)}`, sunday: dt.getDay() === 0 };
}

// Returns { id, sunday, title } if the line starts with a date, else null.
export function findDate(line, defaultYear) {
  let m = NAMED.exec(line), y, mo, d, rest;
  if (m) {
    mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    d = +m[2]; y = m[3] ? +m[3] : defaultYear; rest = m[4];
  } else if ((m = NUMERIC.exec(line))) {
    mo = +m[1]; d = +m[2];
    y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : defaultYear;
    rest = m[4];
    if (mo < 1 || mo > 12) return null;
  } else return null;

  // The date must stand on its own: "Aug 23 Ezekiel" yes, "May 3things" no.
  if (rest && /^[a-z0-9]/i.test(rest)) return null;
  const made = makeId(y, mo, d);
  if (!made) return null;
  const title = rest.replace(/^[\s\-–—:,.|)]+/, '').replace(/[\s\-–—:,|]+$/, '').trim();
  return { ...made, title };
}

const trimBlank = lines => {
  let a = 0, b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
};

// First pass: every line that looks like a date starts a part.
// "checked" = our guess that it really is a new Sunday. The user can untick it.
export function splitNotes(text, defaultYear) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const pre = [], parts = [];
  let cur = null;
  lines.forEach((line, i) => {
    const d = findDate(line, defaultYear);
    if (d) {
      let title = d.title, extra = null;
      if (title.length > TITLE_MAX) { extra = title; title = ''; }
      cur = { id: d.id, sunday: d.sunday, title, raw: line, lineNo: i + 1, lines: extra ? [extra] : [] };
      // All the old notes are Sundays. A non-Sunday date followed by words
      // ("May 5 points of prayer") is probably note text, so it starts unticked.
      cur.checked = d.sunday || (!title && !extra);
      parts.push(cur);
    } else (cur ? cur.lines : pre).push(line);
  });
  return { pre: trimBlank(pre).join('\n'), parts };
}

// Second pass: unticked parts fold back into the part above them as plain text,
// and two parts with the same date join into one note.
// Text before the first real Sunday is returned as "leftover" so it is never silently lost.
export function buildNotes(split) {
  const out = [];
  const leftover = split.pre ? [split.pre] : [];
  let last = null;
  for (const p of split.parts) {
    if (p.checked) {
      last = { id: p.id, title: p.title, lines: [...p.lines] };
      out.push(last);
    } else if (last) {
      last.lines.push(p.raw, ...p.lines);
    } else {
      leftover.push(trimBlank([p.raw, ...p.lines]).join('\n'));
    }
  }
  const byId = new Map();
  for (const n of out) {
    const body = trimBlank(n.lines).join('\n');
    const prev = byId.get(n.id);
    if (prev) {
      prev.body = [prev.body, body].filter(Boolean).join('\n\n');
      prev.title = prev.title || n.title;
    } else byId.set(n.id, { id: n.id, title: n.title, body });
  }
  return { notes: [...byId.values()], leftover: leftover.filter(Boolean).join('\n\n') };
}
