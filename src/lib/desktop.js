/* Pont vers l'application Windows (Tauri v2).
   En navigateur, ces fonctions ne sont jamais appelées (isDesktop === false) et
   les équivalents web (téléchargement, champ fichier, cookie HttpOnly) prennent le relais. */

export const isDesktop = typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);

async function invoke(command, args = {}) {
  if (!isDesktop) throw new Error('Fonction native indisponible dans le navigateur.');
  const core = await import('@tauri-apps/api/core');
  return core.invoke(command, args);
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Enregistre un fichier via la boîte de dialogue native. Retourne le chemin ou null si annulé. */
export async function nativeSaveFile(defaultName, bytes, filters = []) {
  return invoke('native_save_file', { defaultName, dataBase64: bytesToBase64(bytes), filters });
}

/** Ouvre un fichier via la boîte de dialogue native. Retourne { name, bytes } ou null. */
export async function nativeOpenFile(filters = []) {
  const result = await invoke('native_open_file', { filters });
  if (!result) return null;
  return { name: result.name, bytes: base64ToBytes(result.dataBase64) };
}

/* Stockage sécurisé du jeton de session desktop (Windows Credential Manager côté Rust). */
export async function secretSet(key, value) {
  return invoke('secret_set', { key, value });
}

export async function secretGet(key) {
  return invoke('secret_get', { key });
}

export async function secretDelete(key) {
  return invoke('secret_delete', { key });
}
