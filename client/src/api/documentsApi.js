const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const ACCESS_KEYS_STORAGE_KEY = 'syncdoc_private_keys';

function readKeyStore() {
  if (typeof sessionStorage === 'undefined') return {};
  try {
    return JSON.parse(sessionStorage.getItem(ACCESS_KEYS_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

export function getStoredAccessKey(docId) {
  if (!docId) return '';
  return readKeyStore()[docId] || '';
}

export function storeAccessKey(docId, accessKey) {
  if (typeof sessionStorage === 'undefined' || !docId || !accessKey) return;
  const store = readKeyStore();
  store[docId] = accessKey;
  sessionStorage.setItem(ACCESS_KEYS_STORAGE_KEY, JSON.stringify(store));
}

export function clearStoredAccessKey(docId) {
  if (typeof sessionStorage === 'undefined' || !docId) return;
  const store = readKeyStore();
  delete store[docId];
  sessionStorage.setItem(ACCESS_KEYS_STORAGE_KEY, JSON.stringify(store));
}

async function request(path, options = {}) {
  const { docId, ...fetchOptions } = options;
  const response = await fetch(`${API_BASE}${path}`, {
    ...fetchOptions,
    headers: {
      'Content-Type': 'application/json',
      ...(fetchOptions.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (docId && (response.status === 403 || data.requiresKey)) {
      clearStoredAccessKey(docId);
    }
    const error = new Error(data.error || `Request failed with status ${response.status}`);
    error.status = response.status;
    error.requiresKey = Boolean(data.requiresKey);
    throw error;
  }
  return data;
}

export function fetchDocuments() {
  return request('/api/documents');
}

export async function createDocument(payload = {}) {
  const created = await request('/api/documents', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (payload.visibility === 'private' && payload.accessKey && created?._id) {
    storeAccessKey(created._id, payload.accessKey.trim());
  }
  return created;
}

export function fetchDocumentById(id) {
  const key = getStoredAccessKey(id);
  return request(`/api/documents/${encodeURIComponent(id)}`, {
    docId: id,
    headers: key ? { 'x-doc-access-key': key } : {},
  });
}

export async function unlockDocument(id, accessKey) {
  const trimmedKey = String(accessKey || '').trim();
  const data = await request(`/api/documents/${encodeURIComponent(id)}/unlock`, {
    docId: id,
    method: 'POST',
    body: JSON.stringify({ accessKey: trimmedKey }),
  });
  storeAccessKey(id, trimmedKey);
  return data.document;
}

export function updateDocument(id, payload) {
  const key = getStoredAccessKey(id);
  return request(`/api/documents/${encodeURIComponent(id)}`, {
    docId: id,
    method: 'PUT',
    headers: key ? { 'x-doc-access-key': key } : {},
    body: JSON.stringify(payload),
  });
}

export function deleteDocument(id) {
  const key = getStoredAccessKey(id);
  return request(`/api/documents/${encodeURIComponent(id)}`, {
    docId: id,
    method: 'DELETE',
    headers: key ? { 'x-doc-access-key': key } : {},
  });
}
