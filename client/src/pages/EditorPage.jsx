import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  GitFork,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Save,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import BlockRenderer from '../components/BlockRenderer.jsx';
import {
  EXPORT_FORMAT_META,
  exportDocumentFile,
  fetchDocumentById,
  triggerBlobDownload,
  unlockDocument,
  updateDocument,
} from '../api/documentsApi.js';
import { useCollaborativeDoc } from '../hooks/useCollaborativeDoc.js';
import {
  QUICK_ADD_OPTIONS,
  appendChildBlockInTree,
  countAstBlocks,
  createBlockNode,
  deleteBlockFromTree,
  insertBlockAfterInTree,
  reconcileAstWithPrev,
  updateBlockInTree,
} from '../types/ast.js';
import {
  computeGlobalSelectionBounds,
  createNodeSelectionState,
  formatAstPathLabel,
  getAdjacentAstNodeTarget,
  getAstBoundaryNodeTarget,
  getPostDeleteFocusTarget,
  reconcileSelectionAfterAstChange,
  resolveEditableNodeTarget,
} from '../types/cursorBounds.js';

function AstOutlineNode({
  node,
  depth = 0,
  activeBlockId = null,
  activeSelection = null,
  onSelectNode,
}) {
  const isActive = activeBlockId === node.blockId;
  return (
    <li className="text-xs">
      <button
        type="button"
        onClick={() => onSelectNode?.(node.blockId)}
        aria-current={isActive ? 'location' : undefined}
        className={`w-full flex items-center justify-between gap-2 rounded px-2 py-1 text-left transition-colors ${
          isActive
            ? 'bg-indigo-50 text-indigo-900 ring-1 ring-indigo-200'
            : 'hover:bg-slate-100 text-slate-600'
        }`}
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700">
            {node.type}
          </span>
          <span className="truncate">
            {node.content?.trim() || '(empty)'}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[10px] text-slate-400">
          {isActive && activeSelection
            ? activeSelection.isCollapsed
              ? `${activeSelection.line}:${activeSelection.column}`
              : `[${activeSelection.start}..${activeSelection.end}]`
            : `#${node.order}`}
        </span>
      </button>
      {node.children?.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <AstOutlineNode
              key={child.blockId}
              node={child}
              depth={depth + 1}
              activeBlockId={activeBlockId}
              activeSelection={activeSelection}
              onSelectNode={onSelectNode}
            />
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
  const [visibility, setVisibility] = useState('workspace');
  const [loading, setLoading] = useState(true);
  const [requiresUnlock, setRequiresUnlock] = useState(false);
  const [unlockKey, setUnlockKey] = useState('');
  const [showUnlockKey, setShowUnlockKey] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [showOutline, setShowOutline] = useState(false);
  const [activeSelection, setActiveSelection] = useState(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState('');

  const exportTriggerId = useId();
  const exportMenuId = useId();
  const newlyCreatedIdRef = useRef(null);
  const rootBlocksRef = useRef(rootBlocks);
  const activeSelectionRef = useRef(activeSelection);
  const preferredColumnRef = useRef(null);
  const preservingPreferredColumnRef = useRef(false);
  const blockInputRefs = useRef(new Map());
  const exportContainerRef = useRef(null);
  const exportTriggerRef = useRef(null);
  const exportItemRefs = useRef([]);
  const exportFocusOnOpenRef = useRef(false);
  rootBlocksRef.current = rootBlocks;
  activeSelectionRef.current = activeSelection;

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    if (requiresUnlock) {
      document.title = 'Locked Spec | SyncDoc';
    } else {
      const cleanTitle = title.trim() || 'Untitled Technical Spec';
      document.title = `${cleanTitle} | SyncDoc`;
    }
    return () => {
      document.title = 'SyncDoc — Collaborative AST Document Engine';
    };
  }, [title, requiresUnlock]);

  useEffect(() => {
    let active = true;

    async function loadDocument() {
      try {
        setLoading(true);
        setRequiresUnlock(false);
        const doc = await fetchDocumentById(id);
        if (!active) return;
        setTitle(doc.title || 'Untitled Technical Spec');
        setRootBlocks(Array.isArray(doc.rootBlocks) ? doc.rootBlocks : []);
        setVersion(doc.version || 1);
        setVisibility(doc.visibility || 'workspace');
        setIsDirty(false);
        setError('');
      } catch (err) {
        if (!active) return;
        if (err.requiresKey || err.status === 403) {
          setRequiresUnlock(true);
          setError('');
        } else {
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

  const handleRemoteSync = useCallback((remoteAst, remoteVersion) => {
    if (!remoteAst) return;
    setTitle(remoteAst.title || 'Untitled Technical Spec');
    const prevBlocks = rootBlocksRef.current;
    const nextBlocks = reconcileAstWithPrev(prevBlocks, remoteAst.rootBlocks || []);
    rootBlocksRef.current = nextBlocks;
    setRootBlocks(nextBlocks);
    setActiveSelection((prevSel) =>
      reconcileSelectionAfterAstChange(prevSel, nextBlocks, prevBlocks)
    );
    if (typeof remoteVersion === 'number') {
      setVersion(remoteVersion);
    }
    setIsDirty(false);
  }, []);

  const handlePersisted = useCallback((payload) => {
    if (typeof payload?.version === 'number') {
      setVersion(payload.version);
      setStatusMessage(`Synced v${payload.version}`);
      setIsDirty(false);
      setSaving(false);
    }
  }, []);

  const handleSyncError = useCallback((message) => {
    setError(message);
    setSaving(false);
  }, []);

  const {
    currentUserId,
    displayName,
    updateDisplayName,
    connectionStatus,
    collaborators,
    locks,
    lockNotice,
    requestBlockLock,
    releaseBlockLock,
    syncPresenceSelection,
    syncLocalTitle,
    syncLocalBlockPatch,
    syncLocalInsertAfter,
    syncLocalAppendChild,
    syncLocalAppendRoot,
    syncLocalDelete,
    flushToServer,
  } = useCollaborativeDoc({
    docId: id,
    enabled: !loading && !requiresUnlock,
    onRemoteSync: handleRemoteSync,
    onPersisted: handlePersisted,
    onError: handleSyncError,
  });

  async function handleUnlockSubmit(e) {
    e.preventDefault();
    if (!unlockKey.trim()) return;
    try {
      setUnlocking(true);
      setError('');
      const doc = await unlockDocument(id, unlockKey.trim());
      setTitle(doc.title || 'Untitled Technical Spec');
      setRootBlocks(Array.isArray(doc.rootBlocks) ? doc.rootBlocks : []);
      setVersion(doc.version || 1);
      setVisibility(doc.visibility || 'private');
      setRequiresUnlock(false);
      setUnlockKey('');
    } catch (err) {
      setError(err.message || 'Access key rejected');
    } finally {
      setUnlocking(false);
    }
  }

  const handleSave = useCallback(async () => {
    if (connectionStatus === 'connected' && flushToServer()) {
      setSaving(true);
      setError('');
      return;
    }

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
  }, [id, title, rootBlocks, connectionStatus, flushToServer]);

  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && !loading && !requiresUnlock) {
          handleSave();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, saving, loading, requiresUnlock]);

  const registerBlockInputRef = useCallback((blockId, element) => {
    if (!blockId) return;
    if (element) {
      blockInputRefs.current.set(blockId, element);
    } else {
      blockInputRefs.current.delete(blockId);
    }
  }, []);

  const handleSelectionChange = useCallback(
    (blockId, start, end, direction = 'none', options = {}) => {
      const nextSelection = createNodeSelectionState(
        rootBlocksRef.current,
        blockId,
        start,
        end,
        direction
      );
      const prevSel = activeSelectionRef.current;
      const isSamePosition =
        prevSel &&
        nextSelection &&
        prevSel.blockId === nextSelection.blockId &&
        prevSel.start === nextSelection.start &&
        prevSel.end === nextSelection.end;
      if (
        !options.preservePreferredColumn &&
        !preservingPreferredColumnRef.current &&
        !isSamePosition
      ) {
        preferredColumnRef.current = null;
      }
      setActiveSelection(nextSelection);
      syncPresenceSelection(nextSelection);
    },
    [syncPresenceSelection]
  );

  const focusBlockAtOffset = useCallback(
    (blockId, start = 0, end = start, direction = 'none', options = {}) => {
      const targetEl = blockInputRefs.current.get(blockId);
      if (!targetEl) return false;
      const preservePreferredColumn = Boolean(options.preservePreferredColumn);
      preservingPreferredColumnRef.current = preservePreferredColumn;
      try {
        targetEl.focus();
        const maxLen = targetEl.value?.length ?? 0;
        const safeStart = Math.max(0, Math.min(maxLen, start));
        const safeEnd = Math.max(0, Math.min(maxLen, end));
        targetEl.setSelectionRange(safeStart, safeEnd, direction);
        if (typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ block: 'nearest' });
        }
        handleSelectionChange(blockId, safeStart, safeEnd, direction, {
          preservePreferredColumn,
        });
      } finally {
        preservingPreferredColumnRef.current = false;
      }
      return true;
    },
    [handleSelectionChange]
  );

  const handleNavigateAcrossBlocks = useCallback(
    (blockId, directionOrIntent, event) => {
      const intent =
        typeof directionOrIntent === 'string'
          ? { direction: directionOrIntent, axis: 'horizontal', column: null }
          : directionOrIntent;
      if (!intent?.direction) return;

      const isVertical = intent.axis === 'vertical';
      let target = null;
      if (intent.direction === 'first' || intent.direction === 'last') {
        preferredColumnRef.current = null;
        target = getAstBoundaryNodeTarget(rootBlocksRef.current, intent.direction);
      } else if (isVertical) {
        const targetCol =
          preferredColumnRef.current ?? intent.column ?? 1;
        preferredColumnRef.current = targetCol;
        target = getAdjacentAstNodeTarget(
          rootBlocksRef.current,
          blockId,
          intent.direction,
          { axis: 'vertical', preferredColumn: targetCol }
        );
      } else {
        preferredColumnRef.current = null;
        target = getAdjacentAstNodeTarget(
          rootBlocksRef.current,
          blockId,
          intent.direction
        );
      }

      if (!target) return;
      if (
        focusBlockAtOffset(target.blockId, target.offset, target.offset, 'none', {
          preservePreferredColumn: isVertical,
        })
      ) {
        event?.preventDefault();
      }
    },
    [focusBlockAtOffset]
  );

  const handleUpdateBlock = useCallback(
    (blockId, patch, selStart, selEnd, selDirection) => {
      syncLocalBlockPatch(blockId, patch);
      const nextBlocks = updateBlockInTree(rootBlocksRef.current, blockId, patch);
      rootBlocksRef.current = nextBlocks;
      setRootBlocks(nextBlocks);
      if (selStart !== undefined) {
        preferredColumnRef.current = null;
        const nextSelection = createNodeSelectionState(
          nextBlocks,
          blockId,
          selStart,
          selEnd ?? selStart,
          selDirection || 'none'
        );
        setActiveSelection(nextSelection);
        syncPresenceSelection(nextSelection);
      }
      setIsDirty(true);
      setStatusMessage('');
    },
    [syncLocalBlockPatch, syncPresenceSelection]
  );

  const handleAddBlockAfter = useCallback(
    (afterBlockId, newType) => {
      const newBlock = createBlockNode(newType);
      newlyCreatedIdRef.current = newBlock.blockId;
      syncLocalInsertAfter(afterBlockId, newBlock);
      const nextBlocks = insertBlockAfterInTree(rootBlocksRef.current, afterBlockId, newBlock);
      rootBlocksRef.current = nextBlocks;
      setRootBlocks(nextBlocks);
      setIsDirty(true);
      setStatusMessage('');
    },
    [syncLocalInsertAfter]
  );

  const handleAddChildBlock = useCallback(
    (parentBlockId, newType) => {
      const newBlock = createBlockNode(newType, parentBlockId);
      newlyCreatedIdRef.current = newBlock.blockId;
      syncLocalAppendChild(parentBlockId, newBlock);
      const nextBlocks = appendChildBlockInTree(rootBlocksRef.current, parentBlockId, newBlock);
      rootBlocksRef.current = nextBlocks;
      setRootBlocks(nextBlocks);
      setIsDirty(true);
      setStatusMessage('');
    },
    [syncLocalAppendChild]
  );

  const handleDeleteBlock = useCallback(
    (blockId) => {
      const prevBlocks = rootBlocksRef.current;
      const activeBlockEl =
        typeof document !== 'undefined'
          ? document.activeElement?.closest?.('[data-block-id]')
          : null;
      const shouldRestoreFocus =
        Boolean(activeSelectionRef.current?.pathBlockIds?.includes(blockId)) ||
        activeBlockEl?.getAttribute('data-block-id') === blockId;
      const fallbackTarget = shouldRestoreFocus
        ? getPostDeleteFocusTarget(prevBlocks, blockId)
        : null;

      syncLocalDelete(blockId);
      const nextBlocks = deleteBlockFromTree(prevBlocks, blockId);
      rootBlocksRef.current = nextBlocks;
      setRootBlocks(nextBlocks);
      setActiveSelection((prevSel) => {
        const nextSel = reconcileSelectionAfterAstChange(prevSel, nextBlocks, prevBlocks);
        if (prevSel?.pathBlockIds?.includes(blockId) && !fallbackTarget) {
          syncPresenceSelection(null);
        }
        return nextSel;
      });
      if (fallbackTarget) {
        requestAnimationFrame(() => {
          focusBlockAtOffset(
            fallbackTarget.blockId,
            fallbackTarget.offset,
            fallbackTarget.offset
          );
        });
      }
      setIsDirty(true);
      setStatusMessage('');
    },
    [focusBlockAtOffset, syncLocalDelete, syncPresenceSelection]
  );

  function handleAppendRootBlock(type) {
    const newBlock = createBlockNode(type, null, rootBlocksRef.current.length);
    newlyCreatedIdRef.current = newBlock.blockId;
    syncLocalAppendRoot(newBlock);
    const nextBlocks = [...rootBlocksRef.current, newBlock];
    rootBlocksRef.current = nextBlocks;
    setRootBlocks(nextBlocks);
    setIsDirty(true);
    setStatusMessage('');
  }

  useEffect(() => {
    if (!exportMenuOpen) return undefined;

    if (exportFocusOnOpenRef.current) {
      exportFocusOnOpenRef.current = false;
      requestAnimationFrame(() => {
        exportItemRefs.current[0]?.focus();
      });
    }

    function handlePointerDown(event) {
      if (!exportContainerRef.current?.contains(event.target)) {
        setExportMenuOpen(false);
      }
    }

    function handleFocusIn(event) {
      if (!exportContainerRef.current?.contains(event.target)) {
        setExportMenuOpen(false);
      }
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [exportMenuOpen]);

  function handleExportTriggerKeyDown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!exportMenuOpen) {
        exportFocusOnOpenRef.current = true;
        setExportMenuOpen(true);
      } else {
        exportItemRefs.current[0]?.focus();
      }
    } else if (event.key === 'Escape' && exportMenuOpen) {
      event.preventDefault();
      setExportMenuOpen(false);
    }
  }

  function handleExportMenuKeyDown(event) {
    const items = exportItemRefs.current.filter(Boolean);
    if (items.length === 0) return;
    const currentIdx = items.indexOf(document.activeElement);

    if (event.key === 'Escape') {
      event.preventDefault();
      setExportMenuOpen(false);
      exportTriggerRef.current?.focus();
      return;
    }

    if (event.key === 'Tab') {
      setExportMenuOpen(false);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(currentIdx + 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  async function handleExportFormat(format) {
    setExportMenuOpen(false);
    try {
      setExportingFormat(format);
      setError('');
      const result = await exportDocumentFile(id, format);
      triggerBlobDownload(result.blob, result.filename);
      setStatusMessage(`Exported ${result.filename}`);
    } catch (err) {
      if (err.requiresKey || err.status === 403) {
        setRequiresUnlock(true);
      } else {
        setError(err.message || `Failed to export ${format.toUpperCase()}`);
      }
    } finally {
      setExportingFormat('');
    }
  }

  const totalBlocks = useMemo(() => countAstBlocks(rootBlocks), [rootBlocks]);
  const globalBounds = useMemo(
    () => computeGlobalSelectionBounds(rootBlocks, activeSelection),
    [rootBlocks, activeSelection]
  );

  if (requiresUnlock) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
        <header className="border-b border-slate-200 bg-white px-6 py-4">
          <div className="mx-auto max-w-5xl flex items-center justify-between">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back to Specs</span>
            </Link>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Protected Document</span>
            </span>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-6 py-12">
          <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 mb-4">
              <KeyRound className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Private Technical Spec Locked
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Document data is hidden until verified with its secret access key.
            </p>

            <form onSubmit={handleUnlockSubmit} className="mt-5 space-y-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="page-unlock-key"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Access Key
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
                  id="page-unlock-key"
                  name="accessKey"
                  type={showUnlockKey ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={unlockKey}
                  onChange={(e) => setUnlockKey(e.target.value)}
                  placeholder="Enter document access key"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>

              {error && (
                <p role="alert" className="text-xs font-medium text-rose-600">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={unlocking}
                className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {unlocking ? 'Verifying...' : 'Unlock & Connect'}
              </button>
            </form>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <a href="#editor-main" className="visually-hidden skip-link">
        Skip to document editor
      </a>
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
                const nextTitle = e.target.value;
                setTitle(nextTitle);
                syncLocalTitle(nextTitle);
                setIsDirty(true);
                setStatusMessage('');
              }}
              placeholder="Untitled Technical Spec"
              disabled={loading}
              className="min-w-0 flex-1 rounded-md border border-transparent hover:border-slate-200 focus:border-indigo-300 bg-transparent px-2 py-1 text-base font-semibold text-slate-900"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {visibility === 'private' && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 border border-indigo-200">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>Private</span>
              </span>
            )}

            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium border ${
                connectionStatus === 'connected'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : connectionStatus === 'connecting'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {connectionStatus === 'connected' ? (
                <Wifi className="h-3 w-3" aria-hidden="true" />
              ) : (
                <WifiOff className="h-3 w-3" aria-hidden="true" />
              )}
              <span>
                {connectionStatus === 'connected'
                  ? 'CRDT Live'
                  : connectionStatus === 'connecting'
                    ? 'Syncing...'
                    : 'Offline'}
              </span>
            </span>

            {collaborators.length > 0 && (
              <div
                className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1"
                aria-label={`${collaborators.length} active collaborators`}
              >
                <Users className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <div className="flex -space-x-1">
                  {collaborators.slice(0, 4).map((user) => (
                    <span
                      key={user.socketId || user.userId}
                      title={user.name}
                      style={{ backgroundColor: user.color || '#4f46e5' }}
                      className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold text-white ring-2 ring-white"
                    >
                      {(user.name || 'C').charAt(0).toUpperCase()}
                    </span>
                  ))}
                </div>
                <span className="text-xs font-medium text-slate-600">
                  {collaborators.length}
                </span>
              </div>
            )}

            <label htmlFor="collab-name-input" className="visually-hidden">
              Your collaborator display name
            </label>
            <input
              id="collab-name-input"
              type="text"
              value={displayName}
              onChange={(e) => updateDisplayName(e.target.value)}
              maxLength={40}
              aria-label="Collaborator display name"
              className="w-28 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700"
            />

            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
              v{version} · {totalBlocks} {totalBlocks === 1 ? 'block' : 'blocks'}
            </span>

            <div aria-live="polite" className="text-xs font-medium">
              {isDirty ? (
                <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-1 text-amber-700 border border-amber-200">
                  Unsaved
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

            <div ref={exportContainerRef} className="relative">
              <button
                ref={exportTriggerRef}
                id={exportTriggerId}
                type="button"
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                aria-controls={exportMenuId}
                disabled={loading || Boolean(exportingFormat)}
                onClick={() => {
                  exportFocusOnOpenRef.current = false;
                  setExportMenuOpen((prev) => !prev);
                }}
                onKeyDown={handleExportTriggerKeyDown}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                  exportMenuOpen
                    ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {exportingFormat
                    ? `Exporting ${exportingFormat.toUpperCase()}...`
                    : 'Export'}
                </span>
                <ChevronDown className="h-3 w-3 opacity-75" aria-hidden="true" />
              </button>

              {exportMenuOpen && (
                <div
                  id={exportMenuId}
                  role="menu"
                  aria-labelledby={exportTriggerId}
                  onKeyDown={handleExportMenuKeyDown}
                  className="absolute right-0 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg z-30"
                >
                  {Object.entries(EXPORT_FORMAT_META).map(([format, meta], idx) => (
                    <button
                      key={format}
                      ref={(el) => {
                        exportItemRefs.current[idx] = el;
                      }}
                      type="button"
                      role="menuitem"
                      onClick={() => handleExportFormat(format)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 focus-visible:bg-indigo-50 focus-visible:text-indigo-700 transition-colors"
                    >
                      <span>{meta.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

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

      <main id="editor-main" tabIndex={-1} className="mx-auto max-w-6xl px-6 py-8">
        <h1 className="visually-hidden">{title || 'Document AST Editor'}</h1>

        {lockNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mx-auto mb-4 flex max-w-3xl items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-800"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{lockNotice}</span>
          </div>
        )}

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
                <>
                  <div
                    role="status"
                    aria-live="polite"
                    aria-label="Active AST cursor and selection bounds"
                    className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-2 text-xs text-slate-600"
                  >
                    {activeSelection ? (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 border border-indigo-200">
                            <Layers className="h-3 w-3" aria-hidden="true" />
                            <span>
                              Node #{formatAstPathLabel(activeSelection.pathIndices)}
                            </span>
                          </span>
                          <span className="font-medium text-slate-800 capitalize">
                            {globalBounds?.ancestorTypes?.length > 1
                              ? globalBounds.ancestorTypes.join(' › ')
                              : activeSelection.nodeType}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            Depth {activeSelection.depth} ({activeSelection.flatIndex + 1}/
                            {activeSelection.totalNodes})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                          <span className="rounded bg-white px-2 py-0.5 border border-slate-200 text-slate-700">
                            Ln {activeSelection.line}, Col {activeSelection.column}
                          </span>
                          <span className="rounded bg-white px-2 py-0.5 border border-slate-200 text-slate-700">
                            {activeSelection.isCollapsed
                              ? `Caret ${activeSelection.start}/${activeSelection.contentLength}`
                              : `Bounds [${activeSelection.start}..${activeSelection.end}] (${activeSelection.selectionLength} chars)`}
                          </span>
                          {globalBounds && (
                            <span className="rounded bg-white px-2 py-0.5 border border-slate-200 text-slate-600">
                              {activeSelection.isCollapsed
                                ? `Doc ${globalBounds.globalStart}/${globalBounds.totalCharacters}`
                                : `Doc [${globalBounds.globalStart}..${globalBounds.globalEnd}]/${globalBounds.totalCharacters}`}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <span className="text-slate-500">
                        Focus any AST block to track active cursor &amp; selection bounds (Arrow keys or Ctrl/Cmd+Home/End navigate across nodes).
                      </span>
                    )}
                  </div>

                  <div className="space-y-3">
                    {rootBlocks.map((node) => (
                      <BlockRenderer
                        key={node.blockId}
                        node={node}
                        depth={0}
                        parentType={null}
                        locks={locks}
                        currentUserId={currentUserId}
                        activeSelection={activeSelection}
                        collaborators={collaborators}
                        newlyCreatedIdRef={newlyCreatedIdRef}
                        registerBlockInputRef={registerBlockInputRef}
                        onUpdate={handleUpdateBlock}
                        onAddAfter={handleAddBlockAfter}
                        onAddChild={handleAddChildBlock}
                        onDelete={handleDeleteBlock}
                        onFocusBlock={requestBlockLock}
                        onBlurBlock={releaseBlockLock}
                        onSelectionChange={handleSelectionChange}
                        onNavigateAcrossBlocks={handleNavigateAcrossBlocks}
                      />
                    ))}
                  </div>
                </>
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
                      <AstOutlineNode
                        key={node.blockId}
                        node={node}
                        activeBlockId={activeSelection?.blockId || null}
                        activeSelection={activeSelection}
                        onSelectNode={(targetId) => {
                          const resolved = resolveEditableNodeTarget(
                            rootBlocksRef.current,
                            targetId
                          );
                          if (resolved) {
                            focusBlockAtOffset(
                              resolved.blockId,
                              resolved.offset,
                              resolved.offset
                            );
                          }
                        }}
                      />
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
