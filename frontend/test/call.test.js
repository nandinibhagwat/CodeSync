// Runs the call logic with stand-ins for the browser's camera and WebRTC.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { beforeEach, test } from "node:test";

import { MAX_RESTARTS, createCall } from "../src/lib/call.js";

const tick = () => new Promise((resolve) => setTimeout(resolve));

class FakeTrack {
  enabled = true;
  readyState = "live";

  constructor(kind) {
    this.kind = kind;
  }

  stop() {
    this.readyState = "ended";
  }
}

class FakeStream {
  constructor(tracks = []) {
    this.tracks = tracks;
  }

  addTrack(track) {
    this.tracks.push(track);
  }

  getTracks() {
    return this.tracks;
  }
}

class FakeConnection {
  static all = [];

  connectionState = "new";
  signalingState = "stable";
  localDescription = null;
  remoteDescription = null;
  transceivers = [];
  candidates = [];
  iceRestarts = 0;

  constructor() {
    FakeConnection.all.push(this);
  }

  addTransceiver(kind) {
    const sender = {
      track: null,
      replaceTrack: async (track) => {
        sender.track = track;
      },
    };
    this.transceivers.push({ sender, receiver: { track: { kind } } });
  }

  getTransceivers() {
    return this.transceivers;
  }

  restartIce() {
    this.iceRestarts += 1;
  }

  async setLocalDescription() {
    const answering = this.signalingState === "have-remote-offer";
    this.localDescription = { type: answering ? "answer" : "offer" };
    this.signalingState = answering ? "stable" : "have-local-offer";
  }

  async setRemoteDescription(description) {
    if (description.type === "offer" && !this.transceivers.length) {
      this.addTransceiver("audio");
      this.addTransceiver("video");
    }
    this.remoteDescription = description;
    this.signalingState =
      description.type === "offer" ? "have-remote-offer" : "stable";
  }

  async addIceCandidate(candidate) {
    assert.ok(this.remoteDescription, "candidate added too early");
    this.candidates.push(candidate);
  }

  close() {
    this.connectionState = "closed";
  }

  become(state) {
    this.connectionState = state;
    this.onconnectionstatechange();
  }

  receiveVideo() {
    const track = new FakeTrack("video");
    this.ontrack({ track });
    track.onunmute();
  }

  sending() {
    return this.transceivers.map(({ sender }) => sender.track);
  }
}

// Each call is one permission prompt, answered by the test.
let prompts;

beforeEach(() => {
  FakeConnection.all = [];
  prompts = [];
  globalThis.RTCPeerConnection = FakeConnection;
  globalThis.MediaStream = FakeStream;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve, reject) => {
            prompts.push({
              refuse: () => reject(new Error("denied")),
              allow: () => {
                const stream = new FakeStream([
                  new FakeTrack("audio"),
                  new FakeTrack("video"),
                ]);
                resolve(stream);
                return stream;
              },
            });
          }),
      },
    },
  });
});

// A call as seen by the person whose socket ID is "m": IDs after it are called
// by this side, IDs before it call this side.
function setUp() {
  const socket = new EventEmitter();
  const sent = [];
  const seen = { local: null, remote: {} };
  const deliver = socket.emit.bind(socket);
  const receive = async (event, payload) => {
    deliver(event, payload);
    await tick();
  };

  socket.id = "m";
  socket.emit = (event, payload) => sent.push([event, payload]);

  const call = createCall(socket, {
    onLocalStream: (stream) => (seen.local = stream),
    onRemoteStreams: (streams) => (seen.remote = streams),
  });

  return {
    call,
    seen,
    receive,
    roomUsers: (people) =>
      receive(
        "room-users",
        Object.entries({ m: "me", ...people }).map(([socketId, _id]) => ({
          socketId,
          _id,
        }))
      ),
    offers: () => sent.filter(([event]) => event === "offer").length,
    answers: () => sent.filter(([event]) => event === "answer").length,
  };
}

async function callWith(person = { z: "bob" }) {
  const room = setUp();
  room.call.join();
  const mine = prompts[0].allow();
  await tick();
  await room.roomUsers(person);

  const [connection] = FakeConnection.all;
  await room.receive("answer", { from: "z", answer: { type: "answer" } });
  connection.become("connected");
  connection.receiveVideo();

  return { ...room, connection, mine };
}

test("leaving a room ends the call and turns the camera and microphone off", async () => {
  const { call, seen, connection, mine } = await callWith();
  mine.getTracks().forEach((track) => (track.enabled = true));

  call.leave();

  assert.deepEqual(mine.getTracks().map((t) => t.readyState), ["ended", "ended"]);
  assert.equal(connection.connectionState, "closed");
  assert.equal(seen.local, null);
  assert.deepEqual(seen.remote, {});

  call.join();
  const next = prompts[1].allow();
  await tick();

  assert.equal(seen.local, next);
  assert.deepEqual(next.getTracks().map((t) => t.enabled), [false, false]);
});

test("a camera allowed only after leaving is turned off at once", async () => {
  const { call, seen } = setUp();
  call.join();
  call.leave();

  const stream = prompts[0].allow();
  await tick();

  assert.deepEqual(stream.getTracks().map((t) => t.readyState), ["ended", "ended"]);
  assert.equal(seen.local, null);
});

test("leaving and joining again during the prompt does not ask twice", async () => {
  const { call, seen } = setUp();
  call.join();
  call.leave();
  call.join();

  const stream = prompts[0].allow();
  await tick();

  assert.equal(prompts.length, 1);
  assert.equal(seen.local, stream);
  assert.equal(stream.getTracks()[0].readyState, "live");
});

test("a refused camera does not stop the call, and the next room asks again", async () => {
  const { call, seen, receive, roomUsers, answers } = setUp();
  call.join();
  prompts[0].refuse();
  await tick();

  await roomUsers({ a: "bob" });
  await receive("offer", { from: "a", offer: { type: "offer" } });
  FakeConnection.all[0].become("connected");
  FakeConnection.all[0].receiveVideo();

  assert.equal(answers(), 1);
  assert.deepEqual(Object.keys(seen.remote), ["bob"]);

  call.leave();
  call.join();
  assert.equal(prompts.length, 2);
});

test("a camera that is ready late is added to the running call", async () => {
  const { call, roomUsers, offers } = setUp();
  call.join();
  await roomUsers({ z: "bob" });
  assert.deepEqual(FakeConnection.all[0].sending(), [null, null]);

  const stream = prompts[0].allow();
  await tick();

  assert.deepEqual(FakeConnection.all[0].sending(), stream.getTracks());
  assert.equal(offers(), 1);
});

test("a room list or offer that arrives after leaving starts no call", async () => {
  const { call, receive, roomUsers } = setUp();
  call.join();
  call.leave();

  await roomUsers({ z: "bob" });
  await receive("offer", { from: "a", offer: { type: "offer" } });

  assert.equal(FakeConnection.all.length, 0);
});

test("only one side makes the offer", async () => {
  const { call, roomUsers, offers } = setUp();
  call.join();

  await roomUsers({ a: "ann", z: "bob" });

  assert.equal(FakeConnection.all.length, 1);
  assert.equal(offers(), 1);
});

test("closing one of two tabs keeps the video of the other", async () => {
  const { seen, receive, roomUsers, connection } = await callWith();

  await roomUsers({ z: "bob", zz: "bob" });
  const second = FakeConnection.all[1];
  await receive("answer", { from: "zz", answer: { type: "answer" } });
  second.become("connected");
  second.receiveVideo();

  await roomUsers({ z: "bob" });

  assert.equal(second.connectionState, "closed");
  assert.equal(connection.connectionState, "connected");
  assert.equal(seen.remote.bob?.getTracks().length, 1);

  await roomUsers({});
  assert.deepEqual(seen.remote, {});
});

test("a call that is interrupted for a moment comes back by itself", async () => {
  const { seen, connection, offers } = await callWith();

  connection.become("disconnected");
  assert.deepEqual(seen.remote, {});

  connection.become("connected");
  assert.deepEqual(Object.keys(seen.remote), ["bob"]);
  assert.equal(offers(), 1);
});

test("a failed call is tried again, but not for ever", async () => {
  const { seen, receive, connection, offers } = await callWith();

  connection.become("failed");
  await tick();
  assert.equal(connection.iceRestarts, 1);
  assert.equal(offers(), 2);

  await receive("answer", { from: "z", answer: { type: "answer" } });
  connection.become("connected");
  assert.deepEqual(Object.keys(seen.remote), ["bob"]);

  for (let i = 0; i < MAX_RESTARTS + 3; i += 1) {
    connection.become("failed");
    await tick();
  }
  assert.equal(connection.iceRestarts, 1 + MAX_RESTARTS);
});

test("the side that was called waits for the other to try again", async () => {
  const { call, receive, roomUsers, offers, answers } = setUp();
  call.join();
  await roomUsers({ a: "ann" });
  await receive("offer", { from: "a", offer: { type: "offer" } });
  const [connection] = FakeConnection.all;

  connection.become("failed");
  await tick();
  assert.equal(offers(), 0);

  await receive("offer", { from: "a", offer: { type: "offer" } });
  assert.equal(answers(), 2);
  assert.equal(FakeConnection.all.length, 1);
});

test("candidates that arrive before the description are kept", async () => {
  const { call, receive, roomUsers } = setUp();
  call.join();
  await roomUsers({ z: "bob" });
  await receive("ice-candidate", { from: "z", candidate: "early" });
  await receive("answer", { from: "z", answer: { type: "answer" } });
  await receive("ice-candidate", { from: "z", candidate: "late" });

  assert.deepEqual(FakeConnection.all[0].candidates, ["early", "late"]);
});
