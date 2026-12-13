const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}`);
  }
  return data;
}

export function fetchDocuments() {
  return request('/api/documents');
}

export function createDocument(payload = {}) {
  return request('/api/documents', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchDocumentById(id) {
  return request(`/api/documents/${encodeURIComponent(id)}`);
}

export function updateDocument(id, payload) {
  return request(`/api/documents/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteDocument(id) {
  return request(`/api/documents/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
