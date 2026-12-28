/* Cache local IndexedDB : documents (contenu, réglages, état de synchronisation)
   et métadonnées non sensibles (profil affiché hors ligne, préférence de thème).
   Aucun jeton de session n'est stocké ici : cookie HttpOnly sur le web, stockage
   sécurisé natif dans l'application Windows. */

const DB_NAME = 'elen-docs';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponible : le stockage local est nécessaire.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Impossible d’ouvrir le stockage local.'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Écriture locale impossible.'));
    tx.onabort = () => reject(tx.error || new Error('Écriture locale interrompue.'));
  });
}

async function withStore(name, mode, fn) {
  const db = await openDb();
  const tx = db.transaction(name, mode);
  const store = tx.objectStore(name);
  const result = await fn(store);
  if (mode === 'readwrite') await txDone(tx);
  return result;
}

const wrap = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('Lecture locale impossible.'));
});

export const localDb = {
  async getDoc(id) {
    return withStore('docs', 'readonly', (store) => wrap(store.get(id)));
  },
  async getAllDocs() {
    return withStore('docs', 'readonly', (store) => wrap(store.getAll()));
  },
  async putDoc(doc) {
    return withStore('docs', 'readwrite', (store) => wrap(store.put(doc)));
  },
  async deleteDoc(id) {
    return withStore('docs', 'readwrite', (store) => wrap(store.delete(id)));
  },
  async getMeta(key) {
    const row = await withStore('meta', 'readonly', (store) => wrap(store.get(key)));
    return row ? row.value : undefined;
  },
  async setMeta(key, value) {
    return withStore('meta', 'readwrite', (store) => wrap(store.put({ key, value })));
  },
  async deleteMeta(key) {
    return withStore('meta', 'readwrite', (store) => wrap(store.delete(key)));
  }
};
