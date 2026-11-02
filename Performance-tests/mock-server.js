// ============================================================================
// MOCK SERVER - HARNESS ONLY FOR FAULT INJECTION SANITY TESTING
// NOT FOR PRODUCTION. DOES NOT PERSIST TO DB.
// Copies the real backend's Yjs room handlers with configurable relay drop rate.
// ============================================================================

const http = require("http");
const path = require("path");
let Server;
try {
  Server = require("socket.io").Server;
} catch {
  const backendSocketIo = path.resolve(__dirname, "..", "Real-time-CodeCollab-main", "backend", "node_modules", "socket.io");
  Server = require(backendSocketIo).Server;
}
const Y = require("yjs");

const PORT = parseInt(process.env.PORT || process.env.MOCK_PORT || "4001", 10);
const DROP_RATE = parseFloat(process.env.DROP_RATE || "0.02"); // default 2% drop rate for testing

const server = http.createServer((req, res) => {
  if (req.url === "/api/user/login") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Set-Cookie": "jwt=mock-token-for-harness; Path=/; HttpOnly",
    });
    return res.end(JSON.stringify({ success: true, user: { _id: "mock-user", username: "mock" } }));
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Mock Yjs Test Harness Server Running");
});

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// Mock auth middleware: accepts any connection with or without cookie
io.use((socket, next) => {
  socket.data.user = { _id: "mock-user-id", username: "mock-user" };
  next();
});

const roomDocs = new Map();

io.on("connection", (socket) => {
  socket.on("yjs-join", async ({ roomId }) => {
    socket.join(roomId);
    let doc = roomDocs.get(roomId);
    if (!doc) {
      doc = new Y.Doc();
      roomDocs.set(roomId, doc);
    }
    const state = Y.encodeStateAsUpdate(doc);
    socket.emit("yjs-init", Array.from(state));
  });

  socket.on("yjs-update", ({ roomId, update }) => {
    const doc = roomDocs.get(roomId);
    if (!doc) return;
    const u8 = new Uint8Array(update);
    Y.applyUpdate(doc, u8);

    // Fault injection: drop relay with probability DROP_RATE
    if (DROP_RATE > 0 && Math.random() < DROP_RATE) {
      // console.log(`[FAULT INJECTION] Dropped yjs-update relay for room ${roomId}`);
      return;
    }

    socket.to(roomId).emit("yjs-update", update);
  });
});

server.listen(PORT, () => {
  console.log(`[MOCK HARNESS] Mock Yjs server listening on http://localhost:${PORT}`);
  console.log(`[MOCK HARNESS] DROP_RATE set to ${(DROP_RATE * 100).toFixed(1)}%`);
});
