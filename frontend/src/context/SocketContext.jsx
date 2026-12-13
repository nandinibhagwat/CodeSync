import { useEffect, useRef, useState } from "react";

import { io } from "socket.io-client";
import PageLoader from "../components/PageLoader";
import { createCall } from "../lib/call";
import { useAuth } from "./useAuth";
import { SocketContext } from "./useSocket";

const useProvideSocket = (userId) => {
  const socketRef = useRef(null);
  const callRef = useRef(null);

  const [isReady, setIsReady] = useState(false);
  // Stays true through a dropped connection, so the open room is kept.
  const [hasConnected, setHasConnected] = useState(false);
  // User ID -> the stream that person sends
  const [remoteStreams, setRemoteStreams] = useState({});
  const [localStream, setLocalStream] = useState(null);

  useEffect(() => {
    if (!userId) {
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

    const call = createCall(socket, {
      onLocalStream: setLocalStream,
      onRemoteStreams: setRemoteStreams,
    });

    socketRef.current = socket;
    callRef.current = call;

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

    return () => {
      call.leave();
      socket.disconnect();

      socketRef.current = null;
      callRef.current = null;

      setIsReady(false);
    };
  }, [userId]);

  return {
    socket: socketRef.current,
    call: callRef.current,
    localStream,
    remoteStreams,
    isReady,
    hasConnected,
  };
};

export const SocketProvider = ({ children }) => {
  const { user } = useAuth();
  const socketValue = useProvideSocket(user?._id);

  if (user && !socketValue.hasConnected) {
    return <PageLoader />;
  }

  return (
    <SocketContext.Provider value={socketValue}>
      {children}
    </SocketContext.Provider>
  );
};
