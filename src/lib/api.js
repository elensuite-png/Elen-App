/* Client HTTP de l'API Elen Docs.
   - navigateur : session par cookie HttpOnly (aucun jeton manipulé en JavaScript) ;
   - application Windows : jeton Bearer conservé dans le stockage sécurisé natif. */
import { isDesktop } from './desktop.js';

const API_BASE = String(import.meta.env.VITE_API_BASE || (isDesktop ? 'https://elen-app.onrender.com' : '')).replace(/\/+$/, '');
let desktopToken = null;

export class ApiError extends Error {
  constructor(status, code, message, data = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
    this.errors = data.errors || null;
    this.current = data.current || null;
  }
  get isNetwork() { return this.status === 0; }
}

export function setDesktopToken(token) {
  desktopToken = token || null;
}

export function getDesktopToken() {
  return desktopToken;
}

export function apiBase() {
  return API_BASE;
}

export async function apiFetch(path, { method = 'GET', body, timeout = 90000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const finalHeaders = { Accept: 'application/json', ...headers };
  if (body !== undefined) finalHeaders['Content-Type'] = 'application/json';
  if (isDesktop) {
    finalHeaders['X-Elen-Client'] = 'desktop';
    if (desktopToken) finalHeaders.Authorization = `Bearer ${desktopToken}`;
  }
  try {
    const response = await fetch(`${API_BASE}/api${path}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: isDesktop ? 'omit' : 'same-origin',
      cache: 'no-store',
      signal: controller.signal
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
      throw new ApiError(
        response.status,
        data?.code || `HTTP_${response.status}`,
        data?.message || `Le serveur a répondu ${response.status}.`,
        data || {}
      );
    }
    return data ?? {};
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === 'AbortError') throw new ApiError(0, 'TIMEOUT', 'Le serveur met trop de temps à répondre.');
    throw new ApiError(0, 'NETWORK', 'Serveur injoignable. Vérifiez votre connexion.');
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  me: () => apiFetch('/auth/me'),
  login: (email, password) => apiFetch('/auth/login', { method: 'POST', body: { email, password } }),
  register: (name, email, password) => apiFetch('/auth/register', { method: 'POST', body: { name, email, password } }),
  logout: () => apiFetch('/auth/logout', { method: 'POST' }),
  listDocuments: () => apiFetch('/documents'),
  createDocument: (doc) => apiFetch('/documents', { method: 'POST', body: doc }),
  getDocument: (id) => apiFetch(`/documents/${id}`),
  updateDocument: (id, doc) => apiFetch(`/documents/${id}`, { method: 'PUT', body: doc, timeout: 90000 }),
  deleteDocument: (id) => apiFetch(`/documents/${id}`, { method: 'DELETE' }),
  listVersions: (id) => apiFetch(`/documents/${id}/versions`),
  getVersion: (id, version) => apiFetch(`/documents/${id}/versions/${version}`),
  aiActions: () => apiFetch('/ai/actions'),
  aiRun: (payload) => apiFetch('/ai/run', { method: 'POST', body: payload, timeout: 120000 })
};
