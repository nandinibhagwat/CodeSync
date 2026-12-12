
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { io } from "socket.io-client";
import PageLoader from "../components/PageLoader";
import { useAuth } from "./AuthContext";

const SocketContext = createContext();

const ICE_SERVERS = [
  {
    urls: "stun:stun.l.google.com:19302",
  },
];

const useProvideSocket = () => {
  const socketRef = useRef(null);

  const [isReady, setIsReady] = useState(false);
  // Stays true through a dropped connection, so the open room is kept.
  const [hasConnected, setHasConnected] = useState(false);
  const [remoteStreams, setRemoteStreams] = useState({});
  const [hasLocalStream, setHasLocalStream] = useState(false);

  const { user } = useAuth();

  // peerSocketId -> RTCPeerConnection
  const peerConnections = useRef({});

  // peerSocketId -> MongoDB user ID
  const socketIdToUserId = useRef({});

  // Local camera and microphone stream
  const localStream = useRef(null);

  // Shared by callers that ask for the stream at the same time
  const localStreamRequest = useRef(null);

  // ICE candidates that arrived before the peer's description
  const pendingCandidates = useRef({});

  // --------------------------------------------------
  // ATTACH LOCAL MEDIA TRACKS
  // --------------------------------------------------

  // Every connection has one audio and one video slot from the first offer on.
  // Filling a slot needs no new offer, so the camera can be ready at any time.
  const attachLocalTracks = async (peer) => {
    if (!localStream.current) return;

    const tracks = localStream.current.getTracks();

    await Promise.all(
      peer.getTransceivers().map(({ sender, receiver }) => {
        const track = tracks.find((t) => t.kind === receiver.track.kind);
        return track && sender.replaceTrack(track);
      })
    );
  };

  // --------------------------------------------------
  // CLOSE PEER CONNECTION
  // --------------------------------------------------

  const closePeer = (peerSocketId) => {
    const peer = peerConnections.current[peerSocketId];

    delete pendingCandidates.current[peerSocketId];

    if (!peer) return;

    // Remove from the map before closing.
    delete peerConnections.current[peerSocketId];

    peer.close();

    const userId =
      socketIdToUserId.current[peerSocketId] || peerSocketId;

    setRemoteStreams((prev) => {
      if (!(userId in prev)) return prev;

      const next = { ...prev };
      delete next[userId];

      return next;
    });
  };

  // --------------------------------------------------
  // CREATE PEER CONNECTION
  // --------------------------------------------------

  const createPeerConnection = (peerSocketId) => {
    if (peerConnections.current[peerSocketId]) {
      return peerConnections.current[peerSocketId];
    }

    const peer = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
    });

    // ICE candidate generation
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current?.emit("ice-candidate", {
          to: peerSocketId,
          candidate: event.candidate,
        });
      }
    };

    // Receive remote media. A track unmutes when its first data arrives, so the
    // tile keeps saying "Waiting" until the other person really sends something.
    const remoteStream = new MediaStream();

    peer.ontrack = ({ track }) => {
      remoteStream.addTrack(track);

      track.onunmute = () => {
        if (peerConnections.current[peerSocketId] !== peer) return;

        const userId =
          socketIdToUserId.current[peerSocketId] || peerSocketId;

        setRemoteStreams((prev) => ({
          ...prev,
          [userId]: remoteStream,
        }));
      };
    };

    // Monitor connection state
    peer.onconnectionstatechange = () => {
      console.log(
        `Peer ${peerSocketId} connection state:`,
        peer.connectionState
      );

      if (
        ["disconnected", "failed", "closed"].includes(
          peer.connectionState
        )
      ) {
        closePeer(peerSocketId);
      }
    };

    // Monitor ICE connection state
    peer.oniceconnectionstatechange = () => {
      console.log(
        `Peer ${peerSocketId} ICE state:`,
        peer.iceConnectionState
      );
    };

    peerConnections.current[peerSocketId] = peer;

    return peer;
  };

  // --------------------------------------------------
  // CALL THE OTHER PEOPLE IN THE ROOM
  // --------------------------------------------------

  // Only the side with the lower socket ID offers. If both did, one offer would
  // have to be rolled back, after which Chromium may never gather candidates.
  const connectToPeers = () => {
    const ownId = socketRef.current?.id;

    Object.keys(socketIdToUserId.current).forEach((peerSocketId) => {
      if (ownId < peerSocketId && !peerConnections.current[peerSocketId]) {
        sendOffer(peerSocketId);
      }
    });
  };

  const sendOffer = async (peerSocketId) => {
    try {
      const peer = createPeerConnection(peerSocketId);

      peer.addTransceiver("audio");
      peer.addTransceiver("video");
      await attachLocalTracks(peer);

      await peer.setLocalDescription();

      socketRef.current?.emit("offer", {
        to: peerSocketId,
        offer: peer.localDescription,
      });
    } catch (error) {
      console.error("Error creating WebRTC offer:", error);
    }
  };

  const applyRemoteDescription = async (peerSocketId, peer, description) => {
    await peer.setRemoteDescription(description);

    const candidates = pendingCandidates.current[peerSocketId] || [];
    delete pendingCandidates.current[peerSocketId];

    for (const candidate of candidates) {
      await peer.addIceCandidate(candidate);
    }
  };

  // --------------------------------------------------
  // HANDLE INCOMING OFFER
  // --------------------------------------------------

  const handleOffer = async ({ from, offer }) => {
    try {
      const peer = createPeerConnection(from);

      await applyRemoteDescription(from, peer, offer);

      // Answer as able to send, even if the camera is not ready yet.
      peer.getTransceivers().forEach((transceiver) => {
        transceiver.direction = "sendrecv";
      });
      await attachLocalTracks(peer);

      await peer.setLocalDescription();

      socketRef.current?.emit("answer", {
        to: from,
        answer: peer.localDescription,
      });
    } catch (error) {
      console.error(
        "Error handling incoming WebRTC offer:",
        error
      );
    }
  };

  // --------------------------------------------------
  // HANDLE INCOMING ANSWER
  // --------------------------------------------------

  const handleAnswer = async ({ from, answer }) => {
    try {
      const peer = peerConnections.current[from];

      if (!peer) {
        console.warn(
          "Peer connection not found for answer:",
          from
        );
        return;
      }

      if (peer.signalingState !== "have-local-offer") {
        console.warn(
          "Unexpected signaling state while handling answer:",
          peer.signalingState
        );
        return;
      }

      await applyRemoteDescription(from, peer, answer);
    } catch (error) {
      console.error(
        "Error handling WebRTC answer:",
        error
      );
    }
  };

  // --------------------------------------------------
  // HANDLE ICE CANDIDATE
  // --------------------------------------------------

  const handleIceCandidate = async ({ from, candidate }) => {
    try {
      const peer = peerConnections.current[from];

      if (!candidate) return;

      if (!peer?.remoteDescription) {
        (pendingCandidates.current[from] ??= []).push(candidate);
        return;
      }

      await peer.addIceCandidate(candidate);
    } catch (error) {
      console.error(
        "Error adding ICE candidate:",
        error
      );
    }
  };

  // --------------------------------------------------
  // SOCKET CONNECTION
  // --------------------------------------------------

  useEffect(() => {
    if (!user?._id) {
      socketRef.current = null;
      setIsReady(false);
      setHasConnected(false);
      return;
    }

    const socket = io(
      import.meta.env.VITE_BACKEND_URL ||
        "http://localhost:4000",
      {
        transports: ["websocket"],
        withCredentials: true,
      }
    );

    socketRef.current = socket;

    socket.on("connect_error", (err) => {
      console.error(
        "Socket connection rejected:",
        err.message
      );
    });

    socket.on("connect", () => {
      console.log("Socket connected:", socket.id);
      setIsReady(true);
      setHasConnected(true);
    });

    socket.on("disconnect", (reason) => {
      console.log("Socket disconnected:", reason);
      setIsReady(false);
    });

    // --------------------------------------------------
    // UPDATE ROOM USERS
    // --------------------------------------------------

    socket.on("room-users", (users) => {
      const map = {};

      users.forEach((u) => {
        map[u.socketId] = u._id;
      });

      const stillPresent = new Set(
        users.map((u) => u.socketId)
      );

      Object.keys(peerConnections.current).forEach(
        (peerSocketId) => {
          if (!stillPresent.has(peerSocketId)) {
            closePeer(peerSocketId);
          }
        }
      );

      // Replaced only now: closing a peer looks up its user in the old map.
      socketIdToUserId.current = map;

      connectToPeers();
    });

    // --------------------------------------------------
    // WEBRTC SOCKET EVENTS
    // --------------------------------------------------

    socket.on("offer", handleOffer);
    socket.on("answer", handleAnswer);
    socket.on("ice-candidate", handleIceCandidate);

    // --------------------------------------------------
    // CLEANUP
    // --------------------------------------------------

    return () => {
      Object.keys(peerConnections.current).forEach(
        (peerSocketId) => {
          closePeer(peerSocketId);
        }
      );

      socket.disconnect();

      socketRef.current = null;

      setIsReady(false);
    };
  }, [user?._id]);

  // --------------------------------------------------
  // START LOCAL CAMERA AND MICROPHONE
  // --------------------------------------------------

  const requestLocalStream = async () => {
    try {
      const stream =
        await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: true,
        });

      // Initially disabled for privacy.
      stream.getTracks().forEach((track) => {
        track.enabled = false;
      });

      localStream.current = stream;

      setHasLocalStream(true);

      // Others may have joined while the permission prompt was open.
      await Promise.all(
        Object.values(peerConnections.current).map(attachLocalTracks)
      );

      return stream;
    } catch (error) {
      console.error("Media access error:", error);
      // Allow another attempt, for example after permission is granted.
      localStreamRequest.current = null;
      return null;
    }
  };

  const startLocalStream = () => {
    localStreamRequest.current ??= requestLocalStream();
    return localStreamRequest.current;
  };

  // --------------------------------------------------
  // CONTEXT VALUE
  // --------------------------------------------------

  return {
    socket: socketRef.current,
    localStream,
    remoteStreams,
    hasLocalStream,
    startLocalStream,
    isReady,
    hasConnected,
  };
};

// --------------------------------------------------
// SOCKET PROVIDER
// --------------------------------------------------

export const SocketProvider = ({ children }) => {
  const socketValue = useProvideSocket();
  const { user } = useAuth();

  if (user && !socketValue.hasConnected) {
    return <PageLoader />;
  }

  return (
    <SocketContext.Provider value={socketValue}>
      {children}
    </SocketContext.Provider>
  );
};

// --------------------------------------------------
// SOCKET HOOK
// --------------------------------------------------

export const useSocket = () => useContext(SocketContext);
