# Bible Wiki

Personal Sunday sermon notes app. Static web app for GitHub Pages, added to the iPhone Home Screen. Everything is saved on the phone (IndexedDB) and works offline.

Plan: `Desktop\Bible Wiki App Plan.md`.

## Built so far
- Step 1 (2026-12-14): today's note (title, speaker, notes), past notes list and date picker, weekly reflections with their own date, offline service worker, backup export / import (merge, never deletes).
- Step 2 (2026-12-14): Notes → Import old notes. Paste text or pick a .txt file, the app splits it at date lines (`importer.js`), shows a checklist to confirm, then saves. Existing notes are never replaced (old text is added below), and importing twice adds nothing new.
- Step 3 (2026-12-14): verse tags. `verses.js` finds references in messy text (misspellings, `;` for `:`, missing colon, "chapter", space instead of colon). Notes show as a reading view with tags. Tap the text to type, tap a tag to open the verse card: BSB text (built in, offline), NIV paste box (saved per verse), "seen before" list, and a YouVersion NIV link. Impossible references get a red wavy underline (suggestions come in step 4).
- Step 4 (2026-12-14): wrong-verse check (`checker.js`). Impossible references get a red wavy underline. Real verses that don't fit the words around them get a dotted underline ("maybe"). The card suggests verses with nearby numbers (off by one or two, one digit wrong, missing, extra or swapped), ranked by how many of your words appear in them (rare words count more). "Use" replaces only that reference. "Keep it" stops the flag for that note. Nothing changes on its own.
- Step 5 (2026-12-14): My Thoughts and Questions (`thoughts.js`). Lines with `?` or I / me / my (not counting verse references like "I Peter") get a soft lavender highlight with a bar in the left margin. Tap the bar to unmark or re-mark (saved per note in `note.unmarked`). The Thoughts tab lists them by Sunday. The Questions tab lists every `?` line, with Open / Answered / All, an answer that gets its own date, Mark answered / Reopen, and "Not my question" to hide one. Answers are stored apart from notes (`answers` store). A lightly edited question keeps its answer, and an answer is never dropped.
- Step 6 (2026-12-14): Search box at the top of Notes (all words must match; searches titles, speakers, every line, reflections, questions and answers; typing a verse like "Acts 1:8" finds every Sunday with it). Themes tab (`themes.js`): 9 built-in themes fill in from your words (2 mentions needed), plus your own themes (1 mention). Each note shows its themes; "Edit" adds or removes one (`note.themes` / `note.noThemes`).
- Step 7 (2026-12-14): on weekdays Today shows "This week's reflection" for last Sunday (opens a new reflection), "What you wrote 4 Sundays ago", and "This week last year" when there is one. On Sundays these sit at the bottom so the top is free for notes.
- Step 8 (2026-12-14): Backup & export → Export to Obsidian. A zip (`export.js`, no library) of `Sermon Notes/YYYY-MM-DD.md`: frontmatter, title/speaker/date, #theme tags, notes with `[[Acts 1:8]]` links, My thoughts, Questions (checkbox + dated answer), Weekly reflection.
- Step 9 (2026-12-14): the well on Today. A small drop for each Sunday with notes, a bigger drop for each reflection or answered question, and the water rises as it fills. Quiet, no pop-ups.
- Restyle (2026-12-14): notebook look with Mildliner colors (pink, mint, sky, lime, lilac), lined paper, highlighter labels and outlined boxes. Note pages use a Cornell layout: verses in the left margin, notes on the right, then My thoughts and Questions boxes. The well sits next to the title and gently moves; tap it for the well page (`#/well`), where each drop can be tapped to open what it stands for and touching the water makes a ripple. Fonts are Avenir Next (already on iPhone) so it stays offline. Old styles are in `Desktop\bible-wiki-backups`.
- Verses (2026-12-16): new Verses tab (`#/verses`, memorize.js) for memorizing. Lists: Studying (3 to 5), Up next, Known. Daily practice: read, fill the blanks (more hidden each time), then say or type from memory; every word right on 3 different days moves it to Known. Known verses come back for review after 1, 2, 4, then 8 weeks. Stored in its own `memorize` space (database version 3; nothing else touched) and included in backups. New red seal icons.
- Journal (2026-12-16): new Journal tab (`#/journal/<date>`), any day, with Verses and Thoughts boxes. Stored in its own `journal` space (database version 2; Sunday notes untouched). Verse tags, "seen before", Questions, Themes and Search include journal entries, labeled Journal or Sunday. The well stays church-only. Obsidian export puts entries in `Journal/`.
- Copy for Claude (2026-12-16): on every journal entry and at the bottom of every Sunday note. Copies your grammar-only instructions plus the text; "Paste edited version" shows before and after, and only Accept changes anything. The original is kept, with an Undo link. Nothing is sent anywhere by the app.
- Tabs are now Today · Notes · Journal · Thoughts · Questions · Themes. Backup, import and Obsidian export are linked at the bottom of Notes.

## Bible text
`bsb.json` and `books.js` come from the Berean Standard Bible (public domain), file `engbsb_vpl.zip` from eBible.org, downloaded 2026-12-14. 16 verses are left out of the BSB because they're missing from the oldest manuscripts (for example Acts 8:37), and the app says so.

## Put it online (GitHub Pages)
1. Make a new repo on github.com (for example `bible-wiki`). Private repos need a paid plan for Pages, so use a public repo. Only the app code is public. Your notes stay on your phone.
2. Upload every file in this folder (keep the `icons` folder).
3. Repo Settings → Pages → Branch: `main`, folder `/ (root)` → Save.
4. On iPhone, open the Pages link in Safari → Share → Add to Home Screen.

## Updating
When any file changes, bump `VERSION` in `sw.js` (bw-v1 → bw-v2) so phones get the new files. Open the app twice to load the update.

## Files
- `index.html`, `styles.css`, `app.js`: the app
- `importer.js`: splits old notes into Sundays by date lines
- `verses.js`: finds verse references, loads BSB text
- `checker.js`: wrong-verse check and suggestions
- `thoughts.js`: finds your own thoughts and questions
- `themes.js`: theme words, search matching and highlighting
- `export.js`: Obsidian Markdown and the zip file
- `books.js`, `bsb.json`: book names, spellings, verse counts, full BSB text (about 4 MB)
- `db.js`: on-phone storage (notes, reflections, answers, verses, settings)
- `sw.js`: offline cache
- `manifest.webmanifest`, `icons/`: Home Screen app setup
