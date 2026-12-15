// Finds lines that are probably your own thoughts, and your questions.
//   Thought:  a line with a question mark, or with I / me / my
//   Question: a line with a question mark
// Some sermon lines are first person ("I have been saved"), so a thought can be unmarked
// with one tap. That choice is saved per note in note.unmarked (by line text).

import { findRefs } from './verses.js';

const FIRST_PERSON = /(^|[^A-Za-z])(i|me|my|myself|mine)(?![A-Za-z])/i;

// Same line text = same key, even if spacing or capitals change a little.
export const lineKey = s => s.trim().replace(/\s+/g, ' ').toLowerCase();

export function lineInfo(line) {
  if (!line.trim()) return { question: false, thought: false };
  // Take verse references out first, so "I Peter 1:3" doesn't count as "I".
  let bare = line;
  for (const r of findRefs(line).reverse()) bare = bare.slice(0, r.start) + ' ' + bare.slice(r.end);
  const question = bare.includes('?');
  return { question, thought: question || FIRST_PERSON.test(bare) };
}

// Every line of a note with its position and marks.
export function noteLines(note) {
  const text = note.body || '';
  const unmarked = new Set(note.unmarked || []);
  const out = [];
  let start = 0;
  text.split('\n').forEach((line, idx) => {
    const info = lineInfo(line);
    const key = lineKey(line);
    out.push({
      idx, start, text: line, key,
      question: info.question,
      autoThought: info.thought,
      thought: info.thought && !unmarked.has(key),
    });
    start += line.length + 1;
  });
  return out;
}

// Answers are stored apart from the note, keyed by note date + question text.
export const answerId = (noteId, key) => `${noteId}|${key}`;
