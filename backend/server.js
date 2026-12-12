
const express = require("express");
const http = require("http");
const dotenv = require("dotenv");
const cookieParser = require("cookie-parser");
const cookie = require("cookie");
const jwt = require("jsonwebtoken");
const Y = require("yjs");


const { Server } = require("socket.io");
const cors = require("cors");

const connectDB = require("./config/db.connection");

const userRoutes = require("./routes/user.route");
const roomRoutes = require("./routes/room.route");
const aiRoutes = require("./routes/ai.route");

const Room = require("./models/Room");
const User = require("./models/User");

// Shared Yjs document service
const {
    getOrCreateRoomDoc,
    getRoomDoc,
    getActiveRoomIds,
    persistRoomDoc,
    scheduleSave,
    evictRoomDocIfEmpty,
    isRoomClosing,
} = require("./services/roomDoc.service");

dotenv.config();

const app = express();

// Render and similar hosts put one proxy in front of the app. Without this,
// rate limits would treat all users as one address.
if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", 1);
}

const PORT = process.env.PORT || 4000;

// -------------------------------------------------------------
// CORS CONFIGURATION
// -------------------------------------------------------------

const ALLOWED_ORIGINS = (
    process.env.ALLOWED_ORIGINS ||
    "https://codecollab-eight.vercel.app,http://localhost:5173"
)
    .split(",")
    .map((origin) => origin.trim());

const corsOptions = {
    origin: ALLOWED_ORIGINS,
    credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json());
app.use(cookieParser());

// -------------------------------------------------------------
// HEALTH CHECK
// -------------------------------------------------------------

app.get("/api/health", (req, res) => {
    res.status(200).json({
        status: "healthy",
        timestamp: new Date().toISOString(),
    });
});

// -------------------------------------------------------------
// API ROUTES
// -------------------------------------------------------------

app.use("/api/user", userRoutes);
app.use("/api/room", roomRoutes);
app.use("/api/ai", aiRoutes);

app.use((error, req, res, _next) => {
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error("Request error:", error);
    res.status(status).json({ message: status === 500 ? "Server error" : "Invalid request" });
});

// -------------------------------------------------------------
// HTTP AND SOCKET.IO SERVER
// -------------------------------------------------------------

const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: ALLOWED_ORIGINS,
        methods: ["GET", "POST"],
        credentials: true,
    },
});

// -------------------------------------------------------------
// SOCKET.IO AUTHENTICATION
// -------------------------------------------------------------

io.use(async (socket, next) => {
    try {
        const cookieHeader = socket.handshake.headers.cookie;

        if (!cookieHeader) {
            return next(
                new Error("Unauthorized-No token provided")
            );
        }

        const cookies = cookie.parse(cookieHeader);
        const token = cookies.jwt;

        if (!token) {
            return next(
                new Error("Unauthorized-No token provided")
            );
        }

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET_KEY
        );

        const user = await User.findById(decoded.userId)
            .select("-password");

        if (!user) {
            return next(
                new Error("Unauthorized-User not found")
            );
        }

        socket.data.user = {
            _id: String(user._id),
            username: user.username,
        };

        next();
    } catch (error) {
        console.error("Socket auth error:", error.message);
        next(new Error("Unauthorized"));
    }
});

// -------------------------------------------------------------
// ROOM AUTHORIZATION
// -------------------------------------------------------------

async function hasRoomAccess(roomId, userId) {
    if (
        typeof roomId !== "string" ||
        !roomId.trim() ||
        roomId.length > 128 ||
        !userId
    ) {
        return false;
    }

    const room = await Room.findOne({ roomId })
        .select("owner participants.user");

    if (!room) {
        return false;
    }

    const isOwner =
        String(room.owner) === String(userId);

    const isParticipant = room.participants.some(
        (participant) =>
            participant.user &&
            String(participant.user) === String(userId)
    );

    return isOwner || isParticipant;
}

// -------------------------------------------------------------
// ONLINE USERS
// -------------------------------------------------------------

const onlineUsersInRoom = {};

// Remove every socket from a room that its owner closed.
async function disconnectRoom(roomId, ownerId) {
    for (const socket of await io.in(roomId).fetchSockets()) {
        if (socket.data.user._id !== String(ownerId)) {
            socket.emit("room-error", {
                message: "The owner closed this room.",
            });
        }
        socket.leave(roomId);
    }

    delete onlineUsersInRoom[roomId];
}

app.set("disconnectRoom", disconnectRoom);

// Call signaling may only go to one socket that shares a room with the sender.
function findPeer(socket, peerId) {
    const peer = typeof peerId === "string" ? io.sockets.sockets.get(peerId) : null;

    if (!peer || peer === socket) return null;

    const shareRoom = [...socket.rooms].some(
        (roomId) => roomId !== socket.id && peer.rooms.has(roomId)
    );

    return shareRoom ? peer : null;
}

// -------------------------------------------------------------
// SOCKET.IO CONNECTION
// -------------------------------------------------------------

io.on("connection", (socket) => {
    console.log("User connected:", socket.id);

    // ---------------------------------------------------------
    // JOIN ROOM
    // ---------------------------------------------------------

    socket.on("join-room", async (payload = {}) => {
        try {
            const { roomId } = payload;
            const userId = socket.data.user._id;

            const authorized = await hasRoomAccess(
                roomId,
                userId
            );

            if (!authorized || isRoomClosing(roomId)) {
                socket.emit("room-error", {
                    message:
                        "You are not authorized to join this room.",
                });

                return;
            }

            // The connection may have dropped during the database lookup.
            if (!socket.connected) return;

            socket.join(roomId);

            if (!onlineUsersInRoom[roomId]) {
                onlineUsersInRoom[roomId] = [];
            }

            const existingPeers =
                onlineUsersInRoom[roomId].filter(
                    (user) => user.socketId !== socket.id
                );

            // Avoid duplicate entries for the same socket.
            onlineUsersInRoom[roomId] =
                onlineUsersInRoom[roomId].filter(
                    (user) => user.socketId !== socket.id
                );

            const userWithSocket = {
                _id: userId,
                username: socket.data.user.username,
                socketId: socket.id,
            };

            onlineUsersInRoom[roomId].push(userWithSocket);

            io.to(roomId).emit(
                "room-users",
                onlineUsersInRoom[roomId]
            );

            socket.emit("existing-peers", existingPeers);

        } catch (error) {
            console.error("Join room error:", error);

            socket.emit("room-error", {
                message: "Unable to join room.",
            });
        }
    });

    // ---------------------------------------------------------
    // LEAVE ROOM
    // ---------------------------------------------------------

    socket.on("leave-room", async (payload = {}) => {
        try {
            const { roomId } = payload;

            if (!roomId || !socket.rooms.has(roomId)) {
                return;
            }

            if (onlineUsersInRoom[roomId]) {
                onlineUsersInRoom[roomId] =
                    onlineUsersInRoom[roomId].filter(
                        (user) => user.socketId !== socket.id
                    );
            }

            socket.leave(roomId);

            io.to(roomId).emit(
                "room-users",
                onlineUsersInRoom[roomId] || []
            );

            await evictRoomDocIfEmpty(
                roomId,
                onlineUsersInRoom
            );

        } catch (error) {
            console.error("Leave room error:", error);
        }
    });

    // ---------------------------------------------------------
    // YJS JOIN
    // ---------------------------------------------------------

    socket.on("yjs-join", async (payload = {}) => {
        try {
            const { roomId } = payload;
            const userId = socket.data.user._id;

            if (!roomId || !socket.rooms.has(roomId)) {
                socket.emit("room-error", {
                    message: "Join the room before initializing Yjs.",
                });

                return;
            }

            const authorized = await hasRoomAccess(
                roomId,
                userId
            );

            if (!authorized || isRoomClosing(roomId)) {
                socket.emit("room-error", {
                    message: "Unauthorized Yjs room access.",
                });

                return;
            }

            const doc = await getOrCreateRoomDoc(roomId);

            // Recheck in case the room started closing during initialization.
            if (isRoomClosing(roomId)) {
                socket.emit("room-error", {
                    message: "This room is closing.",
                });

                return;
            }

            const state = Y.encodeStateAsUpdate(doc);

            socket.emit(
                "yjs-init",
                Array.from(state)
            );

        } catch (error) {
            console.error("Yjs join error:", error);

            socket.emit("room-error", {
                message:
                    "Unable to initialize collaborative document.",
            });
        }
    });

    // ---------------------------------------------------------
    // YJS UPDATE
    // ---------------------------------------------------------

    socket.on("yjs-update", (payload = {}) => {
        try {
            const { roomId, update } = payload;

            // The socket must already be authorized and in the room.
            if (
                typeof roomId !== "string" ||
                !socket.rooms.has(roomId) ||
                isRoomClosing(roomId)
            ) {
                return;
            }

            let updateBytes;

            // Accept arrays and binary update formats.
            if (Array.isArray(update)) {
                if (
                    update.length === 0 ||
                    update.length > 1024 * 1024 ||
                    !update.every(
                        (byte) =>
                            Number.isInteger(byte) &&
                            byte >= 0 &&
                            byte <= 255
                    )
                ) {
                    console.warn("Invalid Yjs update received.");
                    return;
                }

                updateBytes = new Uint8Array(update);

            } else if (
                update instanceof Uint8Array &&
                update.length > 0 &&
                update.length <= 1024 * 1024
            ) {
                updateBytes = update;

            } else {
                console.warn("Unsupported Yjs update format.");
                return;
            }

            const doc = getRoomDoc(roomId);

            if (!doc) {
                console.warn(
                    "Yjs document not initialized:",
                    roomId
                );

                return;
            }

            // Merge the incoming CRDT update.
            Y.applyUpdate(doc, updateBytes);

            // Broadcast to everyone except the sender.
            socket.to(roomId).emit(
                "yjs-update",
                Array.from(updateBytes)
            );

            // Persist through the shared service.
            scheduleSave(roomId);

        } catch (error) {
            console.error("Yjs update error:", error);
        }
    });

    // ---------------------------------------------------------
    // WEBRTC SIGNALING
    // ---------------------------------------------------------

    socket.on("offer", (payload = {}) => {
        const { to, offer } = payload;

        const peer = findPeer(socket, to);

        if (!peer || !offer) return;

        peer.emit("offer", {
            from: socket.id,
            offer,
        });
    });

    socket.on("answer", (payload = {}) => {
        const { to, answer } = payload;

        const peer = findPeer(socket, to);

        if (!peer || !answer) return;

        peer.emit("answer", {
            from: socket.id,
            answer,
        });
    });

    socket.on("ice-candidate", (payload = {}) => {
        const { to, candidate } = payload;

        const peer = findPeer(socket, to);

        if (!peer || !candidate) return;

        peer.emit("ice-candidate", {
            from: socket.id,
            candidate,
        });
    });

    // ---------------------------------------------------------
    // DISCONNECTING
    // ---------------------------------------------------------

    socket.on("disconnecting", async () => {
        const affectedRooms = [];

        for (const roomId of socket.rooms) {
            // Ignore the socket's personal room.
            if (!onlineUsersInRoom[roomId]) {
                continue;
            }

            onlineUsersInRoom[roomId] =
                onlineUsersInRoom[roomId].filter(
                    (user) => user.socketId !== socket.id
                );

            io.to(roomId).emit(
                "room-users",
                onlineUsersInRoom[roomId]
            );

            affectedRooms.push(roomId);
        }

        for (const roomId of affectedRooms) {
            await evictRoomDocIfEmpty(
                roomId,
                onlineUsersInRoom
            );

            if (!onlineUsersInRoom[roomId]?.length) {
                delete onlineUsersInRoom[roomId];
            }
        }
    });

    // ---------------------------------------------------------
    // DISCONNECT
    // ---------------------------------------------------------

    socket.on("disconnect", () => {
        console.log("Socket disconnected:", socket.id);
    });
});

// -------------------------------------------------------------
// GRACEFUL SHUTDOWN
// -------------------------------------------------------------

let shuttingDown = false;

async function shutdown(signal) {
    if (shuttingDown) return;

    shuttingDown = true;

    console.log(
        `\n${signal} received. Flushing room documents...`
    );

    // Get active documents from the shared Yjs service.
    const roomIds = getActiveRoomIds();

    const results = await Promise.allSettled(
        roomIds.map((roomId) => persistRoomDoc(roomId))
    );

    let flushed = 0;

    results.forEach((result, index) => {
        if (result.status === "fulfilled") {
            flushed++;
        } else {
            console.error(
                `Failed to flush room ${roomIds[index]}:`,
                result.reason
            );
        }
    });

    console.log(
        `Flushed ${flushed}/${roomIds.length} room(s) to MongoDB.`
    );

    server.close(async () => {
        try {
            const mongoose = require("mongoose");
            await mongoose.disconnect();
        } catch (error) {
            console.error(
                "MongoDB disconnect error:",
                error.message
            );
        }

        process.exit(flushed === roomIds.length ? 0 : 1);
    });

    // Avoid hanging indefinitely if connections do not close.
    io.disconnectSockets();
}

// -------------------------------------------------------------
// START SERVER
// -------------------------------------------------------------

// Accept traffic only once the database is reachable.
async function start(port = PORT) {
    if (!process.env.JWT_SECRET_KEY) {
        throw new Error("JWT_SECRET_KEY is not set");
    }

    await connectDB();
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, resolve);
    });

    console.log(`Server is running on PORT:${server.address().port}`);
}

if (require.main === module) {
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));

    start().catch((error) => {
        console.error("Server failed to start:", error.message);
        process.exit(1);
    });
}

module.exports = { app, server, io, start };
