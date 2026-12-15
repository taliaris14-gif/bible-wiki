// Local storage for Bible Wiki. Everything lives in IndexedDB on the phone.
// All stores use "id" as the key so backup/import can treat them the same way.

const DB_NAME = 'bible-wiki';
const DB_VERSION = 1;

// notes:       one per date, id = 'YYYY-MM-DD'
// reflections: weekly reflections, own date, linked by noteId
// answers:     answers to questions (used later, step 5)
// verses:      pasted NIV text per verse (used later, step 3)
// settings:    small app values (last backup date, etc.)
export const STORES = ['notes', 'reflections', 'answers', 'verses', 'settings'];

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: 'id' });
          if (name === 'reflections' || name === 'answers') {
            store.createIndex('noteId', 'noteId', { unique: false });
          }
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function run(storeNames, mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(storeNames, mode);
    let result;
    const req = fn(t);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Save was interrupted'));
  }));
}

export const db = {
  get: (store, id) => run(store, 'readonly', t => t.objectStore(store).get(id)),
  put: (store, value) => run(store, 'readwrite', t => t.objectStore(store).put(value)),
  del: (store, id) => run(store, 'readwrite', t => t.objectStore(store).delete(id)),
  all: (store) => run(store, 'readonly', t => t.objectStore(store).getAll()),
  keys: (store) => run(store, 'readonly', t => t.objectStore(store).getAllKeys()),
  count: (store) => run(store, 'readonly', t => t.objectStore(store).count()),
  byNote: (store, noteId) => run(store, 'readonly', t => t.objectStore(store).index('noteId').getAll(noteId)),

  async exportAll() {
    const data = {};
    for (const s of STORES) data[s] = await db.all(s);
    return data;
  },

  // Work out what an import would do, without changing anything.
  // Rule: nothing is ever deleted. New records are added. If a record exists
  // on both sides, the one edited most recently wins.
  async planImport(data) {
    const plan = { add: [], update: [], same: 0, invalid: 0 };
    for (const s of STORES) {
      const incoming = Array.isArray(data[s]) ? data[s] : [];
      if (!incoming.length) continue;
      const existing = new Map((await db.all(s)).map(r => [r.id, r]));
      for (const rec of incoming) {
        if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string' || !rec.id) { plan.invalid++; continue; }
        const cur = existing.get(rec.id);
        if (!cur) plan.add.push([s, rec]);
        else if ((rec.updatedAt || 0) > (cur.updatedAt || 0)) plan.update.push([s, rec]);
        else plan.same++;
      }
    }
    return plan;
  },

  async applyImport(plan) {
    const items = [...plan.add, ...plan.update];
    if (!items.length) return;
    const stores = [...new Set(items.map(([s]) => s))];
    await run(stores, 'readwrite', t => {
      for (const [s, rec] of items) t.objectStore(s).put(rec);
      return null;
    });
  },
};
