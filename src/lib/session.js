/* Session utilisateur.
   - Web : cookie HttpOnly posé par le serveur, jamais lisible en JavaScript.
   - Windows (Tauri) : jeton remis par l'API, conservé dans le stockage sécurisé natif
     (Windows Credential Manager), jamais dans localStorage ni IndexedDB.
   - IndexedDB ne contient qu'un profil d'affichage minimal (id + prénom/nom) pour
     accueillir l'utilisateur hors ligne, et ses propres documents. */
import { api, setDesktopToken, getDesktopToken } from './api.js';
import { isDesktop, secretSet, secretGet, secretDelete } from './desktop.js';
import { localDb } from './db.js';

const TOKEN_KEY = 'elen-docs-session';

export const session = {
  user: null,
  offlineMode: false
};

export async function initSession() {
  const savedProfile = await localDb.getMeta('profile').catch(() => null);
  if (savedProfile?.guest && savedProfile.id) {
    session.user = { id: savedProfile.id, name: savedProfile.name || 'Invité', guest: true };
    session.offlineMode = true;
    return { user: session.user, offlineMode: true, guestMode: true };
  }
  if (isDesktop) {
    try {
      const token = await secretGet(TOKEN_KEY);
      if (token) setDesktopToken(token);
    } catch {
      setDesktopToken(null);
    }
  }
  try {
    const { user } = await api.me();
    session.user = user;
    session.offlineMode = false;
    await cacheProfile(user);
    return { user, offlineMode: false };
  } catch (error) {
    // 401 → pas connecté (ou session expirée). Erreur réseau → tentative hors ligne.
    if (error?.status === 401) {
      await clearStoredSession();
      return { user: null, offlineMode: false };
    }
    if (error?.isNetwork) {
      const profile = await localDb.getMeta('profile');
      if (profile && profile.id) {
        session.user = { id: profile.id, name: profile.name || 'Vous' };
        session.offlineMode = true;
        return { user: session.user, offlineMode: true, networkError: error.message };
      }
      return { user: null, offlineMode: true, networkError: error.message };
    }
    return { user: null, offlineMode: false, error: error?.message || 'Connexion impossible.' };
  }
}

async function cacheProfile(user) {
  await localDb.setMeta('profile', { id: user.id, name: user.name || '', guest: Boolean(user.guest) });
}

/** Démarre un espace invité local, sans compte, serveur ni synchronisation. */
export async function enterGuestSession() {
  const user = { id: `guest-${crypto.randomUUID()}`, name: 'Invité', guest: true };
  session.user = user;
  session.offlineMode = true;
  await cacheProfile(user);
  return user;
}

async function saveDesktopToken(data) {
  if (isDesktop && data && typeof data.token === 'string' && data.token) {
    setDesktopToken(data.token);
    try {
      await secretSet(TOKEN_KEY, data.token);
    } catch {
      // Stockage sécurisé indisponible : la session reste valable jusqu'à la fermeture.
    }
  }
}

/** À appeler après une connexion ou une inscription réussie (données = réponse API). */
export async function establishSession(data) {
  await saveDesktopToken(data);
  session.user = data.user;
  session.offlineMode = false;
  await cacheProfile(data.user);
  // Les documents en cache d'un autre compte sont supprimés de cet appareil.
  try {
    const docs = await localDb.getAllDocs();
    for (const doc of docs) {
      if (doc.userId && doc.userId !== data.user.id) await localDb.deleteDoc(doc.id);
    }
  } catch { /* cache local indisponible */ }
  return session.user;
}

export async function clearStoredSession() {
  if (isDesktop) {
    setDesktopToken(null);
    if (getDesktopToken() === null) {
      try { await secretDelete(TOKEN_KEY); } catch { /* ignore */ }
    }
  }
  session.user = null;
}

export async function forgetProfile() {
  try { await localDb.deleteMeta('profile'); } catch { /* ignore */ }
}

export async function fetchFreshProfile() {
  try {
    const { user } = await api.me();
    session.user = user;
    session.offlineMode = false;
    await cacheProfile(user);
    await pruneOtherUsers(user.id);
    return user;
  } catch {
    return null;
  }
}

/** Supprime du cache local les documents appartenant à un autre compte. */
export async function pruneOtherUsers(userId) {
  try {
    const docs = await localDb.getAllDocs();
    for (const doc of docs) {
      if (doc.userId && doc.userId !== userId) await localDb.deleteDoc(doc.id);
    }
  } catch { /* ignore */ }
}

export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
