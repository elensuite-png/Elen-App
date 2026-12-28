/* ==========================================================================
   ELEN DOCS — Stockage JSON atomique
   Un fichier par document + un fichier par version. Écritures sérialisées par
   verrou en mémoire et renommage atomique (fichier temporaire puis rename).
   ========================================================================== */
import { mkdir, readFile, writeFile, rename, readdir, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export class JsonStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.locks = new Map();
  }

  async init() {
    await mkdir(join(this.dataDir, 'documents'), { recursive: true });
    await mkdir(join(this.dataDir, 'versions'), { recursive: true });
  }

  resolvePath(relPath) {
    const segments = String(relPath).split('/');
    for (const segment of segments) {
      if (!SAFE_SEGMENT.test(segment) || segment === '.' || segment === '..') {
        throw new Error('Chemin de stockage invalide.');
      }
    }
    return join(this.dataDir, ...segments);
  }

  // Sérialise les opérations de lecture-modification-écriture sur une même clé.
  async withLock(key, fn) {
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.locks.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  async readJson(relPath, fallback = null) {
    try {
      const raw = await readFile(this.resolvePath(relPath), 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error && error.code === 'ENOENT') return fallback;
      throw error;
    }
  }

  async writeJson(relPath, value) {
    const target = this.resolvePath(relPath);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temp, JSON.stringify(value), 'utf8');
    await rename(temp, target);
  }

  async remove(relPath) {
    try {
      await unlink(this.resolvePath(relPath));
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
  }

  async listDir(relDir) {
    try {
      const entries = await readdir(this.resolvePath(relDir), { withFileTypes: true });
      return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async removeDir(relDir) {
    try {
      const entries = await readdir(this.resolvePath(relDir));
      await Promise.all(entries.map((name) => this.remove(`${relDir}/${name}`)));
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
  }
}
