// Video calls with the other people in a room: one WebRTC connection per socket.

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// A connection that fails is tried again this many times in a row. Each try
// takes the browser several seconds to give up on.
export const MAX_RESTARTS = 5;

const permissionState = async (name) => {
  try {
    return (await navigator.permissions.query({ name })).state;
  } catch {
    return "unknown";
  }
};

// What to ask for separately after asking for both failed. Someone who has just
// refused both is not asked again. A refusal leaves only a device that is
// already allowed, or one that failed because the other is blocked.
const devicesToRetry = async (error) => {
  if (error.name !== "NotAllowedError") return ["audio", "video"];

  const microphone = await permissionState("microphone");
  const camera = await permissionState("camera");
  const worthAsking = (device, other) =>
    device === "granted" || (device !== "denied" && other === "denied");

  return [
    worthAsking(microphone, camera) && "audio",
    worthAsking(camera, microphone) && "video",
  ].filter(Boolean);
};

export function createCall(socket, { onLocalStream, onRemoteStreams }) {
  // Socket ID -> { connection, stream, restarts }
  const peers = new Map();

  // Socket ID -> user ID, for everyone in the room
  let members = new Map();

  // ICE candidates that arrived before the peer's description
  const pendingCandidates = new Map();

  let inRoom = false;
  let localStream = null;
  let mediaRequest = null;

  // Built from the open connections, so when someone closes one of two tabs,
  // the video from the other tab stays.
  const publishStreams = () => {
    const streams = {};

    peers.forEach(({ connection, stream }, peerId) => {
      if (
        stream.getTracks().length &&
        connection.connectionState === "connected"
      ) {
        streams[members.get(peerId) ?? peerId] = stream;
      }
    });

    onRemoteStreams(streams);
  };

  // Every connection has one audio and one video slot from the first offer on.
  // Filling a slot needs no new offer, so the camera can be ready at any time.
  const attachLocalTracks = async ({ connection }) => {
    if (!localStream) return;

    const tracks = localStream.getTracks();

    await Promise.all(
      connection.getTransceivers().map(({ sender, receiver }) => {
        const track = tracks.find((t) => t.kind === receiver.track.kind);
        return track && sender.replaceTrack(track);
      })
    );
  };

  const closePeer = (peerId) => {
    const peer = peers.get(peerId);

    pendingCandidates.delete(peerId);
    if (!peer) return;

    peers.delete(peerId);
    peer.connection.close();
    publishStreams();
  };

  const openPeer = (peerId) => {
    if (peers.has(peerId)) return peers.get(peerId);

    const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = {
      connection,
      stream: new MediaStream(),
      restarts: 0,
    };

    connection.onicecandidate = ({ candidate }) => {
      if (candidate) socket.emit("ice-candidate", { to: peerId, candidate });
    };

    // A track unmutes when its first data arrives, so the tile keeps saying
    // "Waiting" until the other person really sends something. It is also added
    // only then: Chromium plays no sound from a stream that has a video track
    // without a picture, so someone without a camera would not be heard.
    connection.ontrack = ({ track }) => {
      track.onunmute = () => {
        peer.stream.addTrack(track);
        if (peers.get(peerId) === peer) publishStreams();
      };
    };

    // "disconnected" often recovers by itself, so only "failed" needs a new try.
    connection.onconnectionstatechange = () => {
      if (peers.get(peerId) !== peer) return;

      if (connection.connectionState === "connected") {
        peer.restarts = 0;
      } else if (
        connection.connectionState === "failed" &&
        isCaller(peerId) &&
        peer.restarts < MAX_RESTARTS
      ) {
        peer.restarts += 1;
        connection.restartIce();
        sendOffer(peerId, peer);
      }

      publishStreams();
    };

    peers.set(peerId, peer);
    return peer;
  };

  // Only the side with the lower socket ID offers. If both did, one offer would
  // have to be rolled back, after which Chromium may never gather candidates.
  const isCaller = (peerId) => socket.id < peerId;

  const sendOffer = async (peerId, { connection }) => {
    try {
      await connection.setLocalDescription();

      socket.emit("offer", { to: peerId, offer: connection.localDescription });
    } catch (error) {
      console.error("Error creating WebRTC offer:", error);
    }
  };

  const callPeer = async (peerId) => {
    const peer = openPeer(peerId);

    peer.connection.addTransceiver("audio");
    peer.connection.addTransceiver("video");
    await attachLocalTracks(peer);
    await sendOffer(peerId, peer);
  };

  const applyRemoteDescription = async (peerId, { connection }, description) => {
    await connection.setRemoteDescription(description);

    const candidates = pendingCandidates.get(peerId) ?? [];
    pendingCandidates.delete(peerId);

    for (const candidate of candidates) {
      await connection.addIceCandidate(candidate);
    }
  };

  socket.on("room-users", (users) => {
    // The list can still arrive just after leaving.
    if (!inRoom) return;

    const present = new Map(users.map((user) => [user.socketId, user._id]));

    [...peers.keys()]
      .filter((peerId) => !present.has(peerId))
      .forEach(closePeer);

    members = present;

    members.forEach((_, peerId) => {
      if (isCaller(peerId) && !peers.has(peerId)) callPeer(peerId);
    });
  });

  // Also used for a new try after a failure. The connection then exists already.
  socket.on("offer", async ({ from, offer }) => {
    if (!inRoom) return;

    try {
      const peer = openPeer(from);
      const { connection } = peer;

      await applyRemoteDescription(from, peer, offer);

      // Answer as able to send, even if the camera is not ready yet.
      connection.getTransceivers().forEach((transceiver) => {
        transceiver.direction = "sendrecv";
      });
      await attachLocalTracks(peer);

      await connection.setLocalDescription();

      socket.emit("answer", { to: from, answer: connection.localDescription });
    } catch (error) {
      console.error("Error handling incoming WebRTC offer:", error);
    }
  });

  socket.on("answer", async ({ from, answer }) => {
    const peer = peers.get(from);

    if (peer?.connection.signalingState !== "have-local-offer") return;

    try {
      await applyRemoteDescription(from, peer, answer);
    } catch (error) {
      console.error("Error handling WebRTC answer:", error);
    }
  });

  socket.on("ice-candidate", async ({ from, candidate }) => {
    if (!inRoom || !candidate) return;

    const connection = peers.get(from)?.connection;

    if (!connection?.remoteDescription) {
      pendingCandidates.set(from, [
        ...(pendingCandidates.get(from) ?? []),
        candidate,
      ]);
      return;
    }

    try {
      await connection.addIceCandidate(candidate);
    } catch (error) {
      console.error("Error adding ICE candidate:", error);
    }
  });

  const stopLocalStream = (stream) =>
    stream?.getTracks().forEach((track) => track.stop());

  // Asking for both at once takes a single prompt, but gives neither when one is
  // missing, blocked or in use by another program.
  const openDevices = async () => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
    } catch (error) {
      const tracks = [];

      for (const device of await devicesToRetry(error)) {
        if (!inRoom) break;

        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            [device]: true,
          });
          tracks.push(...stream.getTracks());
        } catch (deviceError) {
          console.warn(`No ${device} for calls:`, deviceError);
        }
      }

      if (!tracks.length) throw error;
      return new MediaStream(tracks);
    }
  };

  const requestLocalStream = async () => {
    try {
      const stream = await openDevices();

      // The room may have been left while the permission prompt was open.
      if (!inRoom) {
        stopLocalStream(stream);
        return;
      }

      // Initially disabled for privacy.
      stream.getTracks().forEach((track) => {
        track.enabled = false;
      });

      localStream = stream;
      onLocalStream(stream);

      // Others may have joined in the meantime.
      await Promise.all([...peers.values()].map(attachLocalTracks));
    } catch (error) {
      // Media is optional: the room works without it.
      console.warn("Camera and microphone unavailable:", error);
    } finally {
      mediaRequest = null;
    }
  };

  return {
    join() {
      inRoom = true;

      // One prompt is enough, also when a room is left and joined again at once.
      if (!localStream) mediaRequest ??= requestLocalStream();
    },

    // Turns the camera and microphone off as well: the next room starts muted.
    leave() {
      inRoom = false;
      [...peers.keys()].forEach(closePeer);
      pendingCandidates.clear();
      members = new Map();

      stopLocalStream(localStream);
      localStream = null;
      onLocalStream(null);
    },
  };
}
