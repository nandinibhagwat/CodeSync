
const Room = require("../models/Room");
const { v4: uuidv4 } = require("uuid");
const bcrypt = require("bcrypt");

// Shared Yjs document lifecycle service.
// This service must export flushAndDestroyRoomDoc().
const {
  flushAndDestroyRoomDoc,
  finishRoomClose,
} = require("../services/roomDoc.service");

// --------------------------------------------------
// CREATE ROOM
// --------------------------------------------------

async function createRoom(req, res) {
  try {
    const { roomName, language, isPrivate, password } = req.body;
    const owner = req.user._id;

    if (typeof roomName !== "string" || !roomName.trim()) {
      return res.status(400).json({
        success: false,
        message: "Room name is required",
      });
    }

    if (isPrivate && (typeof password !== "string" || !password)) {
      return res.status(400).json({
        success: false,
        message: "Password is required for private rooms",
      });
    }

    const roomId = uuidv4();

    let hashedPassword = null;

    if (isPrivate) {
      const salt = await bcrypt.genSalt(10);
      hashedPassword = await bcrypt.hash(password, salt);
    }

    const newRoom = await Room.create({
      roomName: roomName.trim(),
      roomId,
      owner,
      language,
      isPrivate: Boolean(isPrivate),
      password: hashedPassword,
      participants: [{ user: owner }],
    });

    return res.status(201).json({
      success: true,
      room: {
        roomName: newRoom.roomName,
        roomId: newRoom.roomId,
        language: newRoom.language,
        isPrivate: newRoom.isPrivate,
        owner: newRoom.owner,
        createdAt: newRoom.createdAt,
      },
    });
  } catch (error) {
    console.error("Create room error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
}

// --------------------------------------------------
// JOIN ROOM
// --------------------------------------------------

async function joinRoom(req, res) {
  try {
    const { roomId, password } = req.body;
    const userId = req.user._id;

    if (typeof roomId !== "string" || !roomId) {
      return res.status(400).json({
        success: false,
        message: "Room ID is required",
      });
    }

    const room = await Room.findOne({ roomId });

    if (!room) {
      return res.status(404).json({
        success: false,
        message: "Room not found",
      });
    }

    if (room.isPrivate) {
      if (typeof password !== "string" || !password) {
        return res.status(401).json({
          success: false,
          message: "Password required for private room",
        });
      }

      if (!room.password) {
        return res.status(500).json({
          success: false,
          message: "Room password is not configured",
        });
      }

      const isPasswordCorrect = await bcrypt.compare(
        password,
        room.password
      );

      if (!isPasswordCorrect) {
        return res.status(403).json({
          success: false,
          message: "Incorrect password",
        });
      }
    }

    const alreadyParticipant = room.participants.some(
      (participant) =>
        participant.user.toString() === userId.toString()
    );

    if (!alreadyParticipant) {
      room.participants.push({ user: userId });
      await room.save();
    }

    return res.status(200).json({
      success: true,
      room: {
        roomName: room.roomName,
        roomId: room.roomId,
        owner: room.owner,
        language: room.language,
        isPrivate: room.isPrivate,
        participants: room.participants.length,
      },
    });
  } catch (error) {
    console.error("Join room error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
}

// --------------------------------------------------
// LEAVE ROOM
// --------------------------------------------------

async function leaveRoom(req, res) {
  try {
    const { roomId } = req.body;
    const userId = req.user._id;

    if (typeof roomId !== "string" || !roomId) {
      return res.status(400).json({
        success: false,
        message: "Room ID is required",
      });
    }

    const room = await Room.findOne({ roomId });

    if (!room) {
      return res.status(404).json({
        success: false,
        message: "Room not found",
      });
    }

    // The owner must explicitly close the room.
    if (room.owner.toString() === userId.toString()) {
      return res.status(200).json({
        success: true,
        message: "Room owner cannot leave. Close the room to delete it.",
        redirectTo: "/rooms",
      });
    }

    const isParticipant = room.participants.some(
      (participant) =>
        participant.user.toString() === userId.toString()
    );

    if (isParticipant) {
      room.participants = room.participants.filter(
        (participant) =>
          participant.user.toString() !== userId.toString()
      );

      await room.save();
    }

    // Do not delete a room just because its participants leave.
    // The owner controls the room's permanent deletion.

    return res.status(200).json({
      success: true,
      message: "Left room successfully",
      redirectTo: "/rooms",
    });
  } catch (error) {
    console.error("Leave room error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
}

// --------------------------------------------------
// GET ROOM DETAILS
// --------------------------------------------------

async function getRoomDetails(req, res) {
  try {
    const { roomId } = req.params;
    const userId = req.user._id;

    const room = await Room.findOne({ roomId })
      .populate("owner", "username email")
      .populate("participants.user", "username email");

    if (!room) {
      return res.status(404).json({
        success: false,
        message: "Room not found",
      });
    }

    const isParticipant = room.participants.some(
      (participant) =>
        participant.user &&
        participant.user._id.toString() === userId.toString()
    );

    if (!isParticipant) {
      return res.status(403).json({
        success: false,
        message: "You are not a participant of this room",
      });
    }

    return res.status(200).json({
      success: true,
      room: {
        roomName: room.roomName,
        roomId: room.roomId,
        language: room.language,
        code: room.code,
        isPrivate: room.isPrivate,
        owner: room.owner,
        participants: room.participants,
        createdAt: room.createdAt,
      },
    });
  } catch (error) {
    console.error("Get room details error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
}

// --------------------------------------------------
// GET USER ROOMS
// --------------------------------------------------

async function getUserRooms(req, res) {
  try {
    const userId = req.user._id;

    const rooms = await Room.find({
      $or: [
        { owner: userId },
        { "participants.user": userId },
      ],
    })
      .sort({ updatedAt: -1 })
      .select(
        "_id roomName roomId language isPrivate owner createdAt"
      );

    return res.status(200).json({
      success: true,
      rooms,
    });
  } catch (error) {
    console.error("Error fetching user rooms:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
}

// --------------------------------------------------
// DISABLED LEGACY REST CODE-SAVING ENDPOINTS
// --------------------------------------------------

// Yjs is responsible for collaborative editing and persistence.
// These endpoints must not directly overwrite Room.code anymore.
//
// HTTP 410 indicates that the old endpoint is no longer available.
// Keep the handlers temporarily so old frontend calls fail clearly
// instead of silently overwriting newer collaborative edits.

function saveCode(req, res) {
  return res.status(410).json({
    success: false,
    message:
      "REST code saving is no longer supported. Use Yjs collaborative synchronization.",
  });
}

function saveRoomCode(req, res) {
  return res.status(410).json({
    success: false,
    message:
      "REST code saving is no longer supported. Use Yjs collaborative synchronization.",
  });
}

// --------------------------------------------------
// CLOSE ROOM
// --------------------------------------------------

async function closeRoom(req, res) {
  try {
    const { roomId } = req.body;
    const userId = req.user._id;

    if (typeof roomId !== "string" || !roomId) {
      return res.status(400).json({
        success: false,
        message: "Room ID is required",
      });
    }

    const room = await Room.findOne({ roomId });

    if (!room) {
      return res.status(404).json({
        success: false,
        message: "Room not found",
      });
    }

    // Only the owner can permanently close the room.
    if (room.owner.toString() !== userId.toString()) {
      return res.status(403).json({
        success: false,
        message: "Only the owner can close the room",
      });
    }

    // First flush the latest Yjs state to MongoDB.
    // Then clean up the in-memory Yjs document and pending timers.
    //
    // If flushing fails, the service must throw an error and retain
    // the document. We must not delete the room in that situation.
    await flushAndDestroyRoomDoc(roomId);

    // Delete the room only after successful Yjs cleanup.
    await Room.deleteOne({ _id: room._id });
    finishRoomClose(roomId);

    // Tell everyone still connected and take them out of the room.
    await req.app.get("disconnectRoom")(roomId, userId);

    return res.status(200).json({
      success: true,
      message: "Room closed successfully",
    });
  } catch (error) {
    console.error("Close room error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to close room. Please try again.",
    });
  }
}

// --------------------------------------------------
// EXPORT CONTROLLERS
// --------------------------------------------------

module.exports = {
  createRoom,
  joinRoom,
  leaveRoom,
  getRoomDetails,
  getUserRooms,
  saveCode,
  saveRoomCode,
  closeRoom,
};
