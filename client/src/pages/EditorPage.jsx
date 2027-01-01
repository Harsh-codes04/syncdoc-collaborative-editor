import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  GitFork,
  KeyRound,
  Lock,
  Plus,
  Save,
  Users,
} from 'lucide-react';
import BlockRenderer from '../components/BlockRenderer.jsx';
import {
  EXPORT_FORMAT_META,
  EXPORT_PAGE_SIZES,
  clearStoredAccessKey,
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
  changeBlockTypeInTree,
  countAstBlocks,
  createBlockNode,
  deleteBlockFromTree,
  insertBlockAfterInTree,
  moveBlockInTree,
  reconcileAstWithPrev,
  updateBlockInTree,
} from '../types/ast.js';
import {
  computeGlobalSelectionBounds,
  createNodeSelectionState,
  findAstNodeLocation,
  formatAstPathLabel,
  formatSelectionRangeLabel,
  getAdjacentAstNodeTarget,
  getAstBoundaryNodeTarget,
  getAstOutlineButtonLabel,
  getAstOutlineNavigationTarget,
  getPostDeleteFocusTarget,
  reconcileSelectionAfterAstChange,
  resolveEditableNodeTarget,
} from '../types/cursorBounds.js';

function AstOutlineNode({
  node,
  depth = 0,
  pathIndices = [0],
  activeBlockId = null,
  activeSelection = null,
  registerOutlineItemRef,
  onSelectNode,
  onNavigateOutline,
}) {
  const isActive = activeBlockId === node.blockId;
  return (
    <li className="text-[0.75rem]">
      <button
        ref={(el) => registerOutlineItemRef?.(node.blockId, el)}
        type="button"
        onClick={() => onSelectNode?.(node.blockId)}
        onKeyDown={(e) => onNavigateOutline?.(node.blockId, e)}
        aria-current={isActive ? 'location' : undefined}
        aria-label={getAstOutlineButtonLabel(
          node,
          pathIndices,
          isActive ? activeSelection : null
        )}
        className={`flex w-full items-center justify-between gap-2 border-l-2 py-1.5 pr-2 text-left transition-colors ${
          isActive
            ? 'border-l-pine bg-pine-wash/60 text-ink font-medium'
            : 'border-l-transparent text-ink-soft hover:bg-stone/60 hover:text-ink'
        }`}
        style={{ paddingLeft: `${depth * 12 + 10}px` }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-technical shrink-0 text-[0.6875rem] uppercase text-pine">
            {node.type === 'list-item' ? 'item' : node.type.slice(0, 4)}
          </span>
          <span className="truncate">
            {node.content?.trim() || '(empty)'}
          </span>
        </div>
        <span className="font-technical shrink-0 text-[0.6875rem] text-ink-muted">
          {isActive && activeSelection
            ? activeSelection.isCollapsed
              ? `${activeSelection.line}:${activeSelection.column}`
              : `[${activeSelection.start}..${activeSelection.end}]`
            : `#${node.order}`}
        </span>
      </button>
      {node.children?.length > 0 && (
        <ul>
          {node.children.map((child, childIdx) => (
            <AstOutlineNode
              key={child.blockId}
              node={child}
              depth={depth + 1}
              pathIndices={[...pathIndices, childIdx]}
              activeBlockId={activeBlockId}
              activeSelection={activeSelection}
              registerOutlineItemRef={registerOutlineItemRef}
              onSelectNode={onSelectNode}
              onNavigateOutline={onNavigateOutline}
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
  const [copiedDocId, setCopiedDocId] = useState(false);
  const [activeSelection, setActiveSelection] = useState(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState('');
  const [exportPageSize, setExportPageSize] = useState('letter');
  const [exportIncludeToc, setExportIncludeToc] = useState(true);
  const [exportIncludeStats, setExportIncludeStats] = useState(false);
  const [srAnnouncement, setSrAnnouncement] = useState('');

  const exportTriggerId = useId();
  const exportMenuId = useId();
  const outlinePanelId = useId();
  const newlyCreatedIdRef = useRef(null);
  const rootBlocksRef = useRef(rootBlocks);
  const activeSelectionRef = useRef(activeSelection);
  const syncPresenceSelectionRef = useRef(null);
  const preferredColumnRef = useRef(null);
  const preservingPreferredColumnRef = useRef(false);
  const blockInputRefs = useRef(new Map());
  const outlineItemRefs = useRef(new Map());
  const outlineTriggerRef = useRef(null);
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
      document.title = 'SyncDoc — Technical Specifications';
    };
  }, [title, requiresUnlock]);

  const lockAndScrubDocumentState = useCallback((message = '') => {
    setTitle('');
    rootBlocksRef.current = [];
    setRootBlocks([]);
    activeSelectionRef.current = null;
    setActiveSelection(null);
    preferredColumnRef.current = null;
    setIsDirty(false);
    setSaving(false);
    setStatusMessage('');
    setExportMenuOpen(false);
    setRequiresUnlock(true);
    setError(message);
  }, []);

  const handleLockPrivateSpec = useCallback(() => {
    clearStoredAccessKey(id);
    lockAndScrubDocumentState('');
  }, [id, lockAndScrubDocumentState]);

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
          lockAndScrubDocumentState('');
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
  }, [id, lockAndScrubDocumentState]);

  const handleRemoteSync = useCallback((remoteAst, remoteVersion) => {
    if (!remoteAst) return;
    setTitle(remoteAst.title || 'Untitled Technical Spec');
    const prevBlocks = rootBlocksRef.current;
    const nextBlocks = reconcileAstWithPrev(prevBlocks, remoteAst.rootBlocks || []);
    rootBlocksRef.current = nextBlocks;
    setRootBlocks(nextBlocks);
    const prevSel = activeSelectionRef.current;
    const nextSel = reconcileSelectionAfterAstChange(prevSel, nextBlocks, prevBlocks);
    activeSelectionRef.current = nextSel;
    setActiveSelection(nextSel);
    if (
      prevSel &&
      (!nextSel ||
        nextSel.blockId !== prevSel.blockId ||
        nextSel.start !== prevSel.start ||
        nextSel.end !== prevSel.end ||
        nextSel.line !== prevSel.line ||
        nextSel.column !== prevSel.column)
    ) {
      syncPresenceSelectionRef.current?.(nextSel);
    }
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

  const handleSyncError = useCallback(
    (message, meta = {}) => {
      if (meta?.requiresKey) {
        lockAndScrubDocumentState(message || 'Access key required to view this document');
        return;
      }
      setError(message);
      setSaving(false);
    },
    [lockAndScrubDocumentState]
  );

  const {
    currentUserId,
    displayName,
    updateDisplayName,
    commitDisplayName,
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
    syncLocalMoveBlock,
    syncLocalChangeBlockType,
    flushToServer,
  } = useCollaborativeDoc({
    docId: id,
    enabled: !loading && !requiresUnlock,
    onRemoteSync: handleRemoteSync,
    onPersisted: handlePersisted,
    onError: handleSyncError,
  });

  syncPresenceSelectionRef.current = syncPresenceSelection;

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
      if (err.requiresKey || err.status === 403) {
        lockAndScrubDocumentState(err.message || 'Access key required');
      } else {
        setError(err.message || 'Failed to save AST changes');
      }
    } finally {
      setSaving(false);
    }
  }, [id, title, rootBlocks, connectionStatus, flushToServer, lockAndScrubDocumentState]);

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

  const registerOutlineItemRef = useCallback((blockId, element) => {
    if (!blockId) return;
    if (element) {
      outlineItemRefs.current.set(blockId, element);
    } else {
      outlineItemRefs.current.delete(blockId);
    }
  }, []);

  const handleOutlineKeyDown = useCallback((blockId, event) => {
    const target = getAstOutlineNavigationTarget(
      rootBlocksRef.current,
      blockId,
      event.key
    );
    if (!target) return;
    const buttonEl = outlineItemRefs.current.get(target.blockId);
    if (buttonEl) {
      event.preventDefault();
      buttonEl.focus();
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
      activeSelectionRef.current = nextSelection;
      setActiveSelection(nextSelection);
      syncPresenceSelection(nextSelection);
    },
    [syncPresenceSelection]
  );

  const handleBlurBlock = useCallback(
    (blockId, meta = {}) => {
      const moveToAnotherTextarea = Boolean(
        meta.isTargetTextarea && meta.targetBlockId && meta.targetBlockId !== blockId
      );
      releaseBlockLock(blockId, { preservePresence: moveToAnotherTextarea });
      if (!moveToAnotherTextarea && activeSelectionRef.current?.blockId === blockId) {
        preferredColumnRef.current = null;
        activeSelectionRef.current = null;
        setActiveSelection(null);
      }
    },
    [releaseBlockLock]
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
        activeSelectionRef.current = nextSelection;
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
      setSrAnnouncement(`Added ${newType} block`);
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
      setSrAnnouncement(`Nested ${newType} block added`);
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
      const prevSel = activeSelectionRef.current;
      const nextSel = reconcileSelectionAfterAstChange(prevSel, nextBlocks, prevBlocks);
      activeSelectionRef.current = nextSel;
      setActiveSelection(nextSel);
      if (prevSel?.pathBlockIds?.includes(blockId) && !fallbackTarget) {
        syncPresenceSelection(null);
      } else if (
        prevSel &&
        nextSel &&
        (nextSel.blockId !== prevSel.blockId ||
          nextSel.start !== prevSel.start ||
          nextSel.end !== prevSel.end ||
          nextSel.line !== prevSel.line ||
          nextSel.column !== prevSel.column)
      ) {
        syncPresenceSelection(nextSel);
      }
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
      setSrAnnouncement('Deleted block');
    },
    [focusBlockAtOffset, syncLocalDelete, syncPresenceSelection]
  );

  const handleMoveBlock = useCallback(
    (blockId, direction) => {
      const prevBlocks = rootBlocksRef.current;
      const nextBlocks = moveBlockInTree(prevBlocks, blockId, direction);
      if (nextBlocks === prevBlocks) return;

      syncLocalMoveBlock(blockId, direction);
      rootBlocksRef.current = nextBlocks;
      setRootBlocks(nextBlocks);

      const prevSel = activeSelectionRef.current;
      const nextSel = reconcileSelectionAfterAstChange(prevSel, nextBlocks, prevBlocks);
      activeSelectionRef.current = nextSel;
      setActiveSelection(nextSel);
      if (nextSel && nextSel.blockId === blockId) {
        syncPresenceSelection(nextSel);
        requestAnimationFrame(() => {
          focusBlockAtOffset(
            nextSel.blockId,
            nextSel.start,
            nextSel.end,
            nextSel.direction
          );
        });
      }

      setIsDirty(true);
      setStatusMessage('');
      setSrAnnouncement(`Moved block ${direction}`);
    },
    [focusBlockAtOffset, syncLocalMoveBlock, syncPresenceSelection]
  );

  const handleChangeBlockType = useCallback(
    (blockId, nextType) => {
      const prevBlocks = rootBlocksRef.current;
      const nextBlocks = changeBlockTypeInTree(prevBlocks, blockId, nextType);
      if (nextBlocks === prevBlocks) return;

      syncLocalChangeBlockType(blockId, nextType);
      rootBlocksRef.current = nextBlocks;
      setRootBlocks(nextBlocks);

      const prevSel = activeSelectionRef.current;
      const nextSel = reconcileSelectionAfterAstChange(prevSel, nextBlocks, prevBlocks);
      activeSelectionRef.current = nextSel;
      setActiveSelection(nextSel);
      if (
        prevSel &&
        nextSel &&
        (nextSel.nodeType !== prevSel.nodeType ||
          nextSel.start !== prevSel.start ||
          nextSel.end !== prevSel.end)
      ) {
        syncPresenceSelection(nextSel);
      }

      setIsDirty(true);
      setStatusMessage('');
      setSrAnnouncement(`Converted block to ${nextType}`);
    },
    [syncLocalChangeBlockType, syncPresenceSelection]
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
    setSrAnnouncement(`Added ${type} block`);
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

    if (currentIdx === -1) {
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
      const result = await exportDocumentFile(id, format, {
        pageSize: exportPageSize,
        includeToc: exportIncludeToc,
        includeStats: exportIncludeStats,
      });
      triggerBlobDownload(result.blob, result.filename);
      setStatusMessage(`Exported ${result.filename}`);
      setSrAnnouncement(`Exported ${result.filename}`);
    } catch (err) {
      if (err.requiresKey || err.status === 403) {
        lockAndScrubDocumentState(err.message || 'Access key required');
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
      <div className="flex min-h-screen flex-col bg-paper text-ink">
        <header className="border-b border-rule bg-sheet px-5 py-4 sm:px-8">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-rule px-3 py-1.5 text-[0.8125rem] font-medium text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Spec Index</span>
            </Link>
            <span className="font-technical inline-flex items-center gap-1.5 text-[0.6875rem] uppercase tracking-[0.1em] text-pine">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Restricted Document</span>
            </span>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center px-5 py-12">
          <section className="spec-sheet w-full max-w-md rounded-[4px] border-rule-strong p-7">
            <div className="border-b border-rule pb-4">
              <div className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-[3px] border border-pine-line bg-pine-wash text-pine">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              </div>
              <p className="font-technical text-[0.6875rem] uppercase tracking-[0.1em] text-ink-muted">
                Access Key Required
              </p>
              <h1 className="font-editorial mt-1 text-[1.55rem] font-medium leading-[1.2] text-ink">
                Private Specification Locked
              </h1>
            </div>
            <p className="mt-3 text-[0.875rem] leading-[1.6] text-ink-soft">
              Document contents stay hidden on the server until verified with the secret access key.
            </p>

            <form onSubmit={handleUnlockSubmit} className="mt-5 space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="page-unlock-key"
                    className="block text-[0.8125rem] font-medium text-ink"
                  >
                    Access Key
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
                  id="page-unlock-key"
                  name="accessKey"
                  type={showUnlockKey ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={unlockKey}
                  onChange={(e) => setUnlockKey(e.target.value)}
                  placeholder="Enter document access key"
                  className="font-technical w-full rounded-[3px] border border-rule-strong bg-paper/45 px-3 py-2 text-[0.875rem] text-ink placeholder:text-ink-placeholder"
                />
              </div>

              {error && (
                <p role="alert" className="text-[0.8125rem] font-medium text-oxblood">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={unlocking}
                className="w-full rounded-[3px] border border-pine bg-pine px-4 py-2 text-[0.875rem] font-medium text-sheet hover:border-pine-hover hover:bg-pine-hover disabled:opacity-60 transition-colors"
              >
                {unlocking ? 'Verifying...' : 'Unlock & Open Spec'}
              </button>
            </form>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-paper text-ink">
      <a href="#editor-main" className="visually-hidden skip-link">
        Skip to document editor
      </a>

      <header className="sticky top-0 z-20 border-b border-rule bg-sheet">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Link
              to="/"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-[3px] border border-rule px-2.5 py-1 text-[0.75rem] font-medium text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Index</span>
            </Link>

            <span className="h-4 w-px shrink-0 bg-rule" aria-hidden="true" />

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
              className="font-editorial min-w-0 flex-1 rounded-[2px] border border-transparent bg-transparent px-1.5 py-0.5 text-[1.15rem] font-medium leading-tight text-ink hover:border-rule focus:border-pine placeholder:text-ink-placeholder"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {visibility === 'private' && (
              <>
                <span className="font-technical inline-flex items-center gap-1 rounded-[2px] border border-pine-line bg-pine-wash px-1.5 py-0.5 text-[0.6875rem] uppercase tracking-[0.06em] text-pine">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <span>Private</span>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(id || '');
                      setCopiedDocId(true);
                      setTimeout(() => setCopiedDocId(false), 1800);
                    } catch {
                      setCopiedDocId(false);
                    }
                  }}
                  title="Copy document ID for future unlock"
                  aria-label="Copy private document ID"
                  className="font-technical inline-flex items-center gap-1 rounded-[3px] border border-rule bg-sheet px-2 py-1 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink transition-colors"
                >
                  {copiedDocId ? (
                    <Check className="h-3 w-3 text-forest" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{copiedDocId ? 'Copied ID' : 'Copy ID'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLockPrivateSpec}
                  disabled={loading}
                  title="Clear stored access key and lock specification"
                  aria-label="Lock private specification"
                  className="font-technical inline-flex items-center gap-1 rounded-[3px] border border-pine-line bg-sheet px-2 py-1 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-pine hover:border-pine hover:bg-pine-wash disabled:opacity-55 transition-colors"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <span>Lock</span>
                </button>
              </>
            )}

            <span
              className={`font-technical inline-flex items-center gap-1.5 px-1.5 py-0.5 text-[0.75rem] ${
                connectionStatus === 'connected'
                  ? 'text-forest'
                  : connectionStatus === 'connecting'
                    ? 'text-ochre'
                    : 'text-ink-muted'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-[1px] ${
                  connectionStatus === 'connected'
                    ? 'bg-forest'
                    : connectionStatus === 'connecting'
                      ? 'bg-ochre'
                      : 'bg-ink-muted'
                }`}
              />
              <span>
                {connectionStatus === 'connected'
                  ? 'Live'
                  : connectionStatus === 'connecting'
                    ? 'Syncing'
                    : 'Offline'}
              </span>
            </span>

            {collaborators.length > 0 && (
              <div
                className="flex items-center gap-1.5 border-l border-rule pl-2"
                aria-label={`${collaborators.length} active collaborators`}
              >
                <Users className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                <div className="flex items-center gap-0.5">
                  {collaborators.slice(0, 4).map((user) => (
                    <span
                      key={user.socketId || user.userId}
                      title={user.name}
                      style={{ backgroundColor: user.color || '#1d4e4a' }}
                      className="font-technical inline-flex min-w-5 items-center justify-center rounded-[2px] px-1 py-0.5 text-[0.6875rem] font-semibold leading-none text-sheet"
                    >
                      {(user.name || 'C').charAt(0).toUpperCase()}
                    </span>
                  ))}
                </div>
                <span className="font-technical text-[0.75rem] text-ink-soft">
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
              onBlur={commitDisplayName}
              maxLength={40}
              aria-label="Collaborator display name"
              className="font-technical w-28 border-0 border-b border-rule-strong bg-transparent px-1 py-1 text-[0.75rem] text-ink hover:border-pine focus:border-pine"
            />

            <span className="font-technical hidden border-l border-rule pl-2 text-[0.75rem] text-ink-muted sm:inline">
              v{version} &middot; {totalBlocks} {totalBlocks === 1 ? 'blk' : 'blks'}
            </span>

            <div aria-live="polite" className="font-technical text-[0.75rem]">
              {isDirty ? (
                <span className="inline-flex items-center rounded-[2px] border border-ochre-line bg-ochre-wash px-1.5 py-0.5 text-ochre">
                  Unsaved
                </span>
              ) : statusMessage ? (
                <span className="inline-flex items-center gap-1 rounded-[2px] border border-forest-line bg-forest-wash px-1.5 py-0.5 text-forest">
                  <Check className="h-3 w-3" aria-hidden="true" />
                  {statusMessage}
                </span>
              ) : null}
            </div>

            <button
              ref={outlineTriggerRef}
              type="button"
              onClick={() =>
                setShowOutline((prev) => {
                  const next = !prev;
                  setSrAnnouncement(next ? 'AST outline opened' : 'AST outline closed');
                  return next;
                })
              }
              aria-pressed={showOutline}
              aria-expanded={showOutline}
              aria-controls={showOutline ? outlinePanelId : undefined}
              className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[0.75rem] font-medium transition-colors ${
                showOutline
                  ? 'border-pine bg-pine-wash text-pine'
                  : 'border-rule bg-sheet text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink'
              }`}
            >
              <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Outline</span>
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
                className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[0.75rem] font-medium transition-colors disabled:opacity-60 ${
                  exportMenuOpen
                    ? 'border-pine bg-pine-wash text-pine'
                    : 'border-rule bg-sheet text-ink-soft hover:border-rule-strong hover:bg-stone hover:text-ink'
                }`}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {exportingFormat
                    ? `${exportingFormat.toUpperCase()}...`
                    : 'Export'}
                </span>
                <ChevronDown className="h-3 w-3 opacity-75" aria-hidden="true" />
              </button>

              {exportMenuOpen && (
                <div
                  id={exportMenuId}
                  role="dialog"
                  aria-labelledby={exportTriggerId}
                  onKeyDown={handleExportMenuKeyDown}
                  className="doc-dialog absolute right-0 z-30 mt-1.5 w-60 rounded-[3px] border border-rule-strong bg-sheet p-1"
                >
                  <div role="menu" aria-label="Export format">
                    {Object.entries(EXPORT_FORMAT_META).map(([format, meta], idx) => (
                      <button
                        key={format}
                        ref={(el) => {
                          exportItemRefs.current[idx] = el;
                        }}
                        type="button"
                        role="menuitem"
                        onClick={() => handleExportFormat(format)}
                        className="flex w-full items-center justify-between gap-2 rounded-[2px] px-2.5 py-2 text-left text-[0.8125rem] font-medium text-ink hover:bg-pine-wash hover:text-pine focus-visible:bg-pine-wash focus-visible:text-pine transition-colors"
                      >
                        <span>{meta.label.replace(/\s*\(\.[^)]+\)$/, '')}</span>
                        <span className="font-technical text-[0.6875rem] text-ink-muted">
                          .{meta.extension}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-1 border-t border-rule px-2.5 py-2 space-y-2">
                    <fieldset className="space-y-1">
                      <legend className="font-technical text-[0.6875rem] uppercase tracking-[0.06em] text-ink-muted">
                        PDF Page Size
                      </legend>
                      <div className="grid grid-cols-2 gap-1">
                        {EXPORT_PAGE_SIZES.map((size) => (
                          <button
                            key={size.id}
                            type="button"
                            aria-pressed={exportPageSize === size.id}
                            onClick={() => setExportPageSize(size.id)}
                            className={`font-technical rounded-[2px] border px-2 py-1 text-[0.6875rem] font-medium transition-colors ${
                              exportPageSize === size.id
                                ? 'border-pine bg-pine-wash text-pine'
                                : 'border-rule bg-sheet text-ink-soft hover:border-rule-strong hover:text-ink'
                            }`}
                          >
                            {size.label}
                          </button>
                        ))}
                      </div>
                    </fieldset>
                    <label className="flex cursor-pointer items-center gap-2 text-[0.75rem] text-ink-soft hover:text-ink">
                      <input
                        type="checkbox"
                        checked={exportIncludeToc}
                        onChange={(e) => setExportIncludeToc(e.target.checked)}
                        className="h-3.5 w-3.5 accent-pine"
                      />
                      <span>Table of contents / bookmarks</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-[0.75rem] text-ink-soft hover:text-ink">
                      <input
                        type="checkbox"
                        checked={exportIncludeStats}
                        onChange={(e) => setExportIncludeStats(e.target.checked)}
                        className="h-3.5 w-3.5 accent-pine"
                      />
                      <span>Include reading stats</span>
                    </label>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loading}
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-pine bg-pine px-3 py-1 text-[0.75rem] font-medium text-sheet hover:border-pine-hover hover:bg-pine-hover disabled:opacity-60 transition-colors"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </div>
      </header>

      <main id="editor-main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <h1 className="visually-hidden">{title || 'Document AST Editor'}</h1>
        <div role="status" aria-live="polite" className="visually-hidden">
          {srAnnouncement}
        </div>

        {lockNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mx-auto mb-4 flex max-w-[49rem] items-center gap-2 rounded-[3px] border border-ochre-line bg-ochre-wash px-4 py-2 text-[0.8125rem] font-medium text-ochre"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{lockNotice}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mx-auto mb-6 flex max-w-[49rem] items-start gap-2.5 rounded-[3px] border border-oxblood-line bg-oxblood-wash px-4 py-3 text-[0.875rem] text-oxblood"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div
            className="spec-sheet mx-auto max-w-[49rem] space-y-5 rounded-[3px] px-6 py-10 sm:px-10"
            aria-busy="true"
            aria-label="Loading document AST"
          >
            <div className="h-8 w-3/5 animate-pulse rounded-[2px] bg-stone" />
            <div className="h-4 w-full animate-pulse rounded-[2px] bg-stone" />
            <div className="h-4 w-5/6 animate-pulse rounded-[2px] bg-stone" />
            <div className="h-24 w-full animate-pulse rounded-[2px] bg-stone" />
          </div>
        ) : (
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
            <section
              aria-label="Document block editor"
              className="spec-sheet mx-auto w-full max-w-[49rem] flex-1 rounded-[3px] px-5 py-7 sm:px-10 sm:py-10"
            >
              {rootBlocks.length === 0 ? (
                <div className="rounded-[3px] border border-dashed border-rule-strong bg-paper/60 px-6 py-14 text-center">
                  <p className="font-editorial text-[1.25rem] font-medium text-ink">
                    Blank specification sheet
                  </p>
                  <p className="mt-1.5 text-[0.875rem] text-ink-soft">
                    Choose an opening block to start drafting.
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-2">
                    {QUICK_ADD_OPTIONS.slice(0, 4).map((opt) => (
                      <button
                        key={opt.type}
                        type="button"
                        onClick={() => handleAppendRootBlock(opt.type)}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-rule-strong bg-sheet px-3 py-1.5 text-[0.8125rem] font-medium text-ink hover:border-pine hover:bg-pine-wash/50 hover:text-pine transition-colors"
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
                    role="region"
                    aria-label="Active AST cursor and selection bounds"
                    className="mb-7 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-rule pb-3 font-technical text-[0.6875rem] text-ink-muted"
                  >
                    {activeSelection ? (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-pine">
                            &sect; {formatAstPathLabel(activeSelection.pathIndices)}
                          </span>
                          <span className="text-ink">
                            {globalBounds?.ancestorTypes?.length > 1
                              ? globalBounds.ancestorTypes.join(' / ')
                              : activeSelection.nodeType}
                          </span>
                          <span aria-hidden="true">&middot;</span>
                          <span>
                            depth {activeSelection.depth} ({activeSelection.flatIndex + 1}/
                            {activeSelection.totalNodes})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-ink-soft">
                          <span>{formatSelectionRangeLabel(activeSelection)}</span>
                          <span>
                            {activeSelection.isCollapsed
                              ? `${activeSelection.start}/${activeSelection.contentLength}`
                              : `[${activeSelection.start}..${activeSelection.end}] (${activeSelection.selectionLength})`}
                          </span>
                          {globalBounds && (
                            <span className="text-ink-muted">
                              {activeSelection.isCollapsed
                                ? `doc ${globalBounds.globalStart}/${globalBounds.totalCharacters}`
                                : `doc [${globalBounds.globalStart}..${globalBounds.globalEnd}]/${globalBounds.totalCharacters}`}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <span>
                        Click any block to inspect AST path &amp; cursor bounds &middot; Arrows &amp; Ctrl/Cmd+Home/End traverse &middot; Alt+Up/Down reorder
                      </span>
                    )}
                  </div>

                  <div className="space-y-2">
                    {rootBlocks.map((node, index) => (
                      <BlockRenderer
                        key={node.blockId}
                        node={node}
                        depth={0}
                        parentType={null}
                        canMoveUp={index > 0}
                        canMoveDown={index < rootBlocks.length - 1}
                        locks={locks}
                        currentUserId={currentUserId}
                        activeSelection={activeSelection}
                        collaborators={collaborators}
                        newlyCreatedIdRef={newlyCreatedIdRef}
                        registerBlockInputRef={registerBlockInputRef}
                        onUpdate={handleUpdateBlock}
                        onAddAfter={handleAddBlockAfter}
                        onAddChild={handleAddChildBlock}
                        onMoveBlock={handleMoveBlock}
                        onChangeBlockType={handleChangeBlockType}
                        onDelete={handleDeleteBlock}
                        onFocusBlock={requestBlockLock}
                        onBlurBlock={handleBlurBlock}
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
                id={outlinePanelId}
                aria-label="AST structure outline"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setShowOutline(false);
                    setSrAnnouncement('AST outline closed');
                    outlineTriggerRef.current?.focus();
                  }
                }}
                className="spec-sheet w-full shrink-0 rounded-[3px] lg:sticky lg:top-[4.25rem] lg:w-64"
              >
                <div className="flex items-center justify-between border-b border-rule bg-stone/60 px-3.5 py-2.5">
                  <h2 className="font-technical text-[0.6875rem] font-medium uppercase tracking-[0.1em] text-ink-soft">
                    Outline
                  </h2>
                  <span className="font-technical text-[0.6875rem] text-ink-muted">
                    {totalBlocks} {totalBlocks === 1 ? 'node' : 'nodes'}
                  </span>
                </div>
                {rootBlocks.length === 0 ? (
                  <p className="px-3.5 py-4 text-[0.75rem] text-ink-muted">Empty tree</p>
                ) : (
                  <ul className="max-h-[70vh] overflow-y-auto py-1">
                    {rootBlocks.map((node, index) => (
                      <AstOutlineNode
                        key={node.blockId}
                        node={node}
                        pathIndices={[index]}
                        activeBlockId={activeSelection?.blockId || null}
                        activeSelection={activeSelection}
                        registerOutlineItemRef={registerOutlineItemRef}
                        onNavigateOutline={handleOutlineKeyDown}
                        onSelectNode={(targetId) => {
                          const resolved = resolveEditableNodeTarget(
                            rootBlocksRef.current,
                            targetId
                          );
                          if (resolved) {
                            const resolvedLoc = findAstNodeLocation(
                              rootBlocksRef.current,
                              resolved.blockId
                            );
                            const resolvedType = resolvedLoc?.node?.type || 'block';
                            focusBlockAtOffset(
                              resolved.blockId,
                              resolved.offset,
                              resolved.offset
                            );
                            setSrAnnouncement(
                              `Focused ${resolvedType} block at path ${formatAstPathLabel(resolved.pathIndices)}`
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
