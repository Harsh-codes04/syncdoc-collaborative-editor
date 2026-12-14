const DEFAULT_LOCK_TTL_MS = 30_000;

export class BlockLockManager {
  constructor(ttlMs = DEFAULT_LOCK_TTL_MS) {
    this.ttlMs = ttlMs;
    // Map<docId, Map<blockId, { socketId, userId, name, color, acquiredAt, expiresAt }>>
    this.locksByDoc = new Map();
  }

  #getDocLocks(docId) {
    let map = this.locksByDoc.get(docId);
    if (!map) {
      map = new Map();
      this.locksByDoc.set(docId, map);
    }
    return map;
  }

  #pruneExpired(docId, now = Date.now()) {
    const docLocks = this.locksByDoc.get(docId);
    if (!docLocks) return [];

    const expiredIds = [];
    for (const [blockId, lock] of docLocks.entries()) {
      if (lock.expiresAt <= now) {
        docLocks.delete(blockId);
        expiredIds.push(blockId);
      }
    }
    if (docLocks.size === 0) {
      this.locksByDoc.delete(docId);
    }
    return expiredIds;
  }

  acquireLock(docId, blockId, socketId, user) {
    const now = Date.now();
    this.#pruneExpired(docId, now);

    const docLocks = this.#getDocLocks(docId);
    const existing = docLocks.get(blockId);

    if (existing && existing.socketId !== socketId) {
      return {
        ok: false,
        holder: {
          userId: existing.userId,
          name: existing.name,
          color: existing.color,
          expiresAt: existing.expiresAt,
        },
      };
    }

    const lock = {
      socketId,
      userId: user.userId,
      name: user.name,
      color: user.color,
      acquiredAt: existing ? existing.acquiredAt : now,
      expiresAt: now + this.ttlMs,
    };

    docLocks.set(blockId, lock);
    return { ok: true, lock };
  }

  releaseLock(docId, blockId, socketId) {
    const docLocks = this.locksByDoc.get(docId);
    if (!docLocks) return false;

    const existing = docLocks.get(blockId);
    if (!existing || existing.socketId !== socketId) {
      return false;
    }

    docLocks.delete(blockId);
    if (docLocks.size === 0) {
      this.locksByDoc.delete(docId);
    }
    return true;
  }

  releaseAllForSocket(socketId) {
    const releasedByDoc = [];

    for (const [docId, docLocks] of this.locksByDoc.entries()) {
      const releasedBlockIds = [];
      for (const [blockId, lock] of docLocks.entries()) {
        if (lock.socketId === socketId) {
          docLocks.delete(blockId);
          releasedBlockIds.push(blockId);
        }
      }
      if (docLocks.size === 0) {
        this.locksByDoc.delete(docId);
      }
      if (releasedBlockIds.length > 0) {
        releasedByDoc.push({ docId, releasedBlockIds });
      }
    }

    return releasedByDoc;
  }

  getRoomLocks(docId) {
    this.#pruneExpired(docId);
    const docLocks = this.locksByDoc.get(docId);
    if (!docLocks) return {};

    const snapshot = {};
    for (const [blockId, lock] of docLocks.entries()) {
      snapshot[blockId] = {
        userId: lock.userId,
        name: lock.name,
        color: lock.color,
        expiresAt: lock.expiresAt,
      };
    }
    return snapshot;
  }
}
