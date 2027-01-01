import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import * as Y from 'yjs';
import { clearStoredAccessKey, getStoredAccessKey } from '../api/documentsApi.js';
import { sanitizeAstNodesClient, sanitizeClientText } from '../types/ast.js';
import {
  applyBlockPatchToYDoc,
  applyTitleEditToYDoc,
  appendChildBlockInYDoc,
  appendRootBlockInYDoc,
  changeBlockTypeInYDoc,
  deleteBlockFromYDoc,
  extractAstFromYDoc,
  insertBlockAfterInYDoc,
  moveBlockInYDoc,
} from '../types/yjsAstBridge.js';

const SOCKET_URL = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');

export const MAX_DISPLAY_NAME_LENGTH = 40;

/**
 * Sanitizes an in-progress collaborator display name without trimming spaces
 * so users can clear the field or type multi-word names naturally.
 */
export function sanitizeDisplayNameDraft(rawName, maxLength = MAX_DISPLAY_NAME_LENGTH) {
  return sanitizeClientText(rawName).slice(0, maxLength);
}

/**
 * Normalizes a collaborator display name on commit/blur, falling back when blank.
 */
export function finalizeDisplayName(
  rawName,
  fallbackName = 'Engineer',
  maxLength = MAX_DISPLAY_NAME_LENGTH
) {
  const trimmed = sanitizeDisplayNameDraft(rawName, maxLength).trim();
  if (trimmed) return trimmed;
  const cleanFallback = sanitizeDisplayNameDraft(fallbackName, maxLength).trim();
  return cleanFallback || 'Engineer';
}

function getOrCreateSessionIdentity() {
  if (typeof sessionStorage === 'undefined') {
    return { userId: 'local-user', name: 'Engineer' };
  }

  let userId = sessionStorage.getItem('syncdoc_client_id');
  if (!userId) {
    userId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `user-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem('syncdoc_client_id', userId);
  }

  let name = sessionStorage.getItem('syncdoc_display_name');
  if (!name) {
    name = `Engineer-${userId.slice(0, 4).toUpperCase()}`;
    sessionStorage.setItem('syncdoc_display_name', name);
  }

  return { userId, name };
}

export function useCollaborativeDoc({
  docId,
  enabled,
  onRemoteSync,
  onPersisted,
  onError,
}) {
  const identityRef = useRef(getOrCreateSessionIdentity());
  const defaultNameRef = useRef(identityRef.current.name);
  const lastCommittedNameRef = useRef(identityRef.current.name);
  const [displayName, setDisplayName] = useState(identityRef.current.name);
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [collaborators, setCollaborators] = useState([]);
  const [locks, setLocks] = useState({});
  const [lockNotice, setLockNotice] = useState('');

  const ydocRef = useRef(null);
  const socketRef = useRef(null);
  const lastSelectionKeyRef = useRef('');
  const onRemoteSyncRef = useRef(onRemoteSync);
  const onPersistedRef = useRef(onPersisted);
  const onErrorRef = useRef(onError);

  onRemoteSyncRef.current = onRemoteSync;
  onPersistedRef.current = onPersisted;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!enabled || !docId) {
      setConnectionStatus('offline');
      return undefined;
    }

    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;

    const socket = io(SOCKET_URL || undefined, {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 5,
    });
    socketRef.current = socket;
    setConnectionStatus('connecting');

    const handleYDocUpdate = (update, origin) => {
      if (origin === 'local' && socket.connected) {
        socket.emit('yjs:update', { update });
      }
    };
    ydoc.on('update', handleYDocUpdate);

    socket.on('connect', () => {
      socket.emit('join-document', {
        docId,
        accessKey: getStoredAccessKey(docId),
        user: {
          userId: identityRef.current.userId,
          name: identityRef.current.name,
        },
      });
    });

    const emitSanitizedRemoteAst = (version) => {
      const extracted = extractAstFromYDoc(ydoc);
      onRemoteSyncRef.current?.(
        {
          title: sanitizeClientText(extracted.title) || 'Untitled Technical Spec',
          rootBlocks: sanitizeAstNodesClient(extracted.rootBlocks),
        },
        version
      );
    };

    socket.on('yjs:init', (payload) => {
      if (payload?.update) {
        Y.applyUpdate(ydoc, new Uint8Array(payload.update), 'remote');
      }
      setLocks(payload?.locks || {});
      setCollaborators(payload?.users || []);
      setConnectionStatus('connected');
      emitSanitizedRemoteAst(payload?.version);
    });

    socket.on('yjs:update', (payload) => {
      if (!payload?.update) return;
      Y.applyUpdate(ydoc, new Uint8Array(payload.update), 'remote');
      emitSanitizedRemoteAst();
    });

    socket.on('presence:state', (payload) => {
      setCollaborators(payload?.users || []);
    });

    socket.on('locks:state', (payload) => {
      setLocks(payload?.locks || {});
    });

    socket.on('block:lock-denied', (payload) => {
      const holderName = payload?.holder?.name || 'another collaborator';
      setLockNotice(`Block is currently locked by ${holderName}.`);
      setTimeout(() => setLockNotice(''), 3000);
    });

    socket.on('doc:persisted', (payload) => {
      onPersistedRef.current?.(payload);
    });

    socket.on('sync:error', (payload) => {
      if (payload?.requiresKey) {
        clearStoredAccessKey(docId);
      }
      onErrorRef.current?.(payload?.error || 'Synchronization error', {
        requiresKey: Boolean(payload?.requiresKey),
      });
    });

    socket.on('disconnect', () => {
      setConnectionStatus('offline');
    });

    socket.on('connect_error', () => {
      setConnectionStatus('offline');
    });

    return () => {
      ydoc.off('update', handleYDocUpdate);
      socket.disconnect();
      ydoc.destroy();
      socketRef.current = null;
      ydocRef.current = null;
    };
  }, [docId, enabled]);

  const updateDisplayName = useCallback((nextName) => {
    const draft = sanitizeDisplayNameDraft(nextName);
    setDisplayName(draft);

    const committed = draft.trim();
    if (!committed) return;

    identityRef.current.name = committed;
    lastCommittedNameRef.current = committed;
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('syncdoc_display_name', committed);
    }
    if (socketRef.current?.connected) {
      socketRef.current.emit('presence:update', { name: committed });
    }
  }, []);

  const commitDisplayName = useCallback(() => {
    setDisplayName((currentDraft) => {
      const normalized = finalizeDisplayName(
        currentDraft,
        lastCommittedNameRef.current || defaultNameRef.current
      );
      identityRef.current.name = normalized;
      lastCommittedNameRef.current = normalized;
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('syncdoc_display_name', normalized);
      }
      if (socketRef.current?.connected) {
        socketRef.current.emit('presence:update', { name: normalized });
      }
      return normalized;
    });
  }, []);

  const requestBlockLock = useCallback((blockId) => {
    if (!socketRef.current?.connected || !blockId) return;
    socketRef.current.emit('block:lock', { blockId });
    socketRef.current.emit('presence:update', { activeBlockId: blockId });
  }, []);

  const releaseBlockLock = useCallback((blockId, options = {}) => {
    if (!socketRef.current?.connected || !blockId) return;
    socketRef.current.emit('block:unlock', { blockId });
    if (options.preservePresence) return;
    lastSelectionKeyRef.current = '';
    socketRef.current.emit('presence:update', {
      activeBlockId: null,
      selection: null,
    });
  }, []);

  const syncPresenceSelection = useCallback((selection) => {
    if (!socketRef.current?.connected) return;
    if (!selection || !selection.blockId) {
      if (lastSelectionKeyRef.current === 'null') return;
      lastSelectionKeyRef.current = 'null';
      socketRef.current.emit('presence:update', {
        activeBlockId: null,
        selection: null,
      });
      return;
    }

    const key = `${selection.blockId}:${selection.start}:${selection.end}:${selection.direction}`;
    if (lastSelectionKeyRef.current === key) return;
    lastSelectionKeyRef.current = key;

    socketRef.current.emit('presence:update', {
      activeBlockId: selection.blockId,
      selection: {
        blockId: selection.blockId,
        start: selection.start,
        end: selection.end,
        direction: selection.direction,
        line: selection.line,
        column: selection.column,
      },
    });
  }, []);

  const syncLocalTitle = useCallback((nextTitle) => {
    if (ydocRef.current) {
      applyTitleEditToYDoc(ydocRef.current, nextTitle, 'local');
    }
  }, []);

  const syncLocalBlockPatch = useCallback((blockId, patch) => {
    if (ydocRef.current) {
      applyBlockPatchToYDoc(ydocRef.current, blockId, patch, 'local');
    }
  }, []);

  const syncLocalInsertAfter = useCallback((afterBlockId, newBlock) => {
    if (ydocRef.current) {
      insertBlockAfterInYDoc(ydocRef.current, afterBlockId, newBlock, 'local');
    }
  }, []);

  const syncLocalAppendChild = useCallback((parentBlockId, newBlock) => {
    if (ydocRef.current) {
      appendChildBlockInYDoc(ydocRef.current, parentBlockId, newBlock, 'local');
    }
  }, []);

  const syncLocalAppendRoot = useCallback((newBlock) => {
    if (ydocRef.current) {
      appendRootBlockInYDoc(ydocRef.current, newBlock, 'local');
    }
  }, []);

  const syncLocalDelete = useCallback((blockId) => {
    if (ydocRef.current) {
      deleteBlockFromYDoc(ydocRef.current, blockId, 'local');
    }
  }, []);

  const syncLocalMoveBlock = useCallback((blockId, direction) => {
    if (ydocRef.current) {
      moveBlockInYDoc(ydocRef.current, blockId, direction, 'local');
    }
  }, []);

  const syncLocalChangeBlockType = useCallback((blockId, nextType) => {
    if (ydocRef.current) {
      changeBlockTypeInYDoc(ydocRef.current, blockId, nextType, 'local');
    }
  }, []);

  const flushToServer = useCallback(() => {
    if (socketRef.current?.connected) {
      socketRef.current.emit('doc:flush');
      return true;
    }
    return false;
  }, []);

  return {
    currentUserId: identityRef.current.userId,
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
  };
}
