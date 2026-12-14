// src/components/VideoPanel.jsx
import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "../context/useAuth";
import { Mic, MicOff, Video, VideoOff } from "lucide-react";
import { useSocket } from "../context/useSocket";

const DeviceButton = ({ name, isOn, isAvailable, onClick, children }) => {
  const label = isAvailable
    ? `Turn ${name} ${isOn ? "off" : "on"}`
    : `No ${name} available`;

  return (
    <button
      onClick={onClick}
      disabled={!isAvailable}
      aria-label={label}
      title={label}
      className="bg-white text-black rounded p-1 text-xs enabled:hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
};

const VideoBox = ({
  isCurrentUser,
  username,
  localStream,
  micOn,
  cameraOn,
  toggleMic,
  toggleCamera,
  remoteStream,
}) => {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    const stream = isCurrentUser ? localStream : remoteStream;
    if (!video || !stream) return;

    video.srcObject = stream;

    // A room opened from a link may not play sound before the first click.
    const play = () => video.play().catch(() => {});
    play();
    document.addEventListener("pointerdown", play, { once: true });
    return () => document.removeEventListener("pointerdown", play);
  }, [isCurrentUser, localStream, remoteStream]);

  return (
    <div className="relative min-w-[150px] h-[100px] bg-black rounded-lg flex items-center justify-center text-white text-sm overflow-hidden">
      <span className="absolute top-1 left-1 text-xs text-gray-300">
        {isCurrentUser ? "You" : username}
      </span>

      {isCurrentUser ? (
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="w-full h-full object-cover rounded"
        />
      ) : remoteStream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className="w-full h-full object-cover rounded"
        />
      ) : (
        <div className="text-xs opacity-50">Waiting for stream...</div>
      )}

      {isCurrentUser && (
        <div className="absolute bottom-1 right-1 flex gap-2">
          <DeviceButton
            name="microphone"
            isOn={micOn}
            isAvailable={Boolean(localStream?.getAudioTracks().length)}
            onClick={toggleMic}
          >
            {micOn ? <Mic size={16} /> : <MicOff size={16} />}
          </DeviceButton>
          <DeviceButton
            name="camera"
            isOn={cameraOn}
            isAvailable={Boolean(localStream?.getVideoTracks().length)}
            onClick={toggleCamera}
          >
            {cameraOn ? <Video size={16} /> : <VideoOff size={16} />}
          </DeviceButton>
        </div>
      )}
    </div>
  );
};

const VideoPanel = ({ participants = [] }) => {
  const { user } = useAuth();
  // The preview shows the same stream that is sent to the others, so the
  // buttons below control what they really receive.
  const { localStream, remoteStreams } = useSocket();

  const [micOn, setMicOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);

  const toggleMic = () => {
    const enabled = !micOn;
    localStream.getAudioTracks().forEach((track) => (track.enabled = enabled));
    setMicOn(enabled);
  };

  const toggleCamera = () => {
    const enabled = !cameraOn;
    localStream.getVideoTracks().forEach((track) => (track.enabled = enabled));
    setCameraOn(enabled);
  };

  return (
    <div className="w-full bg-base-200 border-t border-base-300 p-2 flex gap-4 overflow-x-auto">
      {/* Deduplicate by _id so a user with two tabs still shows one tile.
          Both sessions share the same camera. */}
      {participants
        .filter((p, i, arr) => arr.findIndex((q) => q._id === p._id) === i)
        .map((p) => (
        <VideoBox
          key={p._id}
          isCurrentUser={p._id === user._id}
          username={p.username}
          localStream={localStream}
          micOn={micOn}
          cameraOn={cameraOn}
          toggleMic={toggleMic}
          toggleCamera={toggleCamera}
          remoteStream={remoteStreams[p._id]}
        />
      ))}
    </div>
  );
};

export default VideoPanel;
