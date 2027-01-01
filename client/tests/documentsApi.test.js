import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStoredAccessKey,
  exportDocumentFile,
  fetchDocuments,
  getStoredAccessKey,
  parseDownloadFilename,
  storeAccessKey,
} from '../src/api/documentsApi.js';

function createMemorySessionStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
}

test('parseDownloadFilename extracts safe single-segment filenames and falls back cleanly', () => {
  assert.equal(
    parseDownloadFilename('attachment; filename="syncdoc-architecture.pdf"', 'fallback.pdf'),
    'syncdoc-architecture.pdf'
  );
  assert.equal(
    parseDownloadFilename("attachment; filename*=UTF-8''API%20Spec%20v2.md", 'fallback.md'),
    'API Spec v2.md'
  );
  assert.equal(
    parseDownloadFilename('attachment; filename="../../secret/spec.html"', 'fallback.html'),
    'spec.html'
  );
  assert.equal(parseDownloadFilename('', 'fallback.html'), 'fallback.html');
  assert.equal(parseDownloadFilename(null, 'fallback.md'), 'fallback.md');
});

test('exportDocumentFile sends access key header, parses response metadata, and clears key on 403', async () => {
  const originalSessionStorage = globalThis.sessionStorage;
  const originalFetch = globalThis.fetch;

  globalThis.sessionStorage = createMemorySessionStorage();

  try {
    storeAccessKey('doc-123', 'top-secret-key');
    assert.equal(getStoredAccessKey('doc-123'), 'top-secret-key');

    let capturedUrl = '';
    let capturedHeaders = null;
    globalThis.fetch = async (url, init) => {
      capturedUrl = url;
      capturedHeaders = init.headers;
      const pdfBytes = new Uint8Array([37, 80, 68, 70]);
      return {
        ok: true,
        status: 200,
        headers: {
          get(name) {
            const lower = name.toLowerCase();
            if (lower === 'content-type') return 'application/pdf';
            if (lower === 'content-disposition') {
              return 'attachment; filename="private-spec.pdf"';
            }
            return null;
          },
        },
        blob: async () => new Blob([pdfBytes], { type: 'application/pdf' }),
      };
    };

    const result = await exportDocumentFile('doc-123', 'PDF');
    assert.equal(capturedUrl, '/api/documents/doc-123/export?format=pdf');
    assert.equal(capturedHeaders['x-doc-access-key'], 'top-secret-key');
    assert.equal(result.format, 'pdf');
    assert.equal(result.filename, 'private-spec.pdf');
    assert.equal(result.contentType, 'application/pdf');
    assert.equal(result.blob.size, 4);

    // Verify 403 clears the stored access key and surfaces requiresKey
    globalThis.fetch = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'Access denied', requiresKey: true }),
    });

    await assert.rejects(
      () => exportDocumentFile('doc-123', 'html'),
      (err) => err.status === 403 && err.requiresKey === true
    );
    assert.equal(getStoredAccessKey('doc-123'), '');

    // Verify unsupported formats fail before issuing a network call
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return { ok: true };
    };
    await assert.rejects(
      () => exportDocumentFile('doc-123', 'docx'),
      /Unsupported export format/
    );
    assert.equal(fetchCalled, false);

    // Verify clearStoredAccessKey scrubs only the targeted document key
    storeAccessKey('doc-a', 'key-a');
    storeAccessKey('doc-b', 'key-b');
    clearStoredAccessKey('doc-a');
    assert.equal(getStoredAccessKey('doc-a'), '');
    assert.equal(getStoredAccessKey('doc-b'), 'key-b');
  } finally {
    globalThis.sessionStorage = originalSessionStorage;
    globalThis.fetch = originalFetch;
  }
});

test('fetchDocuments surfaces clear diagnostics for missing Vercel VITE_API_URL (404) and waking backend (502)', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;

  globalThis.window = { location: { hostname: 'syncdoc-app.vercel.app' } };
  try {
    globalThis.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => {
        throw new Error('Unexpected HTML token');
      },
    });
    await assert.rejects(
      () => fetchDocuments(),
      /Set VITE_API_URL in Vercel and redeploy/
    );

    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error('Bad Gateway HTML');
      },
    });
    await assert.rejects(
      () => fetchDocuments(),
      /starting up or temporarily unavailable/
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test('exportDocumentFile serializes optional export query parameters and rejects invalid pageSize', async () => {
  const originalFetch = globalThis.fetch;
  const capturedUrls = [];
  globalThis.fetch = async (url) => {
    capturedUrls.push(url);
    return {
      ok: true,
      status: 200,
      headers: {
        get(name) {
          const lower = name.toLowerCase();
          if (lower === 'content-type') return 'application/pdf';
          if (lower === 'content-disposition') return 'attachment; filename="a4-spec.pdf"';
          return null;
        },
      },
      blob: async () => new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' }),
    };
  };

  try {
    await exportDocumentFile('doc-999', 'pdf', {
      pageSize: 'A4',
      includeToc: false,
      includeMetadata: false,
      includeStats: true,
    });
    assert.equal(
      capturedUrls[0],
      '/api/documents/doc-999/export?format=pdf&pageSize=a4&includeToc=false&includeMetadata=false&includeStats=true'
    );

    await assert.rejects(
      () => exportDocumentFile('doc-999', 'pdf', { pageSize: 'legal' }),
      /Unsupported PDF page size/
    );
    assert.equal(capturedUrls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
