import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  GitFork,
  Plus,
  Save,
} from 'lucide-react';
import BlockRenderer from '../components/BlockRenderer.jsx';
import { fetchDocumentById, updateDocument } from '../api/documentsApi.js';
import {
  QUICK_ADD_OPTIONS,
  appendChildBlockInTree,
  countAstBlocks,
  createBlockNode,
  deleteBlockFromTree,
  insertBlockAfterInTree,
  updateBlockInTree,
} from '../types/ast.js';

function AstOutlineNode({ node, depth = 0 }) {
  return (
    <li className="text-xs">
      <div
        className="flex items-center justify-between gap-2 rounded px-2 py-1 hover:bg-slate-100"
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700">
            {node.type}
          </span>
          <span className="truncate text-slate-600">
            {node.content?.trim() || '(empty)'}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[10px] text-slate-400">
          #{node.order}
        </span>
      </div>
      {node.children?.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <AstOutlineNode key={child.blockId} node={child} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function EditorPage() {
  const { id } = useParams();
  const [title, setTitle] = useState('');
  const [rootBlocks, setRootBlocks] = useState([]);
  const [version, setVersion] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [showOutline, setShowOutline] = useState(false);

  const newlyCreatedIdRef = useRef(null);

  useEffect(() => {
    let active = true;

    async function loadDocument() {
      try {
        setLoading(true);
        const doc = await fetchDocumentById(id);
        if (!active) return;
        setTitle(doc.title || 'Untitled Technical Spec');
        setRootBlocks(Array.isArray(doc.rootBlocks) ? doc.rootBlocks : []);
        setVersion(doc.version || 1);
        setIsDirty(false);
        setError('');
      } catch (err) {
        if (active) {
          setError(err.message || 'Failed to load document');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    loadDocument();
    return () => {
      active = false;
    };
  }, [id]);

  const handleSave = useCallback(async () => {
    const cleanTitle = title.trim() || 'Untitled Technical Spec';
    try {
      setSaving(true);
      setError('');
      const updated = await updateDocument(id, {
        title: cleanTitle,
        rootBlocks,
      });
      setTitle(updated.title);
      setRootBlocks(updated.rootBlocks || []);
      setVersion(updated.version || 1);
      setIsDirty(false);
      setStatusMessage(`Saved v${updated.version}`);
    } catch (err) {
      setError(err.message || 'Failed to save AST changes');
    } finally {
      setSaving(false);
    }
  }, [id, title, rootBlocks]);

  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && !loading) {
          handleSave();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, saving, loading]);

  const handleUpdateBlock = useCallback((blockId, patch) => {
    setRootBlocks((prev) => updateBlockInTree(prev, blockId, patch));
    setIsDirty(true);
    setStatusMessage('');
  }, []);

  const handleAddBlockAfter = useCallback((afterBlockId, newType) => {
    const newBlock = createBlockNode(newType);
    newlyCreatedIdRef.current = newBlock.blockId;
    setRootBlocks((prev) => insertBlockAfterInTree(prev, afterBlockId, newBlock));
    setIsDirty(true);
    setStatusMessage('');
  }, []);

  const handleAddChildBlock = useCallback((parentBlockId, newType) => {
    const newBlock = createBlockNode(newType, parentBlockId);
    newlyCreatedIdRef.current = newBlock.blockId;
    setRootBlocks((prev) => appendChildBlockInTree(prev, parentBlockId, newBlock));
    setIsDirty(true);
    setStatusMessage('');
  }, []);

  const handleDeleteBlock = useCallback((blockId) => {
    setRootBlocks((prev) => deleteBlockFromTree(prev, blockId));
    setIsDirty(true);
    setStatusMessage('');
  }, []);

  function handleAppendRootBlock(type) {
    setRootBlocks((prev) => {
      const newBlock = createBlockNode(type, null, prev.length);
      newlyCreatedIdRef.current = newBlock.blockId;
      return [...prev, newBlock];
    });
    setIsDirty(true);
    setStatusMessage('');
  }

  const totalBlocks = useMemo(() => countAstBlocks(rootBlocks), [rootBlocks]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Specs</span>
            </Link>

            <label htmlFor="document-title-input" className="visually-hidden">
              Document title
            </label>
            <input
              id="document-title-input"
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setIsDirty(true);
                setStatusMessage('');
              }}
              placeholder="Untitled Technical Spec"
              disabled={loading}
              className="min-w-0 flex-1 rounded-md border border-transparent hover:border-slate-200 focus:border-indigo-300 bg-transparent px-2 py-1 text-base font-semibold text-slate-900"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
              v{version} · {totalBlocks} {totalBlocks === 1 ? 'block' : 'blocks'}
            </span>

            <div aria-live="polite" className="text-xs font-medium">
              {isDirty ? (
                <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-1 text-amber-700 border border-amber-200">
                  Unsaved changes
                </span>
              ) : statusMessage ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700 border border-emerald-200">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {statusMessage}
                </span>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setShowOutline((prev) => !prev)}
              aria-pressed={showOutline}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                showOutline
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
              <span>AST Tree</span>
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60 transition-colors"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        <h1 className="visually-hidden">{title || 'Document AST Editor'}</h1>

        {error && (
          <div
            role="alert"
            className="mx-auto mb-6 flex max-w-3xl items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div
            className="mx-auto max-w-3xl space-y-4"
            aria-busy="true"
            aria-label="Loading document AST"
          >
            <div className="h-12 animate-pulse rounded-xl bg-white border border-slate-200" />
            <div className="h-28 animate-pulse rounded-xl bg-white border border-slate-200" />
          </div>
        ) : (
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
            <section
              aria-label="Document block editor"
              className="mx-auto w-full max-w-3xl flex-1 rounded-2xl border border-slate-200/90 bg-white p-6 sm:p-8 shadow-2xs"
            >
              {rootBlocks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-12 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    This document AST has no blocks yet.
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {QUICK_ADD_OPTIONS.slice(0, 4).map((opt) => (
                      <button
                        key={opt.type}
                        type="button"
                        onClick={() => handleAppendRootBlock(opt.type)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700 transition-colors"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {rootBlocks.map((node) => (
                    <BlockRenderer
                      key={node.blockId}
                      node={node}
                      depth={0}
                      parentType={null}
                      newlyCreatedIdRef={newlyCreatedIdRef}
                      onUpdate={handleUpdateBlock}
                      onAddAfter={handleAddBlockAfter}
                      onAddChild={handleAddChildBlock}
                      onDelete={handleDeleteBlock}
                    />
                  ))}
                </div>
              )}
            </section>

            {showOutline && (
              <aside
                aria-label="AST structure outline"
                className="w-full lg:w-72 shrink-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs"
              >
                <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    AST Structure
                  </h2>
                  <span className="text-[11px] font-mono text-slate-400">
                    {totalBlocks} nodes
                  </span>
                </div>
                {rootBlocks.length === 0 ? (
                  <p className="text-xs text-slate-400">Empty tree</p>
                ) : (
                  <ul className="space-y-0.5 max-h-[70vh] overflow-y-auto">
                    {rootBlocks.map((node) => (
                      <AstOutlineNode key={node.blockId} node={node} />
                    ))}
                  </ul>
                )}
              </aside>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
