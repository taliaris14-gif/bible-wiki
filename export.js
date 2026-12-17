// Export to Obsidian: one Markdown file per Sunday, all in one zip.
// File name = date (2026-12-13.md). Verses become [[Acts 1:8]] links, themes become #tags,
// and your thoughts, questions and reflections get their own sections.

/* ---------- tiny zip writer (files stored, not compressed) ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint16(10, time, true); local.setUint16(12, date, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    parts.push(local, name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true); cen.setUint16(12, time, true); cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
    central.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

/* ---------- Markdown ---------- */

const TAGS = { water: 'living-water', spirit: 'holy-spirit', prayer: 'prayer', worship: 'worship', waiting: 'waiting-wilderness',
  salvation: 'salvation', prophecy: 'prophecy', words: 'words-speech', money: 'money-generosity' };
export const themeTag = t => TAGS[t.id] || t.name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const yaml = s => JSON.stringify(String(s || ''));

// Turn each real reference in a piece of text into an Obsidian link.
// refsIn(text) returns the references found in that text.
function linkVerses(text, refsIn) {
  let out = text;
  for (const r of refsIn(text).reverse()) {
    if (!r.valid) continue;
    out = out.slice(0, r.start) + `[[${r.label.replace(/–/g, '-')}]]` + out.slice(r.end);
  }
  return out;
}

// n: the note · themes: its themes · lines: noteLines(n) · refsIn: findRefs
// reflections: its reflections · answers: Map answerId -> record · answerIdOf(line) · fmt(dateId)
export function noteToMarkdown(n, { themes, lines, refsIn, reflections, answers, answerIdOf, fmt }) {
  const tags = ['sermon', ...themes.map(themeTag)];
  const out = [];
  out.push('---', `date: ${n.id}`, `title: ${yaml(n.title)}`, `speaker: ${yaml(n.speaker)}`, `tags: [${tags.join(', ')}]`, '---', '');
  out.push(`# ${n.title || fmt(n.id)}`);
  const meta = [`**Date:** ${fmt(n.id)}`];
  if (n.speaker) meta.push(`**Speaker:** ${n.speaker}`);
  out.push(meta.join(' · '));
  if (themes.length) out.push(`**Themes:** ${themes.map(t => '#' + themeTag(t)).join(' ')}`);
  out.push('', '## Sermon notes', '', linkVerses(n.body || '', refsIn), '');

  const thoughts = lines.filter(l => l.thought && !l.question);
  if (thoughts.length) {
    out.push('## My thoughts', '');
    for (const l of thoughts) out.push(`- ${linkVerses(l.text.trim(), refsIn)}`);
    out.push('');
  }
  const questions = lines.filter(l => l.question);
  if (questions.length) {
    const qs = questions.map(l => ({ l, a: answers.get(answerIdOf(l)) })).filter(x => x.a?.status !== 'hidden');
    if (qs.length) {
      out.push('## Questions', '');
      for (const { l, a } of qs) {
        out.push(`- [${a?.status === 'answered' ? 'x' : ' '}] ${linkVerses(l.text.trim(), refsIn)}`);
        if (a?.answer) out.push(`    - Answer (${fmt(a.answeredOn)}): ${linkVerses(a.answer, refsIn).replace(/\n/g, ' ')}`);
      }
      out.push('');
    }
  }
  const refl = reflections.filter(r => r.text.trim()).sort((a, b) => a.createdAt - b.createdAt);
  if (refl.length) {
    out.push('## Weekly reflection', '');
    for (const r of refl) out.push(`### ${fmt(r.date)}`, '', linkVerses(r.text.trim(), refsIn), '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

// A journal entry, in the same format: Journal/2026-12-16.md
// e: { id, verses, thoughts } · lines: noteLines of its whole text · answerIdOf(line)
export function journalToMarkdown(e, { themes, lines, refsIn, answers, answerIdOf, fmt }) {
  const tags = ['journal', ...themes.map(themeTag)];
  const out = ['---', `date: ${e.id}`, `tags: [${tags.join(', ')}]`, '---', ''];
  out.push(`# Journal: ${fmt(e.id)}`);
  if (themes.length) out.push(`**Themes:** ${themes.map(t => '#' + themeTag(t)).join(' ')}`);
  if ((e.verses || '').trim()) out.push('', '## Verses', '', linkVerses(e.verses.trim(), refsIn));
  if ((e.thoughts || '').trim()) out.push('', '## Thoughts', '', linkVerses(e.thoughts.trim(), refsIn));
  const qs = lines.filter(l => l.question).map(l => ({ l, a: answers.get(answerIdOf(l)) })).filter(x => x.a?.status !== 'hidden');
  if (qs.length) {
    out.push('', '## Questions', '');
    for (const { l, a } of qs) {
      out.push(`- [${a?.status === 'answered' ? 'x' : ' '}] ${linkVerses(l.text.trim(), refsIn)}`);
      if (a?.answer) out.push(`    - Answer (${fmt(a.answeredOn)}): ${linkVerses(a.answer, refsIn).replace(/\n/g, ' ')}`);
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
