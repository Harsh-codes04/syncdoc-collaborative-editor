import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Plus,
  Search,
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

function formatRevision(version) {
  const num = Number(version) || 1;
  return `v${String(num).padStart(2, '0')}`;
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
      document.title = 'SyncDoc — Technical Specifications';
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
    setCreating(false);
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
    <div className="min-h-screen bg-paper text-ink">
      <a href="#dashboard-main" className="visually-hidden skip-link">
        Skip to technical specifications
      </a>

      <header className="border-b border-rule bg-sheet">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-baseline gap-3">
            <Link
              to="/"
              className="group inline-flex items-center gap-2.5 text-ink"
            >
              <span
                aria-hidden="true"
                className="font-editorial inline-flex min-w-8 items-center justify-center rounded-[2px] border border-ink bg-ink px-1.5 py-0.5 text-lg font-medium leading-none text-sheet"
              >
                &sect;
              </span>
              <span className="font-editorial text-[1.4rem] font-semibold leading-none tracking-[-0.02em]">
                SyncDoc
              </span>
            </Link>
            <span className="hidden font-technical text-[0.6875rem] uppercase tracking-[0.12em] text-ink-muted sm:inline">
              Spec Index
            </span>
          </div>

          <nav aria-label="Workspace actions" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openUnlockModal}
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-rule px-3 py-1.5 text-[0.8125rem] font-medium text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Unlock</span>
            </button>

            <button
              type="button"
              onClick={openPrivateModal}
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-rule-strong bg-sheet px-3 py-1.5 text-[0.8125rem] font-medium text-ink hover:bg-stone disabled:opacity-55 transition-colors"
            >
              <Lock className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
              <span>Private Spec</span>
            </button>

            <button
              type="button"
              onClick={handleCreateSpec}
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-pine bg-pine px-3.5 py-1.5 text-[0.8125rem] font-medium text-sheet hover:border-pine-hover hover:bg-pine-hover disabled:opacity-60 transition-colors"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{creating ? 'Creating...' : 'New Spec'}</span>
            </button>
          </nav>
        </div>
      </header>

      <main id="dashboard-main" tabIndex={-1} className="mx-auto max-w-5xl px-5 py-10 sm:px-8 sm:py-12">
        <div className="mb-8 flex flex-col gap-5 border-b border-rule pb-6 md:flex-row md:items-end md:justify-between">
          <div className="max-w-xl">
            <p className="font-technical mb-2 text-[0.6875rem] uppercase tracking-[0.12em] text-ink-muted">
              Workspace Archive &middot; {documents.length} {documents.length === 1 ? 'document' : 'documents'}
            </p>
            <h1
              className="font-editorial font-medium tracking-[-0.025em] text-ink"
              style={{ fontSize: 'clamp(1.85rem, 1.45rem + 1.4vw, 2.5rem)', lineHeight: 1.12 }}
            >
              Technical Specifications
            </h1>
            <p className="mt-2.5 text-[0.9375rem] leading-[1.55] text-ink-soft">
              Shared engineering drafts and architecture notes. Private specs stay off this index and require their document ID and access key.
            </p>
          </div>

          <search className="relative w-full md:w-72">
            <label htmlFor="doc-search" className="visually-hidden">
              Filter documents by title
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              id="doc-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by title..."
              className="w-full rounded-[3px] border border-rule-strong bg-sheet py-2 pl-9 pr-3 text-[0.875rem] text-ink placeholder:text-ink-placeholder"
            />
          </search>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-[3px] border border-oxblood-line bg-oxblood-wash px-4 py-3 text-[0.875rem] text-oxblood"
          >
            {error}
          </div>
        )}

        {!loading && searchQuery.trim() !== '' && (
          <p aria-live="polite" className="font-technical mb-3 text-[0.75rem] text-ink-muted">
            Showing {filteredDocuments.length} of {documents.length}{' '}
            {documents.length === 1 ? 'spec' : 'specs'}
          </p>
        )}

        {loading ? (
          <div
            className="spec-sheet divide-y divide-rule rounded-[3px]"
            aria-busy="true"
            aria-label="Loading documents"
          >
            {[1, 2, 3].map((item) => (
              <div key={item} className="flex items-center justify-between gap-4 px-5 py-5">
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-2/5 animate-pulse rounded-[2px] bg-stone" />
                  <div className="h-3 w-1/4 animate-pulse rounded-[2px] bg-stone" />
                </div>
                <div className="h-7 w-16 animate-pulse rounded-[2px] bg-stone" />
              </div>
            ))}
          </div>
        ) : filteredDocuments.length === 0 ? (
          <div className="rounded-[3px] border border-dashed border-rule-strong bg-sheet/70 px-6 py-16 text-center">
            <p className="font-editorial text-[1.35rem] font-medium text-ink">
              {documents.length === 0
                ? 'No workspace specs on file yet'
                : 'No specifications match that filter'}
            </p>
            <p className="mx-auto mt-2 max-w-md text-[0.875rem] leading-[1.6] text-ink-soft">
              {documents.length === 0
                ? 'Start a shared specification draft, or create a private spec protected by a scrypt-hashed access key.'
                : 'Clear the filter or try a different keyword.'}
            </p>
            {documents.length === 0 ? (
              <button
                type="button"
                onClick={handleCreateSpec}
                disabled={creating}
                className="mt-6 inline-flex items-center gap-1.5 rounded-[3px] border border-pine bg-pine px-4 py-2 text-[0.875rem] font-medium text-sheet hover:border-pine-hover hover:bg-pine-hover disabled:opacity-60 transition-colors"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Create First Spec</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-6 inline-flex items-center gap-1.5 rounded-[3px] border border-rule-strong bg-sheet px-4 py-2 text-[0.875rem] font-medium text-ink hover:bg-stone transition-colors"
              >
                <span>Clear Filter</span>
              </button>
            )}
          </div>
        ) : (
          <section aria-label="Workspace specifications" className="spec-sheet rounded-[3px]">
            <div
              aria-hidden="true"
              className="hidden grid-cols-[4.5rem_1fr_6.5rem_9.5rem_4.5rem] items-center gap-4 border-b border-rule bg-stone/70 px-5 py-2.5 font-technical text-[0.6875rem] uppercase tracking-[0.1em] text-ink-muted sm:grid"
            >
              <span>Rev</span>
              <span>Title</span>
              <span className="text-right">Blocks</span>
              <span className="text-right">Updated</span>
              <span className="sr-only">Actions</span>
            </div>

            <ul className="divide-y divide-rule">
              {filteredDocuments.map((doc) => (
                <li
                  key={doc._id}
                  className="group grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-4 hover:bg-stone/50 transition-colors sm:grid-cols-[4.5rem_1fr_6.5rem_9.5rem_4.5rem] sm:gap-4 sm:px-5"
                >
                  <span className="hidden font-technical text-[0.75rem] font-medium text-pine sm:block">
                    {formatRevision(doc.version)}
                  </span>

                  <Link
                    to={`/documents/${doc._id}`}
                    className="min-w-0 group/link focus-visible:rounded-[2px]"
                  >
                    <div className="flex items-center gap-2">
                      <h2 className="font-editorial truncate text-[1.125rem] font-medium leading-[1.3] text-ink group-hover/link:text-pine transition-colors">
                        {doc.title}
                      </h2>
                      <ArrowUpRight
                        className="h-3.5 w-3.5 shrink-0 text-ink-muted opacity-0 group-hover/link:opacity-100 group-hover/link:text-pine transition-opacity"
                        aria-hidden="true"
                      />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-technical text-[0.75rem] text-ink-muted sm:hidden">
                      <span className="text-pine">{formatRevision(doc.version)}</span>
                      <span>
                        {doc.blockCount} {doc.blockCount === 1 ? 'block' : 'blocks'}
                      </span>
                      <span>{formatTimestamp(doc.updatedAt)}</span>
                    </div>
                  </Link>

                  <span className="hidden text-right font-technical text-[0.75rem] text-ink-soft sm:block">
                    {doc.blockCount}
                  </span>

                  <span className="hidden text-right font-technical text-[0.75rem] text-ink-muted sm:block">
                    {formatTimestamp(doc.updatedAt)}
                  </span>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => openDeleteConfirm(doc)}
                      disabled={deletingId === doc._id}
                      aria-label={`Delete ${doc.title}`}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-transparent px-2 py-1.5 text-[0.75rem] font-medium text-ink-muted hover:border-oxblood-line hover:bg-oxblood-wash hover:text-oxblood disabled:opacity-50 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="sr-only sm:not-sr-only">Delete</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-4 font-technical text-[0.6875rem] text-ink-muted">
          <span>SyncDoc &middot; Collaborative AST Document Engine</span>
          <span>HTML &middot; PDF &middot; Markdown export inside any spec</span>
        </footer>
      </main>

      <dialog
        ref={privateDialogRef}
        aria-labelledby="private-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          closePrivateModal();
        }}
        className="doc-dialog m-auto w-[calc(100%-2rem)] max-w-md rounded-[4px] border border-rule-strong bg-sheet p-6"
      >
        <div className="border-b border-rule pb-3">
          <p className="font-technical text-[0.6875rem] uppercase tracking-[0.1em] text-pine">
            Restricted Draft
          </p>
          <h1
            id="private-dialog-title"
            className="font-editorial mt-1 text-[1.45rem] font-medium leading-[1.2] text-ink"
          >
            New Private Spec
          </h1>
        </div>
        <p className="mt-3 text-[0.875rem] leading-[1.55] text-ink-soft">
          Excluded from the public workspace index. Your access key is required for REST requests, exports, and live sync.
        </p>

        <form onSubmit={handleCreatePrivateSpec} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="private-doc-title"
              className="mb-1.5 block text-[0.8125rem] font-medium text-ink"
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
              className="w-full rounded-[3px] border border-rule-strong bg-paper/45 px-3 py-2 text-[0.875rem] text-ink placeholder:text-ink-placeholder"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="private-doc-key"
                className="block text-[0.8125rem] font-medium text-ink"
              >
                Access Key <span aria-hidden="true">*</span>
              </label>
              <button
                type="button"
                aria-pressed={showPrivateKey}
                aria-label={showPrivateKey ? 'Hide access key' : 'Show access key'}
                aria-describedby="private-key-warning"
                onClick={() => setShowPrivateKey((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[0.75rem] font-medium text-pine hover:text-pine-hover"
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
              className="font-technical w-full rounded-[3px] border border-rule-strong bg-paper/45 px-3 py-2 text-[0.875rem] text-ink placeholder:text-ink-placeholder"
            />
            <span id="private-key-help" className="mt-1.5 block text-[0.75rem] text-ink-muted">
              Hashed with scrypt on the server; never stored in plaintext.
            </span>
          </div>

          {privateFormError && (
            <p role="alert" className="text-[0.8125rem] font-medium text-oxblood">
              {privateFormError}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-rule pt-4">
            <button
              type="button"
              autoFocus
              onClick={closePrivateModal}
              className="rounded-[3px] border border-rule px-4 py-2 text-[0.8125rem] font-medium text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-[3px] border border-pine bg-pine px-4 py-2 text-[0.8125rem] font-medium text-sheet hover:border-pine-hover hover:bg-pine-hover disabled:opacity-60 transition-colors"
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
        className="doc-dialog m-auto w-[calc(100%-2rem)] max-w-md rounded-[4px] border border-rule-strong bg-sheet p-6"
      >
        <div className="border-b border-rule pb-3">
          <p className="font-technical text-[0.6875rem] uppercase tracking-[0.1em] text-pine">
            Key Verification
          </p>
          <h1
            id="unlock-dialog-title"
            className="font-editorial mt-1 text-[1.45rem] font-medium leading-[1.2] text-ink"
          >
            Unlock Hidden Spec
          </h1>
        </div>
        <p className="mt-3 text-[0.875rem] leading-[1.55] text-ink-soft">
          Enter the document identifier and secret access key to open and collaborate.
        </p>

        <form onSubmit={handleUnlockPrivateSpec} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="unlock-doc-id"
              className="mb-1.5 block text-[0.8125rem] font-medium text-ink"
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
              className="font-technical w-full rounded-[3px] border border-rule-strong bg-paper/45 px-3 py-2 text-[0.8125rem] text-ink placeholder:text-ink-placeholder"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="unlock-doc-key"
                className="block text-[0.8125rem] font-medium text-ink"
              >
                Access Key <span aria-hidden="true">*</span>
              </label>
              <button
                type="button"
                aria-pressed={showUnlockKey}
                aria-label={showUnlockKey ? 'Hide access key' : 'Show access key'}
                onClick={() => setShowUnlockKey((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[0.75rem] font-medium text-pine hover:text-pine-hover"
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
              className="font-technical w-full rounded-[3px] border border-rule-strong bg-paper/45 px-3 py-2 text-[0.875rem] text-ink placeholder:text-ink-placeholder"
            />
          </div>

          {unlockError && (
            <p role="alert" className="text-[0.8125rem] font-medium text-oxblood">
              {unlockError}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-rule pt-4">
            <button
              type="button"
              autoFocus
              onClick={closeUnlockModal}
              className="rounded-[3px] border border-rule px-4 py-2 text-[0.8125rem] font-medium text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={unlocking}
              className="rounded-[3px] border border-pine bg-pine px-4 py-2 text-[0.8125rem] font-medium text-sheet hover:border-pine-hover hover:bg-pine-hover disabled:opacity-60 transition-colors"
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
        className="doc-dialog m-auto w-[calc(100%-2rem)] max-w-md rounded-[4px] border border-rule-strong bg-sheet p-6"
      >
        <div className="border-b border-rule pb-3">
          <p className="font-technical text-[0.6875rem] uppercase tracking-[0.1em] text-oxblood">
            Permanent Action
          </p>
          <h1
            id="delete-dialog-title"
            className="font-editorial mt-1 text-[1.45rem] font-medium leading-[1.2] text-ink"
          >
            Delete specification?
          </h1>
        </div>
        <p className="mt-3 text-[0.875rem] leading-[1.6] text-ink-soft">
          This permanently removes{' '}
          <span className="font-medium text-ink">
            {pendingDelete?.title || 'this document'}
          </span>{' '}
          and its full AST structure from the database.
        </p>
        <div className="mt-6 flex justify-end gap-2 border-t border-rule pt-4">
          <button
            type="button"
            autoFocus
            onClick={closeDeleteConfirm}
            className="rounded-[3px] border border-rule px-4 py-2 text-[0.8125rem] font-medium text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirmDelete}
            disabled={Boolean(deletingId)}
            className="rounded-[3px] border border-oxblood bg-oxblood px-4 py-2 text-[0.8125rem] font-medium text-sheet hover:border-oxblood-hover hover:bg-oxblood-hover disabled:opacity-60 transition-colors"
          >
            {deletingId ? 'Deleting...' : 'Delete Spec'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
