import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Clock,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  createDocument,
  deleteDocument,
  fetchDocuments,
  unlockDocument,
} from '../api/documentsApi.js';

function formatTimestamp(isoString) {
  if (!isoString) return 'Just now';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(isoString));
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState('');

  const [privateTitle, setPrivateTitle] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [privateFormError, setPrivateFormError] = useState('');

  const [unlockDocId, setUnlockDocId] = useState('');
  const [unlockKey, setUnlockKey] = useState('');
  const [showUnlockKey, setShowUnlockKey] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  const deleteDialogRef = useRef(null);
  const privateDialogRef = useRef(null);
  const unlockDialogRef = useRef(null);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    document.title = 'Technical Specifications | SyncDoc';
    return () => {
      document.title = 'SyncDoc — Collaborative AST Document Engine';
    };
  }, []);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        setLoading(true);
        const list = await fetchDocuments();
        if (active) {
          setDocuments(list);
          setError('');
        }
      } catch (err) {
        if (active) {
          setError(err.message || 'Failed to load documents');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    load();
    return () => {
      active = false;
    };
  }, []);

  async function handleCreateSpec() {
    try {
      setCreating(true);
      setError('');
      const created = await createDocument({
        title: 'Untitled Technical Spec',
      });
      navigate(`/documents/${created._id}`);
    } catch (err) {
      setError(err.message || 'Could not create technical spec');
      setCreating(false);
    }
  }

  function openPrivateModal() {
    setPrivateTitle('');
    setPrivateKey('');
    setShowPrivateKey(false);
    setPrivateFormError('');
    privateDialogRef.current?.showModal();
  }

  function closePrivateModal() {
    if (privateDialogRef.current?.open) {
      privateDialogRef.current.close();
    }
  }

  async function handleCreatePrivateSpec(e) {
    e.preventDefault();
    if (privateKey.trim().length < 6) {
      setPrivateFormError('Access key must be at least 6 characters.');
      return;
    }

    try {
      setCreating(true);
      setPrivateFormError('');
      const created = await createDocument({
        title: privateTitle.trim() || 'Private Technical Spec',
        visibility: 'private',
        accessKey: privateKey.trim(),
      });
      closePrivateModal();
      navigate(`/documents/${created._id}`);
    } catch (err) {
      setPrivateFormError(err.message || 'Could not create private spec');
      setCreating(false);
    }
  }

  function openUnlockModal() {
    setUnlockDocId('');
    setUnlockKey('');
    setShowUnlockKey(false);
    setUnlockError('');
    unlockDialogRef.current?.showModal();
  }

  function closeUnlockModal() {
    if (unlockDialogRef.current?.open) {
      unlockDialogRef.current.close();
    }
  }

  async function handleUnlockPrivateSpec(e) {
    e.preventDefault();
    const id = unlockDocId.trim();
    const key = unlockKey.trim();
    if (!id || !key) {
      setUnlockError('Document ID and access key are required.');
      return;
    }

    try {
      setUnlocking(true);
      setUnlockError('');
      await unlockDocument(id, key);
      closeUnlockModal();
      navigate(`/documents/${id}`);
    } catch (err) {
      setUnlockError(err.message || 'Invalid document ID or access key');
    } finally {
      setUnlocking(false);
    }
  }

  function openDeleteConfirm(doc) {
    setPendingDelete(doc);
    deleteDialogRef.current?.showModal();
  }

  function closeDeleteConfirm() {
    if (deleteDialogRef.current?.open) {
      deleteDialogRef.current.close();
    }
    setPendingDelete(null);
  }

  async function handleConfirmDelete() {
    if (!pendingDelete) return;
    const targetId = pendingDelete._id;
    try {
      setDeletingId(targetId);
      setError('');
      await deleteDocument(targetId);
      setDocuments((prev) => prev.filter((doc) => doc._id !== targetId));
      closeDeleteConfirm();
    } catch (err) {
      setError(err.message || 'Failed to delete document');
      closeDeleteConfirm();
    } finally {
      setDeletingId(null);
    }
  }

  const filteredDocuments = documents.filter((doc) =>
    doc.title.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <a href="#dashboard-main" className="visually-hidden skip-link">
        Skip to technical specifications
      </a>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
              <GitBranch className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-semibold tracking-tight text-slate-900">
                  SyncDoc
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  <span>CRDT + XSS Guard</span>
                </span>
              </div>
              <p className="text-xs text-slate-500">
                AST-Backed Collaborative Document Engine
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openUnlockModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              <KeyRound className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span>Unlock Hidden Spec</span>
            </button>

            <button
              type="button"
              onClick={openPrivateModal}
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-60 transition-colors"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>New Private Spec</span>
            </button>

            <button
              type="button"
              onClick={handleCreateSpec}
              disabled={creating}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60 transition-colors"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{creating ? 'Creating...' : 'New Technical Spec'}</span>
            </button>
          </div>
        </div>
      </header>

      <main id="dashboard-main" tabIndex={-1} className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Technical Specifications
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Workspace specs are listed below. Private specs remain hidden until unlocked by ID and access key.
            </p>
          </div>

          <search className="relative w-full sm:w-72">
            <label htmlFor="doc-search" className="visually-hidden">
              Filter documents by title
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="doc-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter specs..."
              className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400"
            />
          </search>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          >
            {error}
          </div>
        )}

        {!loading && searchQuery.trim() !== '' && (
          <p aria-live="polite" className="mb-3 text-xs font-medium text-slate-500">
            Showing {filteredDocuments.length} of {documents.length}{' '}
            {documents.length === 1 ? 'spec' : 'specs'}
          </p>
        )}

        {loading ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading documents">
            {[1, 2, 3].map((item) => (
              <div
                key={item}
                className="h-20 animate-pulse rounded-xl border border-slate-200 bg-white"
              />
            ))}
          </div>
        ) : filteredDocuments.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
            <FileCode2
              className="mx-auto h-10 w-10 text-slate-400"
              aria-hidden="true"
            />
            <h2 className="mt-3 text-base font-semibold text-slate-900">
              {documents.length === 0
                ? 'No workspace specs yet'
                : 'No matching documents'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {documents.length === 0
                ? 'Create a shared workspace spec or an encrypted-access private spec.'
                : 'Try adjusting your search query.'}
            </p>
            {documents.length === 0 ? (
              <button
                type="button"
                onClick={handleCreateSpec}
                disabled={creating}
                className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 transition-colors"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>New Technical Spec</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-5 inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
              >
                <span>Clear filter</span>
              </button>
            )}
          </div>
        ) : (
          <ul className="space-y-3">
            {filteredDocuments.map((doc) => (
              <li
                key={doc._id}
                className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-2xs hover:border-indigo-300 transition-colors"
              >
                <Link
                  to={`/documents/${doc._id}`}
                  className="min-w-0 flex-1 group"
                >
                  <div className="flex items-center gap-2.5">
                    <h2 className="truncate text-base font-semibold text-slate-900 group-hover:text-indigo-700 transition-colors">
                      {doc.title}
                    </h2>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                      v{doc.version || 1}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                      {doc.blockCount} {doc.blockCount === 1 ? 'block' : 'blocks'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      Updated {formatTimestamp(doc.updatedAt)}
                    </span>
                  </div>
                </Link>

                <button
                  type="button"
                  onClick={() => openDeleteConfirm(doc)}
                  disabled={deletingId === doc._id}
                  aria-label={`Delete ${doc.title}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Delete</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>

      <dialog
        ref={privateDialogRef}
        aria-labelledby="private-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          closePrivateModal();
        }}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <h1
          id="private-dialog-title"
          className="text-lg font-semibold text-slate-900"
        >
          Create Hidden Private Spec
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">
          Hidden specs are excluded from public listings and require your access key for REST &amp; WebSocket sync.
        </p>

        <form onSubmit={handleCreatePrivateSpec} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="private-doc-title"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Spec Title
            </label>
            <input
              id="private-doc-title"
              name="title"
              type="text"
              value={privateTitle}
              onChange={(e) => setPrivateTitle(e.target.value)}
              placeholder="Confidential Architecture Spec"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="private-doc-key"
                className="block text-xs font-medium text-slate-700"
              >
                Access Key <span aria-hidden="true">*</span>
              </label>
              <button
                type="button"
                aria-pressed={showPrivateKey}
                aria-label={showPrivateKey ? 'Hide access key' : 'Show access key'}
                aria-describedby="private-key-warning"
                onClick={() => setShowPrivateKey((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                {showPrivateKey ? (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{showPrivateKey ? 'Hide' : 'Show'}</span>
              </button>
            </div>
            <span id="private-key-warning" className="visually-hidden">
              Warning: showing the access key displays it on screen.
            </span>
            <input
              id="private-doc-key"
              name="accessKey"
              type={showPrivateKey ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={6}
              value={privateKey}
              onChange={(e) => {
                setPrivateKey(e.target.value);
                setPrivateFormError('');
              }}
              aria-describedby="private-key-help"
              placeholder="At least 6 characters"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <span id="private-key-help" className="mt-1 block text-xs text-slate-500">
              Hashed with scrypt on the server and never stored in plaintext.
            </span>
          </div>

          {privateFormError && (
            <p role="alert" className="text-xs font-medium text-rose-600">
              {privateFormError}
            </p>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              autoFocus
              onClick={closePrivateModal}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {creating ? 'Creating...' : 'Create Private Spec'}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={unlockDialogRef}
        aria-labelledby="unlock-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          closeUnlockModal();
        }}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <h1
          id="unlock-dialog-title"
          className="text-lg font-semibold text-slate-900"
        >
          Unlock Hidden Spec
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">
          Enter the document ID and secret access key to view and collaborate.
        </p>

        <form onSubmit={handleUnlockPrivateSpec} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="unlock-doc-id"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Document ID <span aria-hidden="true">*</span>
            </label>
            <input
              id="unlock-doc-id"
              name="documentId"
              type="text"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={unlockDocId}
              onChange={(e) => {
                setUnlockDocId(e.target.value);
                setUnlockError('');
              }}
              placeholder="Paste MongoDB document ID"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="unlock-doc-key"
                className="block text-xs font-medium text-slate-700"
              >
                Access Key <span aria-hidden="true">*</span>
              </label>
              <button
                type="button"
                aria-pressed={showUnlockKey}
                aria-label={showUnlockKey ? 'Hide access key' : 'Show access key'}
                onClick={() => setShowUnlockKey((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                {showUnlockKey ? (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{showUnlockKey ? 'Hide' : 'Show'}</span>
              </button>
            </div>
            <input
              id="unlock-doc-key"
              name="accessKey"
              type={showUnlockKey ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={unlockKey}
              onChange={(e) => {
                setUnlockKey(e.target.value);
                setUnlockError('');
              }}
              placeholder="Enter access key"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          {unlockError && (
            <p role="alert" className="text-xs font-medium text-rose-600">
              {unlockError}
            </p>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              autoFocus
              onClick={closeUnlockModal}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={unlocking}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {unlocking ? 'Verifying...' : 'Unlock Spec'}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={deleteDialogRef}
        aria-labelledby="delete-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          closeDeleteConfirm();
        }}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <h1
          id="delete-dialog-title"
          className="text-lg font-semibold text-slate-900"
        >
          Delete Technical Spec?
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          This will permanently remove{' '}
          <span className="font-medium text-slate-900">
            {pendingDelete?.title || 'this document'}
          </span>{' '}
          and its entire AST structure from MongoDB.
        </p>
        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            autoFocus
            onClick={closeDeleteConfirm}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirmDelete}
            disabled={Boolean(deletingId)}
            className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-60"
          >
            {deletingId ? 'Deleting...' : 'Delete Document'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
