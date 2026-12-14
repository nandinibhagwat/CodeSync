# CodeSync frontend

The React app: rooms, the shared Monaco editor, video calls and the AI sidebar. The [main README](../README.md) explains how the parts fit together.

```bash
npm ci
npm run dev      # http://localhost:5173, expects the API on http://localhost:4000
npm run lint
npm test
npm run build
```

Set `VITE_BACKEND_URL` to use an API at another address.

| Path | Contents |
| --- | --- |
| `src/context/SocketContext.jsx` | Socket connection |
| `src/lib/call.js` | Camera, microphone and WebRTC calls |
| `src/context/AuthContext.jsx` | Signed-in user |
| `src/components/` | Editor, video tiles, participants, AI sidebar |
| `src/pages/` | Sign-in, dashboard and room pages |
