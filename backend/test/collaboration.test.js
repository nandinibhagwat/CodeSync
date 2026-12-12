// Runs the real server against MongoDB (TEST_MONGO_URL), with real Socket.IO clients.
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");

process.env.JWT_SECRET_KEY = "test-secret-test-secret-test-secret";
process.env.MONGO_URL = process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/codesync_test";
process.env.COHERE_API_KEY = "test-key";

const axios = require("axios");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Y = require("yjs");
const { io: connect } = require("socket.io-client");
const { server, io, start } = require("../server");
const Room = require("../models/Room");
const { getRoomDoc } = require("../services/roomDoc.service");

let base;
const sockets = [];

test.before(async () => {
    await start(0);
    await mongoose.connection.dropDatabase();
    await mongoose.syncIndexes();
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    sockets.forEach((socket) => socket.close());
    await new Promise((resolve) => setTimeout(resolve, 200));
    await io.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
});

async function api(path, { cookie, body, method = body ? "POST" : "GET" } = {}) {
    const response = await fetch(`${base}/api${path}`, {
        method,
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie") };
}

async function signup() {
    const username = `user-${randomUUID().slice(0, 8)}`;
    const email = `${username}@example.test`;
    const response = await api("/user/signup", { body: { username, email, password: "correct-horse" } });
    assert.equal(response.status, 201);
    return { email, id: response.body.user._id, user: response.body.user, cookie: response.cookie.split(";")[0] };
}

async function createRoom(owner, extra = {}) {
    const response = await api("/room/create", { cookie: owner.cookie, body: { roomName: "Test", language: "javascript", ...extra } });
    assert.equal(response.status, 201);
    return response.body.room.roomId;
}

const joinByApi = (user, roomId, password) => api("/room/join", { cookie: user.cookie, body: { roomId, password } });

async function openSocket(user) {
    const socket = connect(base, { transports: ["websocket"], extraHeaders: { cookie: user.cookie }, reconnection: false, forceNew: true });
    sockets.push(socket);
    await once(socket, "connect");
    return socket;
}

async function enterRoom(user, roomId, doc = new Y.Doc()) {
    const socket = await openSocket(user);
    const users = once(socket, "room-users");
    socket.emit("join-room", { roomId });
    await users;
    const init = once(socket, "yjs-init");
    socket.emit("yjs-join", { roomId });
    const [state] = await init;
    Y.applyUpdate(doc, new Uint8Array(state), "remote");
    // Same as the browser: send the merged state back after every (re)connection.
    socket.emit("yjs-update", { roomId, update: Array.from(Y.encodeStateAsUpdate(doc)) });
    socket.on("yjs-update", (update) => Y.applyUpdate(doc, new Uint8Array(update), "remote"));
    doc.on("update", (update, origin) => {
        if (origin !== "remote" && socket.connected) socket.emit("yjs-update", { roomId, update: Array.from(update) });
    });
    return { socket, doc, text: () => doc.getText("code").toString() };
}

async function until(check, what) {
    for (let i = 0; i < 100; i += 1) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.fail(`timed out waiting for ${what}`);
}

const nothingArrives = async (socket, event) => {
    let received = false;
    socket.once(event, () => { received = true; });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(received, false, `${event} should not be delivered`);
};

test("signup never returns the password hash, and duplicate emails are refused", async () => {
    const { email, user } = await signup();
    assert.deepEqual(Object.keys(user).sort(), ["_id", "email", "username"]);
    const again = await api("/user/signup", { body: { username: "x", email, password: "correct-horse" } });
    assert.equal(again.status, 409);
});

test("query operators in a request body are not treated as a query", async () => {
    const owner = await signup();
    const outsider = await signup();
    await createRoom(owner);
    assert.notEqual((await api("/room/join", { cookie: outsider.cookie, body: { roomId: { $ne: null } } })).status, 200);
    assert.equal((await api("/user/login", { body: { email: { $ne: null }, password: "correct-horse" } })).status, 400);
});

test("an invalid or expired session is 401, not a server error", async () => {
    const expired = jwt.sign({ userId: new mongoose.Types.ObjectId() }, process.env.JWT_SECRET_KEY, { expiresIn: -10 });
    for (const token of ["garbage", expired]) assert.equal((await api("/user/me", { cookie: `jwt=${token}` })).status, 401);
    assert.equal((await api("/user/me")).status, 401);
});

test("private rooms need the password", async () => {
    const owner = await signup();
    const guest = await signup();
    const roomId = await createRoom(owner, { isPrivate: true, password: "room-pass" });
    assert.equal((await joinByApi(guest, roomId)).status, 401);
    assert.equal((await joinByApi(guest, roomId, "wrong")).status, 403);
    assert.equal((await joinByApi(guest, roomId, "room-pass")).status, 200);
});

test("sockets need a session, and rooms need membership", async () => {
    const anonymous = connect(base, { transports: ["websocket"], reconnection: false, forceNew: true });
    sockets.push(anonymous);
    const [error] = await once(anonymous, "connect_error");
    assert.match(error.message, /Unauthorized/);

    const roomId = await createRoom(await signup());
    const outsider = await openSocket(await signup());
    const refused = once(outsider, "room-error");
    outsider.emit("join-room", { roomId });
    assert.match((await refused)[0].message, /not authorized/);
});

test("joining and leaving updates the participants everyone sees", async () => {
    const owner = await signup();
    const guest = await signup();
    const roomId = await createRoom(owner);
    await joinByApi(guest, roomId);
    const a = await enterRoom(owner, roomId);
    let present = [];
    a.socket.on("room-users", (users) => { present = users.map((user) => user._id); });
    const b = await enterRoom(guest, roomId);
    await until(() => present.length === 2, "the guest to appear");
    b.socket.emit("leave-room", { roomId });
    await until(() => present.length === 1, "the guest to leave");
    assert.deepEqual(present, [owner.id]);
    const c = await enterRoom(guest, roomId);
    await until(() => present.length === 2, "the guest to return");
    c.socket.close();
    await until(() => present.length === 1, "the dropped guest to disappear");
});

test("concurrent edits converge and are saved", async () => {
    const owner = await signup();
    const guest = await signup();
    const roomId = await createRoom(owner);
    await joinByApi(guest, roomId);
    const a = await enterRoom(owner, roomId);
    const b = await enterRoom(guest, roomId);
    for (let i = 0; i < 25; i += 1) {
        a.doc.getText("code").insert(0, `a${i};`);
        b.doc.getText("code").insert(b.text().length, `b${i};`);
    }
    await until(() => a.text() === b.text() && a.text().includes("a24;") && a.text().includes("b24;"), "both editors to match");
    await until(async () => (await Room.findOne({ roomId })).code === a.text(), "the save");
});

test("reconnecting to an emptied room does not duplicate the code", async () => {
    const owner = await signup();
    const roomId = await createRoom(owner);
    const first = await enterRoom(owner, roomId);
    first.doc.getText("code").insert(0, "const a = 1;");
    await until(() => getRoomDoc(roomId)?.getText("code").toString() === "const a = 1;", "the edit");
    first.socket.close();
    await until(() => !getRoomDoc(roomId), "the server to unload the empty room");
    // The browser keeps its document while offline and merges it on reconnect.
    first.doc.getText("code").insert(12, " // offline edit");
    const second = await enterRoom(owner, roomId, first.doc);
    await until(() => getRoomDoc(roomId)?.getText("code").toString().includes("offline"), "the merge");
    assert.equal(second.text(), "const a = 1; // offline edit");
    assert.equal(getRoomDoc(roomId).getText("code").toString(), "const a = 1; // offline edit");
});

test("rooms saved before CRDT state was stored still open with their code", async () => {
    const owner = await signup();
    const roomId = await createRoom(owner);
    await Room.updateOne({ roomId }, { $set: { code: "print('old')" }, $unset: { yjsState: 1 } });
    assert.equal((await enterRoom(owner, roomId)).text(), "print('old')");
});

test("call signaling only reaches sockets in the same room", async () => {
    const owner = await signup();
    const guest = await signup();
    const roomId = await createRoom(owner);
    await joinByApi(guest, roomId);
    const a = await enterRoom(owner, roomId);
    const b = await enterRoom(guest, roomId);
    const outsider = await openSocket(await signup());

    const delivered = once(b.socket, "offer");
    a.socket.emit("offer", { to: b.socket.id, offer: { type: "offer" } });
    assert.equal((await delivered)[0].from, a.socket.id);

    outsider.emit("offer", { to: b.socket.id, offer: { type: "offer" } });
    outsider.emit("offer", { to: roomId, offer: { type: "offer" } });
    await nothingArrives(b.socket, "offer");
});

test("only the owner can close a room, and closing removes everyone", async () => {
    const owner = await signup();
    const guest = await signup();
    const roomId = await createRoom(owner);
    await joinByApi(guest, roomId);
    const b = await enterRoom(guest, roomId);
    assert.equal((await api("/room/close", { cookie: guest.cookie, body: { roomId } })).status, 403);
    const closed = once(b.socket, "room-error");
    assert.equal((await api("/room/close", { cookie: owner.cookie, body: { roomId } })).status, 200);
    assert.match((await closed)[0].message, /closed/);
    assert.equal(io.sockets.adapter.rooms.has(roomId), false);
    assert.equal((await joinByApi(guest, roomId)).status, 404);
});

test("AI failures become clear messages and never expose the provider's reply", async (t) => {
    const { cookie } = await signup();
    const ask = (message) => api("/ai/chat", { cookie, body: { message } });
    const post = t.mock.method(axios, "post", async () => ({ data: { text: " Use a map. " } }));
    assert.deepEqual((await ask("How?")).body, { reply: "Use a map." });
    assert.ok(post.mock.calls[0].arguments[2].timeout > 0);
    assert.equal((await ask("")).status, 400);
    assert.equal((await ask({ a: 1 })).status, 400);
    assert.equal((await ask("x".repeat(8001))).status, 413);

    for (const [failure, status] of [
        [{ response: { status: 429, data: "secret detail" } }, 503],
        [{ response: { status: 401, data: "secret detail" } }, 502],
        [{ code: "ECONNABORTED" }, 504],
        [{ code: "ENOTFOUND" }, 502],
    ]) {
        post.mock.mockImplementation(async () => { throw Object.assign(new Error("secret detail"), failure); });
        const response = await ask("How?");
        assert.equal(response.status, status);
        assert.ok(!JSON.stringify(response.body).includes("secret detail"));
    }
    post.mock.mockImplementation(async () => ({ data: {} }));
    assert.equal((await ask("How?")).status, 502);
    delete process.env.COHERE_API_KEY;
    assert.equal((await ask("How?")).status, 503);
});
