import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Clock,
  FileCode2,
  GitBranch,
  Layers,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import {
  createDocument,
  deleteDocument,
  fetchDocuments,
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
  const deleteDialogRef = useRef(null);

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
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
              <GitBranch className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <span className="text-base font-semibold tracking-tight text-slate-900">
                SyncDoc
              </span>
              <p className="text-xs text-slate-500">
                AST-Backed Collaborative Document Engine
              </p>
            </div>
          </div>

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
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Technical Specifications
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Select a document to edit its block-level Abstract Syntax Tree.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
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
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          >
            {error}
          </div>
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
                ? 'No technical specs yet'
                : 'No matching documents'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {documents.length === 0
                ? 'Create your first structured AST document to start writing.'
                : 'Try adjusting your search query.'}
            </p>
            {documents.length === 0 && (
              <button
                type="button"
                onClick={handleCreateSpec}
                disabled={creating}
                className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 transition-colors"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>New Technical Spec</span>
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
