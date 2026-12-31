import { Server } from 'socket.io';
import * as Y from 'yjs';
import Document from '../models/Document.js';
import { authorizeDocumentAccess } from '../controllers/documentController.js';
import { sanitizePlainText, sanitizeSelectionBounds } from '../utils/sanitizer.js';
import { getAllowedOrigins } from '../app.js';
import { BlockLockManager } from './blockLockManager.js';
import {
  extractAstFromYDoc,
  populateYDocFromAst,
  sanitizeYDocAst,
} from './yjsAstBridge.js';

const MAX_YJS_UPDATE_BYTES = 1_048_576;
const MAX_ACCESS_KEY_LENGTH = 256;

const PRESENCE_PALETTE = [
  '#4f46e5',
  '#0891b2',
  '#059669',
  '#d97706',
  '#db2777',
  '#7c3aed',
];

function isPlainObjectPayload(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function pickColor(seed) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PRESENCE_PALETTE[hash % PRESENCE_PALETTE.length];
}

export function attachSyncGateway(httpServer, options = {}) {
  const persistDebounceMs = options.persistDebounceMs ?? 600;
  const DocumentModel = options.DocumentModel || Document;
  const lockManager = new BlockLockManager(options.lockTtlMs ?? 30_000);
  const maxFailedAuthAttempts = options.maxFailedAuthAttempts ?? 10;
  const authWindowMs = options.authWindowMs ?? 15 * 60 * 1000;
  const failedAuthAttempts = new Map();
  const rooms = new Map();

  function getAuthThrottleKey(socket, docId) {
    const addr = socket.handshake?.address || socket.id;
    return `${addr}:${docId}`;
  }

  function pruneFailedAuthWindow(key, now = Date.now()) {
    const timestamps = failedAuthAttempts.get(key);
    if (!timestamps) return [];
    const cutoff = now - authWindowMs;
    const recent = timestamps.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      failedAuthAttempts.delete(key);
    } else if (recent.length !== timestamps.length) {
      failedAuthAttempts.set(key, recent);
    }
    return recent;
  }

  function isSocketAuthRateLimited(key) {
    return pruneFailedAuthWindow(key).length >= maxFailedAuthAttempts;
  }

  function recordFailedSocketAuth(key) {
    const recent = pruneFailedAuthWindow(key);
    recent.push(Date.now());
    failedAuthAttempts.set(key, recent);
  }

  const io = new Server(httpServer, {
    cors: {
      origin: getAllowedOrigins(),
      methods: ['GET', 'POST'],
    },
  });

  async function getOrCreateRoom(docId, initialDocument) {
    let room = rooms.get(docId);
    if (room) {
      await room.ready;
      return room;
    }

    const ydoc = new Y.Doc();
    let resolveReady;
    const ready = new Promise((resolve) => {
      resolveReady = resolve;
    });

    room = {
      docId,
      ydoc,
      ready,
      sockets: new Set(),
      presence: new Map(),
      persistTimer: null,
      dirty: false,
    };
    rooms.set(docId, room);

    try {
      const sourceDoc =
        initialDocument ||
        (await DocumentModel.findById(docId).select('+accessKeyHash +accessSalt'));
      if (sourceDoc) {
        populateYDocFromAst(ydoc, sourceDoc.title, sourceDoc.rootBlocks, 'mongo-load');
        sanitizeYDocAst(ydoc, 'mongo-load');
      }
    } finally {
      resolveReady();
    }

    return room;
  }

  async function persistRoom(docId) {
    const room = rooms.get(docId);
    if (!room || !room.dirty) return null;

    if (room.persistTimer) {
      clearTimeout(room.persistTimer);
      room.persistTimer = null;
    }

    room.dirty = false;
    try {
      const doc = await DocumentModel.findById(docId).select('+accessKeyHash +accessSalt');
      if (!doc) return null;

      const { title, rootBlocks } = extractAstFromYDoc(room.ydoc);
      doc.title = title;
      doc.rootBlocks = rootBlocks;
      doc.version = (doc.version || 1) + 1;
      doc.markModified('rootBlocks');

      await doc.save();

      io.to(`doc:${docId}`).emit('doc:persisted', {
        version: doc.version,
        updatedAt: doc.updatedAt,
      });
      return doc;
    } catch (error) {
      io.to(`doc:${docId}`).emit('sync:error', {
        error: error.message || 'Failed to persist collaborative update',
      });
      return null;
    }
  }

  function schedulePersist(docId) {
    const room = rooms.get(docId);
    if (!room) return;

    room.dirty = true;
    if (room.persistTimer) {
      clearTimeout(room.persistTimer);
    }
    room.persistTimer = setTimeout(() => {
      persistRoom(docId);
    }, persistDebounceMs);
  }

  function emitPresence(docId) {
    const room = rooms.get(docId);
    if (!room) return;
    io.to(`doc:${docId}`).emit('presence:state', {
      users: Array.from(room.presence.values()),
    });
  }

  function emitLocks(docId) {
    io.to(`doc:${docId}`).emit('locks:state', {
      locks: lockManager.getRoomLocks(docId),
    });
  }

  async function leaveCurrentRoom(socket) {
    const released = lockManager.releaseAllForSocket(socket.id);
    for (const { docId: releasedDocId } of released) {
      emitLocks(releasedDocId);
    }

    const prevDocId = socket.data.docId;
    if (!prevDocId) return;

    socket.data.docId = null;
    const prevRoom = rooms.get(prevDocId);
    if (!prevRoom) return;

    prevRoom.sockets.delete(socket.id);
    prevRoom.presence.delete(socket.id);
    socket.leave(`doc:${prevDocId}`);
    emitPresence(prevDocId);

    if (prevRoom.sockets.size === 0) {
      await persistRoom(prevDocId);
      if (prevRoom.sockets.size === 0) {
        prevRoom.ydoc.destroy();
        rooms.delete(prevDocId);
      }
    }
  }

  io.on('connection', (socket) => {
    socket.on('join-document', async (payload = {}) => {
      if (!isPlainObjectPayload(payload)) {
        socket.emit('sync:error', { error: 'Invalid join payload' });
        return;
      }

      const { docId: rawDocId, accessKey, user } = payload;
      if (typeof rawDocId !== 'string' || !rawDocId.trim()) {
        socket.emit('sync:error', { error: 'Invalid document ID' });
        return;
      }
      const docId = rawDocId.trim();

      if (
        accessKey !== undefined &&
        accessKey !== null &&
        (typeof accessKey !== 'string' || accessKey.length > MAX_ACCESS_KEY_LENGTH)
      ) {
        socket.emit('sync:error', {
          error: 'Invalid access key length',
          requiresKey: true,
        });
        return;
      }

      const hasProvidedKey = typeof accessKey === 'string' && accessKey.trim().length > 0;
      const authThrottleKey = getAuthThrottleKey(socket, docId);
      if (hasProvidedKey && isSocketAuthRateLimited(authThrottleKey)) {
        socket.emit('sync:error', {
          error: 'Too many access attempts. Please try again later.',
          requiresKey: true,
        });
        return;
      }

      try {
        const auth = await authorizeDocumentAccess(docId, accessKey, DocumentModel);

        if (auth.errorStatus) {
          if (auth.requiresKey && hasProvidedKey) {
            recordFailedSocketAuth(authThrottleKey);
          }
          socket.emit('sync:error', {
            error: auth.errorMessage,
            requiresKey: Boolean(auth.requiresKey),
          });
          return;
        }

        if (hasProvidedKey) {
          failedAuthAttempts.delete(authThrottleKey);
        }

        if (socket.data.docId && socket.data.docId !== docId) {
          await leaveCurrentRoom(socket);
        }

        const room = await getOrCreateRoom(docId, auth.document);
        const safeUserObj = isPlainObjectPayload(user) ? user : {};
        const cleanUserId =
          typeof safeUserObj.userId === 'string'
            ? sanitizePlainText(safeUserObj.userId).trim().slice(0, 64)
            : '';
        const userId = cleanUserId || socket.id;
        const displayName =
          sanitizePlainText(safeUserObj.name).trim().slice(0, 40) || 'Collaborator';
        const userColor =
          typeof safeUserObj.color === 'string' && /^#[0-9a-f]{6}$/i.test(safeUserObj.color)
            ? safeUserObj.color
            : pickColor(userId);

        socket.data.docId = docId;
        socket.data.user = {
          userId,
          name: displayName,
          color: userColor,
        };

        room.sockets.add(socket.id);
        room.presence.set(socket.id, {
          socketId: socket.id,
          userId,
          name: displayName,
          color: userColor,
          activeBlockId: null,
          selection: null,
        });

        socket.join(`doc:${docId}`);

        const stateVector = Y.encodeStateAsUpdate(room.ydoc);
        socket.emit('yjs:init', {
          update: Buffer.from(stateVector),
          version: auth.document.version,
          visibility: auth.document.visibility,
          locks: lockManager.getRoomLocks(docId),
          users: Array.from(room.presence.values()),
        });

        emitPresence(docId);
      } catch {
        socket.emit('sync:error', { error: 'Unable to join document' });
      }
    });

    socket.on('yjs:update', (payload = {}) => {
      if (!isPlainObjectPayload(payload)) return;
      const docId = socket.data.docId;
      if (!docId) return;
      const room = rooms.get(docId);
      if (!room) return;

      const raw = payload.update;
      if (!raw) return;

      try {
        const updateBytes =
          raw instanceof Uint8Array ? raw : new Uint8Array(Buffer.from(raw));
        if (updateBytes.byteLength > MAX_YJS_UPDATE_BYTES) {
          socket.emit('sync:error', {
            error: 'CRDT update payload exceeds maximum allowed size',
          });
          return;
        }

        let sanitizeDelta = null;
        const captureSanitize = (update, origin) => {
          if (origin === 'server-sanitize') {
            sanitizeDelta = update;
          }
        };
        room.ydoc.on('update', captureSanitize);
        try {
          Y.applyUpdate(room.ydoc, updateBytes, socket.id);
          sanitizeYDocAst(room.ydoc, 'server-sanitize');
        } finally {
          room.ydoc.off('update', captureSanitize);
        }

        if (sanitizeDelta) {
          const mergedPeerUpdate = Y.mergeUpdates([updateBytes, sanitizeDelta]);
          socket.to(`doc:${docId}`).emit('yjs:update', {
            update: Buffer.from(mergedPeerUpdate),
          });
          socket.emit('yjs:update', {
            update: Buffer.from(sanitizeDelta),
          });
        } else {
          socket.to(`doc:${docId}`).emit('yjs:update', {
            update: Buffer.from(updateBytes),
          });
        }
        schedulePersist(docId);
      } catch {
        socket.emit('sync:error', { error: 'Malformed CRDT update payload' });
      }
    });

    socket.on('presence:update', (payload = {}) => {
      if (!isPlainObjectPayload(payload)) return;
      const docId = socket.data.docId;
      if (!docId) return;
      const room = rooms.get(docId);
      if (!room) return;

      const existing = room.presence.get(socket.id);
      if (!existing) return;

      const nextName =
        payload.name !== undefined
          ? sanitizePlainText(payload.name).trim().slice(0, 40) || existing.name
          : existing.name;

      const nextSelection =
        payload.selection === undefined
          ? existing.selection ?? null
          : payload.selection === null
            ? null
            : sanitizeSelectionBounds(payload.selection);

      const nextActiveBlockId =
        payload.activeBlockId === null
          ? null
          : typeof payload.activeBlockId === 'string'
            ? sanitizePlainText(payload.activeBlockId).trim().slice(0, 64) || null
            : payload.selection !== undefined
              ? nextSelection?.blockId ?? null
              : existing.activeBlockId;

      const updatedUser = {
        ...existing,
        name: nextName,
        activeBlockId: nextActiveBlockId,
        selection: nextSelection,
      };

      room.presence.set(socket.id, updatedUser);
      socket.data.user = {
        userId: updatedUser.userId,
        name: updatedUser.name,
        color: updatedUser.color,
      };
      emitPresence(docId);
    });

    socket.on('block:lock', (payload = {}) => {
      if (!isPlainObjectPayload(payload)) return;
      const docId = socket.data.docId;
      const blockId =
        typeof payload.blockId === 'string'
          ? sanitizePlainText(payload.blockId).trim().slice(0, 64)
          : '';
      if (!docId || !blockId) return;

      const user = socket.data.user || {
        userId: socket.id,
        name: 'Collaborator',
        color: pickColor(socket.id),
      };

      const lockResult = lockManager.acquireLock(docId, blockId, socket.id, user);
      if (!lockResult.ok) {
        socket.emit('block:lock-denied', {
          blockId,
          holder: lockResult.holder,
        });
        return;
      }

      emitLocks(docId);
    });

    socket.on('block:unlock', (payload = {}) => {
      if (!isPlainObjectPayload(payload)) return;
      const docId = socket.data.docId;
      const blockId =
        typeof payload.blockId === 'string'
          ? sanitizePlainText(payload.blockId).trim().slice(0, 64)
          : '';
      if (!docId || !blockId) return;

      if (lockManager.releaseLock(docId, blockId, socket.id)) {
        emitLocks(docId);
      }
    });

    socket.on('doc:flush', async () => {
      const docId = socket.data.docId;
      if (!docId) return;
      const room = rooms.get(docId);
      if (!room) return;
      room.dirty = true;
      await persistRoom(docId);
    });

    socket.on('disconnect', async () => {
      await leaveCurrentRoom(socket);
    });
  });

  function revokeRoomAccess(
    docId,
    {
      reason = 'Access credentials updated; re-authentication required',
      requiresKey = true,
    } = {}
  ) {
    const targetDocId = typeof docId === 'string' ? docId.trim() : '';
    if (!targetDocId) return 0;
    const room = rooms.get(targetDocId);
    if (!room) return 0;

    if (room.persistTimer) {
      clearTimeout(room.persistTimer);
      room.persistTimer = null;
    }
    room.dirty = false;

    let revokedCount = 0;
    for (const socketId of Array.from(room.sockets)) {
      lockManager.releaseAllForSocket(socketId);
      const socket = io.sockets.sockets.get(socketId);
      if (socket) {
        socket.data.docId = null;
        socket.leave(`doc:${targetDocId}`);
        socket.emit('sync:error', {
          error: reason,
          requiresKey: Boolean(requiresKey),
        });
      }
      revokedCount += 1;
    }

    room.sockets.clear();
    room.presence.clear();
    room.ydoc.destroy();
    rooms.delete(targetDocId);
    return revokedCount;
  }

  return {
    io,
    lockManager,
    rooms,
    persistRoom,
    revokeRoomAccess,
  };
}
