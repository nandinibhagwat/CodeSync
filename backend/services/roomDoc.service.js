
const Y = require("yjs");
const Room = require("../models/Room");

// --------------------------------------------------
// YJS DOCUMENT MANAGEMENT
// --------------------------------------------------

// One authoritative Y.Doc per active room.
const roomDocs = new Map();

// Prevent concurrent initialization of the same document.
const roomDocInitializations = new Map();

// Debounced MongoDB persistence timers.
const saveTimers = new Map();

// Serialize MongoDB writes for each room.
const roomSavePromises = new Map();

// Prevent new document operations while a room is closing.
const closingRooms = new Set();

const SAVE_DEBOUNCE_MS = 2000;

// Rooms saved before yjsState existed only have text. A fixed client ID makes the
// seed identical every time, so loading it twice still merges to one copy.
function seedFromText(code) {
  const seed = new Y.Doc();
  seed.clientID = 1;
  seed.getText("code").insert(0, code);
  const update = Y.encodeStateAsUpdate(seed);
  seed.destroy();
  return update;
}

// --------------------------------------------------
// GET OR CREATE ROOM DOCUMENT
// --------------------------------------------------

async function getOrCreateRoomDoc(roomId) {
  if (!roomId || closingRooms.has(roomId)) {
    throw new Error("Room is closing or unavailable");
  }

  const existingDoc = roomDocs.get(roomId);

  if (existingDoc) {
    return existingDoc;
  }

  // Reuse an ongoing initialization if one exists.
  const existingInitialization =
    roomDocInitializations.get(roomId);

  if (existingInitialization) {
    return existingInitialization;
  }

  const initializationPromise = (async () => {
    const doc = new Y.Doc();

    try {
      const room = await Room.findOne({ roomId }).select("code yjsState");

      if (!room) {
        throw new Error("Room not found during Yjs initialization");
      }

      // The room may have started closing while MongoDB was queried.
      if (closingRooms.has(roomId)) {
        throw new Error("Room is closing");
      }

      // Restore the CRDT state, not just the text. Re-inserting plain text
      // creates new operations, so a client that reconnects with its own copy
      // of the document would end up with the code twice.
      if (room.yjsState?.length) {
        Y.applyUpdate(doc, new Uint8Array(room.yjsState));
      } else if (room.code) {
        Y.applyUpdate(doc, seedFromText(room.code));
      }

      roomDocs.set(roomId, doc);

      console.log(`Yjs document initialized: ${roomId}`);

      return doc;
    } catch (error) {
      doc.destroy();
      throw error;
    }
  })();

  roomDocInitializations.set(roomId, initializationPromise);

  try {
    return await initializationPromise;
  } finally {
    if (
      roomDocInitializations.get(roomId) === initializationPromise
    ) {
      roomDocInitializations.delete(roomId);
    }
  }
}

// --------------------------------------------------
// PERSIST ROOM DOCUMENT
// --------------------------------------------------

async function persistRoomDoc(roomId) {
  const previousSave =
    roomSavePromises.get(roomId) || Promise.resolve();

  // Queue this save after the previous save for this room.
  const currentSave = previousSave
    .catch(() => {})
    .then(async () => {
      const doc = roomDocs.get(roomId);

      if (!doc) {
        return;
      }

      // Take the latest document snapshot when this queued save runs.
      const code = doc.getText("code").toString();
      const yjsState = Buffer.from(Y.encodeStateAsUpdate(doc));

      const room = await Room.findOneAndUpdate(
        { roomId },
        { $set: { code, yjsState } },
        { returnDocument: 'after' }
      );

      if (!room) {
        throw new Error(
          `Cannot persist code: room ${roomId} not found`
        );
      }

      console.log(`Room code persisted: ${roomId}`);
    });

  roomSavePromises.set(roomId, currentSave);

  try {
    await currentSave;
  } finally {
    if (roomSavePromises.get(roomId) === currentSave) {
      roomSavePromises.delete(roomId);
    }
  }
}

// --------------------------------------------------
// SCHEDULE DEBOUNCED SAVE
// --------------------------------------------------

function scheduleSave(roomId) {
  if (!roomId || closingRooms.has(roomId)) {
    return;
  }

  clearTimeout(saveTimers.get(roomId));

  const timer = setTimeout(async () => {
    if (saveTimers.get(roomId) === timer) {
      saveTimers.delete(roomId);
    }

    if (closingRooms.has(roomId)) {
      return;
    }

    try {
      await persistRoomDoc(roomId);
    } catch (error) {
      console.error(
        `Scheduled save failed for room ${roomId}:`,
        error.message
      );
    }
  }, SAVE_DEBOUNCE_MS);

  saveTimers.set(roomId, timer);
}

// --------------------------------------------------
// FLUSH AND DESTROY ROOM DOCUMENT
// --------------------------------------------------

async function flushAndDestroyRoomDoc(roomId) {
  if (!roomId) {
    throw new Error("Room ID is required");
  }

  // Prevent new document initialization or saves during closure.
  closingRooms.add(roomId);

  // Cancel any pending debounced save.
  clearTimeout(saveTimers.get(roomId));
  saveTimers.delete(roomId);

  try {
    // Wait for any ongoing initialization to finish.
    const initialization =
      roomDocInitializations.get(roomId);

    if (initialization) {
      await initialization.catch(() => {});
    }

    // Wait for any previously queued MongoDB save.
    const previousSave = roomSavePromises.get(roomId);

    if (previousSave) {
      await previousSave;
    }

    // Persist the latest Yjs document contents.
    await persistRoomDoc(roomId);

    // Remove and destroy the document only after successful persistence.
    const doc = roomDocs.get(roomId);

    if (doc) {
      roomDocs.delete(roomId);
      doc.destroy();
    }

    console.log(`Yjs document closed: ${roomId}`);
  } catch (error) {
    // Allow a retry if persistence fails.
    closingRooms.delete(roomId);

    // Keep the document available and retry persistence later.
    if (roomDocs.has(roomId)) {
      scheduleSave(roomId);
    }

    throw error;
  }
}

// --------------------------------------------------
// EVICT INACTIVE ROOM DOCUMENT
// --------------------------------------------------

async function evictRoomDocIfEmpty(roomId, onlineUsersInRoom) {
  if (
    !roomId ||
    closingRooms.has(roomId) ||
    (onlineUsersInRoom[roomId] || []).length > 0
  ) {
    return;
  }

  clearTimeout(saveTimers.get(roomId));
  saveTimers.delete(roomId);

  try {
    // Flush all pending changes before eviction.
    await persistRoomDoc(roomId);
  } catch (error) {
    console.error(
      `Document eviction postponed for ${roomId}:`,
      error.message
    );

    scheduleSave(roomId);
    return;
  }

  // A user might have rejoined while persistence was running.
  if ((onlineUsersInRoom[roomId] || []).length > 0) {
    return;
  }

  // Do not evict while room closure is running.
  if (closingRooms.has(roomId)) {
    return;
  }

  const doc = roomDocs.get(roomId);

  if (doc) {
    roomDocs.delete(roomId);
    doc.destroy();

    console.log(`Yjs document evicted: ${roomId}`);
  }
}

// --------------------------------------------------
// CHECK ROOM CLOSURE STATUS
// --------------------------------------------------

// Call after the room is deleted: from then on the missing record blocks access.
function finishRoomClose(roomId) {
  closingRooms.delete(roomId);
}

function isRoomClosing(roomId) {
  return closingRooms.has(roomId);
}

// --------------------------------------------------
// EXPORT SERVICE FUNCTIONS
// --------------------------------------------------

function getRoomDoc(roomId) {
  return roomDocs.get(roomId) || null;
}

function getActiveRoomIds() {
  return [...roomDocs.keys()];
}

module.exports = {
  getOrCreateRoomDoc,
  getRoomDoc,
  getActiveRoomIds,
  persistRoomDoc,
  scheduleSave,
  flushAndDestroyRoomDoc,
  finishRoomClose,
  evictRoomDocIfEmpty,
  isRoomClosing,
};
