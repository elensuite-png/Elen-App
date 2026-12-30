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

  async withLock(key, fn) {
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.locks.set(key, tail);
    await previous;
    try { return await fn(); }
    finally {
      release();
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  async readJson(relPath, fallback = null) {
    try {
      return JSON.parse(await readFile(this.resolvePath(relPath), 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return fallback;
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
    try { await unlink(this.resolvePath(relPath)); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }

  async listDir(relDir) {
    try {
      const entries = await readdir(this.resolvePath(relDir), { withFileTypes: true });
      return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async removeDir(relDir) {
    try {
      const entries = await readdir(this.resolvePath(relDir));
      await Promise.all(entries.map((name) => this.remove(`${relDir}/${name}`)));
    } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
}

export class NeonStore {
  constructor(databaseUrl) {
    this.databaseUrl = databaseUrl;
    this.locks = new Map();
    this.sql = null;
  }

  async init() {
    const { neon } = await import('@neondatabase/serverless');
    this.sql = neon(this.databaseUrl);
    await this.sql.query(`
      CREATE TABLE IF NOT EXISTS elen_kv_store (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.sql.query('CREATE INDEX IF NOT EXISTS elen_kv_store_updated_at_idx ON elen_kv_store (updated_at)');
  }

  resolveKey(relPath) {
    const segments = String(relPath).split('/');
    for (const segment of segments) {
      if (!SAFE_SEGMENT.test(segment) || segment === '.' || segment === '..') {
        throw new Error('Chemin de stockage invalide.');
      }
    }
    return segments.join('/');
  }

  async withLock(key, fn) {
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.locks.set(key, tail);
    await previous;
    try { return await fn(); }
    finally {
      release();
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  async readJson(relPath, fallback = null) {
    const key = this.resolveKey(relPath);
    const rows = await this.sql.query('SELECT value FROM elen_kv_store WHERE key = $1', [key]);
    return rows[0]?.value ?? fallback;
  }

  async writeJson(relPath, value) {
    const key = this.resolveKey(relPath);
    await this.sql.query(
      'INSERT INTO elen_kv_store (key, value, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()',
      [key, JSON.stringify(value)]
    );
  }

  async remove(relPath) {
    const key = this.resolveKey(relPath);
    await this.sql.query('DELETE FROM elen_kv_store WHERE key = $1', [key]);
  }

  async listDir(relDir) {
    const prefix = `${this.resolveKey(relDir)}/`;
    const rows = await this.sql.query('SELECT key FROM elen_kv_store WHERE key LIKE $1', [`${prefix}%`]);
    return rows.map(({ key }) => key.slice(prefix.length)).filter((name) => name && !name.includes('/'));
  }

  async removeDir(relDir) {
    const prefix = `${this.resolveKey(relDir)}/`;
    await this.sql.query('DELETE FROM elen_kv_store WHERE key LIKE $1', [`${prefix}%`]);
  }
}
