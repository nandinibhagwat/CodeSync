
import React, { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import * as Y from "yjs";

import axiosInstance from "../lib/axios";
import PageLoader from "../components/PageLoader";
import CodeEditor from "../components/CodeEditor";
import AiSidebar from "../components/AiSidebar";
import RoomSidebar from "../components/RoomSidebar";
import { Bot } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useSocket } from "../context/SocketContext";
import { toast } from "react-hot-toast";
import VideoPanel from "../components/VideoPanel";

const REMOTE_ORIGIN = "remote";

const RoomPage = () => {
  const { roomId } = useParams();

  const [room, setRoom] = useState(null);
  const [loading, setLoading] = useState(true);
  const [aiOpen, setAiOpen] = useState(false);
  const [participants, setParticipants] = useState([]);
  const [isYjsReady, setIsYjsReady] = useState(false);
  const [yjsSession, setYjsSession] = useState(null);

  const { user } = useAuth();
  const { socket, startLocalStream } = useSocket();

  // Keep the latest function without restarting the room effect
  // whenever SocketContext rerenders.
  const startLocalStreamRef = useRef(startLocalStream);
  startLocalStreamRef.current = startLocalStream;

  // Each room-effect session owns a separate Y.Doc.
  // This is important because React StrictMode runs effect
  // setup and cleanup more than once.
  const activeYdoc =
    yjsSession?.roomId === roomId
      ? yjsSession.doc
      : null;

  const editorReady = Boolean(activeYdoc) && isYjsReady;

  // --------------------------------------------------
  // FETCH ROOM DETAILS
  // --------------------------------------------------

  useEffect(() => {
    if (!roomId || roomId === ":") {
      toast.error("Invalid room ID");
      window.location.href = "/dashboard";
      return undefined;
    }

    let isActive = true;

    setLoading(true);
    setRoom(null);

    const fetchRoom = async () => {
      try {
        const response = await axiosInstance.get(
          `/room/${roomId}`,
          { withCredentials: true }
        );

        if (!isActive) return;

        setRoom(response.data.room);
      } catch (error) {
        console.error("Error fetching room:", error);

        if (isActive) {
          toast.error("Failed to load room");
        }
      } finally {
        if (isActive) {
          setLoading(false);
        }
      }
    };

    fetchRoom();

    return () => {
      isActive = false;
    };
  }, [roomId]);

  // --------------------------------------------------
  // JOIN ROOM, HANDLE RECONNECTIONS, AND INITIALIZE YJS
  // --------------------------------------------------

  useEffect(() => {
    if (!socket || !roomId || !user?._id) return undefined;

    // Create a fresh document for this effect session.
    const roomDoc = new Y.Doc();

    let isActive = true;
    let hasJoinedRoom = false;
    let joinRequestSocketId = null;
    let yjsJoinSent = false;
    let yjsInitialized = false;

    setIsYjsReady(false);

    setYjsSession({
      roomId,
      doc: roomDoc,
    });

    // Emit join-room at most once per Socket.IO connection.
    const requestRoomJoin = () => {
      if (!isActive || !socket.connected || !socket.id) return;

      if (joinRequestSocketId === socket.id) return;

      joinRequestSocketId = socket.id;
      hasJoinedRoom = false;
      yjsJoinSent = false;
      yjsInitialized = false;

      setIsYjsReady(false);

      socket.emit("join-room", {
        roomId,
        user: {
          _id: user._id,
          username: user.username,
          socketId: socket.id,
        },
      });

      console.log("Room join request sent:", roomId);
    };

    // Participant updates also confirm room membership.
    const handleRoomUsers = (users = []) => {
      if (!isActive) return;

      setParticipants(users);

      const currentSocketJoined = users.some(
        (participant) => participant.socketId === socket.id
      );

      if (!currentSocketJoined) return;

      hasJoinedRoom = true;

      if (!yjsJoinSent) {
        yjsJoinSent = true;
        socket.emit("yjs-join", { roomId });
      }
    };

    // Receive the server's current Yjs document state.
    // On reconnection, this merges with the existing local document.
    const handleYjsInit = (update) => {
      if (!isActive || !hasJoinedRoom || !update) return;

      try {
        Y.applyUpdate(
          roomDoc,
          new Uint8Array(update),
          REMOTE_ORIGIN
        );

        yjsInitialized = true;

        // Send the merged document state back to the server.
        // Yjs updates are idempotent, so this also reconciles
        // local state retained during a temporary disconnection.
        socket.emit("yjs-update", {
          roomId,
          update: Array.from(
            Y.encodeStateAsUpdate(roomDoc)
          ),
        });

        setIsYjsReady(true);

        console.log("Yjs document initialized:", roomId);
      } catch (error) {
        console.error("Yjs initialization failed:", error);
        toast.error("Unable to initialize collaborative editor");
      }
    };

    // Receive incremental updates from other participants.
    const handleYjsUpdate = (update) => {
      if (!isActive || !yjsInitialized || !update) return;

      try {
        Y.applyUpdate(
          roomDoc,
          new Uint8Array(update),
          REMOTE_ORIGIN
        );
      } catch (error) {
        console.error("Failed to apply remote Yjs update:", error);
      }
    };

    const handleRoomError = ({ message } = {}) => {
      if (!isActive) return;

      console.error("Room error:", message);
      toast.error(message || "Room operation failed");
    };

    // Send local Yjs changes to the backend.
    const handleLocalYjsUpdate = (update, origin) => {
      if (
        !isActive ||
        !hasJoinedRoom ||
        !yjsInitialized ||
        !socket.connected
      ) {
        return;
      }

      // Do not send remotely received updates back to the server.
      if (origin === REMOTE_ORIGIN) return;

      socket.emit("yjs-update", {
        roomId,
        update: Array.from(update),
      });
    };

    // Socket.IO loses room membership on disconnect.
    // Keep the local Y.Doc, but make the editor read-only.
    const handleSocketDisconnect = () => {
      if (!isActive) return;

      hasJoinedRoom = false;
      joinRequestSocketId = null;
      yjsJoinSent = false;
      yjsInitialized = false;

      setIsYjsReady(false);
    };

    // Rejoin when Socket.IO establishes a new connection.
    const handleSocketConnect = () => {
      requestRoomJoin();
    };

    // Register listeners before requesting room membership.
    socket.on("room-users", handleRoomUsers);
    socket.on("yjs-init", handleYjsInit);
    socket.on("yjs-update", handleYjsUpdate);
    socket.on("room-error", handleRoomError);
    socket.on("disconnect", handleSocketDisconnect);
    socket.on("connect", handleSocketConnect);

    roomDoc.on("update", handleLocalYjsUpdate);

    // --------------------------------------------------
    // CAMERA AND MICROPHONE INITIALIZATION
    // --------------------------------------------------

    // Media is optional. Permission or device errors must not
    // prevent the user from joining the coding room.
    const initializeMedia = async () => {
      try {
        if (typeof startLocalStreamRef.current !== "function") {
          console.warn("Media initialization function unavailable.");
          return;
        }

        const stream = await startLocalStreamRef.current();

        if (!stream) {
          console.warn(
            "Camera/microphone unavailable. Joining without media."
          );
        }
      } catch (error) {
        console.warn(
          "Camera/microphone setup failed. Joining without media:",
          error
        );
      }
    };

    initializeMedia();

    // Join immediately instead of waiting for media permissions.
    if (socket.connected) {
      requestRoomJoin();
    }

    // --------------------------------------------------
    // CLEANUP: THIS EFFECT OWNS THIS DOCUMENT AND LISTENERS
    // --------------------------------------------------

    return () => {
      isActive = false;

      // Stop receiving document updates.
      roomDoc.off("update", handleLocalYjsUpdate);

      // Remove only listeners registered by this effect.
      socket.off("room-users", handleRoomUsers);
      socket.off("yjs-init", handleYjsInit);
      socket.off("yjs-update", handleYjsUpdate);
      socket.off("room-error", handleRoomError);
      socket.off("disconnect", handleSocketDisconnect);
      socket.off("connect", handleSocketConnect);

      // Leave if a join was requested or membership confirmed.
      if (
        socket.connected &&
        (hasJoinedRoom || joinRequestSocketId === socket.id)
      ) {
        socket.emit("leave-room", {
          roomId,
          userId: user._id,
        });
      }

      setIsYjsReady(false);

      // Do not clear a newer session created by another effect.
      setYjsSession((current) =>
        current?.doc === roomDoc ? null : current
      );

      // Destroy only the document owned by this effect.
      roomDoc.destroy();

      console.log("Yjs room session cleaned up:", roomId);
    };
  }, [socket, roomId, user?._id, user?.username]);

  // --------------------------------------------------
  // LOADING STATE
  // --------------------------------------------------

  if (loading || !room) {
    return <PageLoader />;
  }

  // --------------------------------------------------
  // ROOM UI
  // --------------------------------------------------

  return (
    <div className="min-h-screen flex flex-col bg-gray-100">

      {/* HEADER */}

      <div className="bg-base-200 p-4 border-b border-base-300">
        <h2 className="text-2xl font-bold text-center text-primary mb-4">
          {room.roomName}
        </h2>

        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 text-sm text-gray-700">

          {/* ROOM ID */}

          <div className="flex items-center gap-2">
            <span className="font-semibold">Room ID:</span>

            <span className="font-mono">
              {room.roomId}
            </span>

            <button
              className="btn btn-xs btn-outline"
              onClick={() => {
                navigator.clipboard.writeText(room.roomId);
                toast.success("Room ID copied to clipboard");
              }}
            >
              Copy ID
            </button>
          </div>

          {/* SHARE LINK */}

          <div className="flex items-center gap-2">
            <span className="font-semibold">Share Link:</span>

            <span className="font-mono truncate max-w-[200px]">
              {`${window.location.origin}/room/${room.roomId}`}
            </span>

            <button
              className="btn btn-xs btn-outline"
              onClick={() => {
                navigator.clipboard.writeText(
                  `${window.location.origin}/room/${room.roomId}`
                );

                toast.success("Share link copied");
              }}
            >
              Copy Link
            </button>
          </div>

          {/* LANGUAGE */}

          <div className="hidden md:block text-gray-500">
            Language: {room.language}
          </div>
        </div>
      </div>

      {/* MAIN CONTENT */}

      <div className="flex-1 overflow-hidden flex">

        <RoomSidebar
          participants={participants}
          room={room}
          user={user}
        />

        <div className="flex-1 relative overflow-hidden flex flex-col">

          {/* COLLABORATIVE CODE EDITOR */}

          <div className="flex-1">
            <CodeEditor
              language={room.language}
              ydoc={activeYdoc}
              isYjsReady={editorReady}
            />
          </div>

          {/* VIDEO PANEL */}

          <div className="border-t border-base-300 bg-base-100 p-2">
            <VideoPanel participants={participants} />
          </div>

          {/* AI ASSISTANT BUTTON */}

          <button
            className="fixed bottom-4 right-4 bg-purple-600 text-white p-3 rounded-full hover:bg-purple-700 shadow-xl z-50"
            onClick={() => setAiOpen(true)}
          >
            <Bot />
          </button>

          {/* AI SIDEBAR */}

          {aiOpen && (
            <AiSidebar onClose={() => setAiOpen(false)} />
          )}

        </div>
      </div>
    </div>
  );
};

export default RoomPage;
