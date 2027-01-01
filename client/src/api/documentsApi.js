const API_BASE = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
const ACCESS_KEYS_STORAGE_KEY = 'syncdoc_private_keys';

export const EXPORT_FORMAT_META = {
  html: { label: 'HTML Document (.html)', extension: 'html' },
  pdf: { label: 'PDF Document (.pdf)', extension: 'pdf' },
  markdown: { label: 'Markdown (.md)', extension: 'md' },
};

export const EXPORT_PAGE_SIZES = [
  { id: 'letter', label: 'Letter' },
  { id: 'a4', label: 'A4' },
];

const VALID_EXPORT_PAGE_SIZE_IDS = new Set(EXPORT_PAGE_SIZES.map((item) => item.id));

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

function buildHttpError(response, data, fallbackPrefix = 'Request failed') {
  let message = data?.error;
  if (!message) {
    if (
      response.status === 404 &&
      !API_BASE &&
      typeof window !== 'undefined' &&
      window.location?.hostname &&
      !['localhost', '127.0.0.1'].includes(window.location.hostname)
    ) {
      message =
        'Backend API not connected (404). Set VITE_API_URL in Vercel and redeploy.';
    } else if (
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504
    ) {
      message =
        'Backend server is starting up or temporarily unavailable. Please retry in a few seconds.';
    } else {
      message = `${fallbackPrefix} with status ${response.status}`;
    }
  }

  const error = new Error(message);
  error.status = response.status;
  error.requiresKey = Boolean(data?.requiresKey);
  return error;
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
    throw buildHttpError(response, data, 'Request failed');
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

/**
 * Extracts a safe single-segment filename from a Content-Disposition header.
 */
export function parseDownloadFilename(contentDisposition, fallbackFilename = 'syncdoc-export.html') {
  if (typeof contentDisposition !== 'string' || !contentDisposition.trim()) {
    return fallbackFilename;
  }

  const utf8Match = /filename\*=UTF-8''([^;\n]+)/i.exec(contentDisposition);
  const quotedMatch = /filename="([^"\n]+)"/i.exec(contentDisposition);
  const bareMatch = /filename=([^;\n]+)/i.exec(contentDisposition);

  let rawName = utf8Match?.[1] || quotedMatch?.[1] || bareMatch?.[1] || '';
  if (utf8Match?.[1]) {
    try {
      rawName = decodeURIComponent(rawName);
    } catch {
      rawName = '';
    }
  }

  const sanitized = rawName
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
    .trim();

  return sanitized || fallbackFilename;
}

export async function exportDocumentFile(id, format = 'html', options = {}) {
  const normalizedFormat = String(format || 'html').trim().toLowerCase();
  const meta = EXPORT_FORMAT_META[normalizedFormat];
  if (!meta) {
    throw new Error(`Unsupported export format: ${format}`);
  }

  const queryParams = new URLSearchParams({ format: normalizedFormat });
  if (options && typeof options === 'object') {
    if (options.pageSize !== undefined) {
      const normalizedSize = String(options.pageSize).trim().toLowerCase();
      if (!VALID_EXPORT_PAGE_SIZE_IDS.has(normalizedSize)) {
        throw new Error(`Unsupported PDF page size: ${options.pageSize}`);
      }
      queryParams.set('pageSize', normalizedSize);
    }
    if (typeof options.includeToc === 'boolean') {
      queryParams.set('includeToc', String(options.includeToc));
    }
    if (typeof options.includeMetadata === 'boolean') {
      queryParams.set('includeMetadata', String(options.includeMetadata));
    }
    if (typeof options.includeStats === 'boolean') {
      queryParams.set('includeStats', String(options.includeStats));
    }
  }

  const key = getStoredAccessKey(id);
  const response = await fetch(
    `${API_BASE}/api/documents/${encodeURIComponent(id)}/export?${queryParams.toString()}`,
    {
      method: 'GET',
      headers: key ? { 'x-doc-access-key': key } : {},
    }
  );

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (id && (response.status === 403 || data.requiresKey)) {
      clearStoredAccessKey(id);
    }
    throw buildHttpError(response, data, 'Export failed');
  }

  const blob = await response.blob();
  const contentType = response.headers?.get?.('content-type') || '';
  const contentDisposition = response.headers?.get?.('content-disposition') || '';
  const filename = parseDownloadFilename(
    contentDisposition,
    `syncdoc-export.${meta.extension}`
  );

  return {
    blob,
    filename,
    contentType,
    format: normalizedFormat,
  };
}

export function triggerBlobDownload(blob, filename) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename || 'syncdoc-export';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return true;
}
