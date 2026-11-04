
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
  const [remoteStreams, setRemoteStreams] = useState({});
  const [hasLocalStream, setHasLocalStream] = useState(false);

  const { user } = useAuth();

  // peerSocketId -> RTCPeerConnection
  const peerConnections = useRef({});

  // peerSocketId -> MongoDB user ID
  const socketIdToUserId = useRef({});

  // Local camera and microphone stream
  const localStream = useRef(null);

  // Prevent multiple simultaneous offer attempts per peer
  const makingOffers = useRef(new Set());

  // --------------------------------------------------
  // ATTACH LOCAL MEDIA TRACKS
  // --------------------------------------------------

  const attachLocalTracks = (peer) => {
    if (!localStream.current || !peer) return;

    localStream.current.getTracks().forEach((track) => {
      // Check the current senders before adding a track.
      const alreadyAdded = peer
        .getSenders()
        .some((sender) => sender.track === track);

      if (!alreadyAdded) {
        peer.addTrack(track, localStream.current);
      }
    });
  };

  // --------------------------------------------------
  // CLOSE PEER CONNECTION
  // --------------------------------------------------

  const closePeer = (peerSocketId) => {
    const peer = peerConnections.current[peerSocketId];

    makingOffers.current.delete(peerSocketId);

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

    // Receive remote media stream
    peer.ontrack = (event) => {
      const userId =
        socketIdToUserId.current[peerSocketId] || peerSocketId;

      const remoteStream =
        event.streams[0] || new MediaStream([event.track]);

      console.log("Remote track received from:", userId);

      setRemoteStreams((prev) => ({
        ...prev,
        [userId]: remoteStream,
      }));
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
  // INITIATE CALL TO EXISTING PEER
  // --------------------------------------------------

  const callPeer = async (peerSocketId) => {
    const peer = createPeerConnection(peerSocketId);

    // Avoid duplicate or conflicting offer creation.
    if (
      makingOffers.current.has(peerSocketId) ||
      peer.signalingState !== "stable"
    ) {
      return;
    }

    makingOffers.current.add(peerSocketId);

    try {
      attachLocalTracks(peer);

      const offer = await peer.createOffer();

      // Recheck signaling state before setting the offer.
      if (peer.signalingState !== "stable") {
        return;
      }

      await peer.setLocalDescription(offer);

      socketRef.current?.emit("offer", {
        to: peerSocketId,
        offer: peer.localDescription,
      });

      console.log("Offer sent to:", peerSocketId);
    } catch (error) {
      console.error(
        "Error creating WebRTC offer:",
        error
      );
    } finally {
      makingOffers.current.delete(peerSocketId);
    }
  };

  // --------------------------------------------------
  // HANDLE INCOMING OFFER
  // --------------------------------------------------

  const handleOffer = async ({ from, offer }) => {
    try {
      const peer = createPeerConnection(from);

      if (peer.signalingState !== "stable") {
        console.warn(
          "Ignoring offer because peer is not in stable state:",
          from,
          peer.signalingState
        );
        return;
      }

      await peer.setRemoteDescription(
        new RTCSessionDescription(offer)
      );

      attachLocalTracks(peer);

      const answer = await peer.createAnswer();

      await peer.setLocalDescription(answer);

      socketRef.current?.emit("answer", {
        to: from,
        answer: peer.localDescription,
      });

      console.log("Answer sent to:", from);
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

      await peer.setRemoteDescription(
        new RTCSessionDescription(answer)
      );

      console.log("Remote answer applied from:", from);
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

      if (!peer || !candidate) return;

      await peer.addIceCandidate(
        new RTCIceCandidate(candidate)
      );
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

      socketIdToUserId.current = map;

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
    });

    // --------------------------------------------------
    // CONNECT TO EXISTING PEERS
    // --------------------------------------------------

    socket.on("existing-peers", (peers) => {
      peers.forEach((peer) => {
        callPeer(peer.socketId);
      });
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

      makingOffers.current.clear();

      socket.disconnect();

      socketRef.current = null;

      setIsReady(false);
    };
  }, [user?._id]);

  // --------------------------------------------------
  // START LOCAL CAMERA AND MICROPHONE
  // --------------------------------------------------

  const startLocalStream = async () => {
    if (localStream.current) {
      return localStream.current;
    }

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

      console.log(
        "Local media stream started:",
        stream.getTracks().map((track) => track.kind)
      );

      return stream;
    } catch (error) {
      console.error("Media access error:", error);
      return null;
    }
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
  };
};

// --------------------------------------------------
// SOCKET PROVIDER
// --------------------------------------------------

export const SocketProvider = ({ children }) => {
  const socketValue = useProvideSocket();
  const { user } = useAuth();

  if (user && !socketValue.isReady) {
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
