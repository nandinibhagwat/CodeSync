# CodeSync: real-time collaborative code editor

[![CI](https://github.com/nandinibhagwat/CodeSync/actions/workflows/ci.yml/badge.svg)](https://github.com/nandinibhagwat/CodeSync/actions/workflows/ci.yml)

Interview practice and pair programming usually need two tools: one for the code and one for the call. Simple shared editors also lose edits when two people type at once or a connection drops.

CodeSync lets several people edit the same code at once while they talk over video. Edits merge without conflicts because the document is a CRDT ([Yjs](https://yjs.dev)), and they survive dropped connections.

**Live app:** <https://code-sync-codesync2.vercel.app>

![Two people editing the same file in a room, with both video tiles below the editor](docs/images/room.png)

*A room with two browsers connected. The camera pictures are generated test images.*

## Features

- Simultaneous editing in the Monaco editor, with automatic merging and saving
- Public rooms, and private rooms protected by a password
- Peer-to-peer video and audio calls (WebRTC)
- An AI assistant for coding questions (Cohere)
- Accounts with hashed passwords and HTTP-only session cookies

## Architecture

```mermaid
flowchart LR
    A[Browser A<br/>React + Monaco + Y.Doc] <-->|Yjs updates, signaling<br/>Socket.IO| S[Node.js server<br/>Express + Socket.IO + Y.Doc per room]
    B[Browser B<br/>React + Monaco + Y.Doc] <-->|Socket.IO| S
    A <-.->|video and audio<br/>WebRTC| B
    S -->|CRDT state and text, debounced| M[(MongoDB)]
    S -->|chat requests| C[Cohere API]
```

| Part | Technology |
| --- | --- |
| Frontend | React 19, Vite, Tailwind CSS 4, Monaco Editor |
| Backend | Node.js 20, Express 5, Socket.IO 4, Yjs 13 |
| Database | MongoDB (Atlas or a local container) |
| Delivery | Docker Compose, Nginx, GitHub Actions |

### Rooms and access

Creating a room makes you its owner. Others join with the room ID, plus the password if the room is private; passwords are stored as bcrypt hashes. Joining adds the user to the room's participant list, and the server checks that list before it lets a socket into the room. Only the owner can close a room, which deletes it and disconnects everyone in it.

### Code synchronization

1. The browser joins the room, then asks for the document. The server sends the full Yjs state.
2. The browser merges that state into its own document and sends the result back, so edits made offline reach the server.
3. Each edit is sent as a small binary update. The server applies it to its copy and relays it to the room.
4. The server saves two seconds after the last edit, when the room empties and on shutdown.

The server stores the Yjs state as well as the plain text. Rebuilding a document from text alone would create new operations, and a client that reconnects with its own copy would then see all the code twice.

### Video calls

The server only passes on the offer, answer and ICE candidates, and only between two sockets in the same room. For each pair, one fixed side makes the offer, and it reserves the audio and video slots up front. A camera can therefore become ready at any time without a second negotiation. If the camera or the microphone is missing, blocked or in use by another program, the other one is used alone and the button of the missing one is disabled. Media flows directly between browsers in a mesh, with the camera and microphone off until the user turns them on. Leaving a room stops both, so the next room starts with them off again. There is a STUN server but no TURN server, so calls can fail on restrictive networks, and a mesh suits small groups.

### Connection loss

Socket.IO reconnects by itself. The editor is read-only until the room is joined again and the documents are merged. Peers that leave are removed from the participant list and their calls are closed.

A call that loses its connection for a moment comes back by itself. If the browser gives up on the connection, the side that made the offer tries a new route, up to five times in a row.

### Sessions and security

- The session is a seven-day JWT in an HTTP-only cookie. HTTP requests and socket connections are both authenticated with it.
- Database filters are sanitized, so query operators in a request are treated as plain values.
- Failed sign-ins are limited by address and AI requests by account.
- AI requests have a time limit, and provider errors become short messages without internal details.

## Configuration

Copy `.env.example` to `.env`. The example file explains each setting in more detail.

| Variable | Purpose |
| --- | --- |
| `MONGO_URL` | MongoDB connection string |
| `JWT_SECRET_KEY` | Signs sessions; the server does not start without it |
| `ALLOWED_ORIGINS` | Comma-separated frontend addresses |
| `NODE_ENV` | `production` marks the cookie secure, which needs HTTPS |
| `PORT` | API port, `4000` by default |
| `COHERE_API_KEY` | Optional; turns on the AI assistant |
| `VITE_BACKEND_URL` | API address, built into the frontend |

## API

All routes are under `/api` and use the session cookie, except sign-up and sign-in.

| Method and path | Purpose |
| --- | --- |
| `POST /user/signup`, `/user/login`, `/user/logout` | Account and session |
| `GET /user/me` | Signed-in user |
| `POST /room/create`, `/room/join`, `/room/leave` | Create, join or leave a room |
| `POST /room/close` | Close a room (owner only) |
| `GET /room/my-rooms`, `GET /room/{roomId}` | Your rooms; one room's details |
| `POST /ai/chat` | Ask the AI assistant |
| `GET /health` | Health check |

| Socket.IO event | Direction | Purpose |
| --- | --- | --- |
| `join-room`, `leave-room` | To server | Enter or leave a room |
| `room-users`, `room-error` | To browser | Who is present; why a request failed |
| `yjs-join`, `yjs-init` | To server, then back | Ask for the document and receive it |
| `yjs-update` | Both | One edit |
| `offer`, `answer`, `ice-candidate` | Both | Call setup between two people in a room |

## Project structure

| Path | Contents |
| --- | --- |
| `backend/server.js` | Express app and Socket.IO events |
| `backend/services/roomDoc.service.js` | The shared document of each room: loading, merging, saving |
| `backend/controllers/`, `middleware/`, `models/` | HTTP handlers, authentication and rate limits, MongoDB schemas |
| `frontend/src/` | React app; see its [README](frontend/README.md) |
| `Performance-tests/` | Load, latency and convergence tests |

## Measured performance

Measured on one laptop with the server on localhost; see [the full report](Performance-tests/RESULTS.md) for the method and its limits.

| Measurement | Result |
| --- | --- |
| Convergence, 10 clients making 2,000 concurrent edits | Identical documents in 5 of 5 rounds |
| Server relay latency, 10 clients | 0.92 ms p50, 1.51 ms p95 |
| Authenticated read, 10 connections, remote MongoDB Atlas | 25 requests/s, 812 ms p95 |

These figures leave out browser rendering and internet latency.

## Tests

```bash
docker run -d --rm -p 27017:27017 mongo:7.0
cd backend
npm ci
npm test
```

The tests start the real server and connect real Socket.IO clients. They cover room access, joining and leaving, convergence, reconnecting, saving, call signaling, closing rooms, sessions and AI failures. They use the `codesync_test` database and clear it; set `TEST_MONGO_URL` to use another one.

`npm test` in `frontend` checks that everyone in a room uses the same line endings, whichever system they are on. It also runs the call logic with stand-ins for the browser's camera and WebRTC: leaving a room, late or refused permission, a missing camera or microphone, interrupted calls and people with two tabs open.

---

## Docker Quickstart

### 1. Prerequisites
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows / macOS / Linux) with Docker Engine and Docker Compose v2+.
- WSL 2 backend enabled if running on Windows.

### 2. Environment Setup
Copy the example environment configuration to `.env`:
```bash
cp .env.example .env
```
Open `.env` and verify your settings:
- **Using Cloud MongoDB Atlas:** Set `MONGO_URL` to your MongoDB Atlas connection string.
- **Using Local Docker MongoDB:** Keep `MONGO_URL=mongodb://mongo:27017/codesync`.
- Set `JWT_SECRET_KEY` to a random string. The server does not start without it.
- Keep `NODE_ENV=development` for local testing so cookies function without HTTPS.

### 3. Build & Start the Containers

#### Option A: Running with Remote MongoDB Atlas (Standard)
```bash
docker compose build
docker compose up -d
```

#### Option B: Running with Local Containerized MongoDB
To start a fully self-contained local stack including a local MongoDB database:
```bash
docker compose --profile local-db up -d --build
```

### 4. Verify Services
```bash
docker compose ps
```
Both `codesync-backend` and `codesync-frontend` should report status `Up (healthy)`.

Open your browser to:
- **Frontend Application:** [http://localhost:5173](http://localhost:5173)
- **Backend Health Check:** [http://localhost:4000/api/health](http://localhost:4000/api/health)

---

## Operational Commands

### View Container Logs
```bash
# Follow logs for all services
docker compose logs -f

# Follow logs for backend only
docker compose logs -f backend

# Follow logs for frontend only
docker compose logs -f frontend
```

### Inspect Container Processes
```bash
docker compose top
```

### Stop Services
```bash
# Stop containers without removing persistent data
docker compose down

# Stop containers and remove persistent MongoDB volume
docker compose down -v
```

### Rebuild After Code Changes
```bash
docker compose build --no-cache
docker compose up -d
```

---

## Docker Architecture & Security Implementation

1. **Multi-Stage Builds:**
   - **Backend:** `node:20-alpine` builder installs compilation toolchain (`python3`, `make`, `g++`) for native packages like `bcrypt`, while the runner stage copies only production `node_modules` and runs as non-root user `node`.
   - **Frontend:** `node:20-alpine` builder compiles the React application with Vite, and `nginx:1.27-alpine` serves the production artifacts.
2. **Nginx SPA & WebSocket Configuration:**
   - Custom `nginx.conf` handles React Router client-side routing via `try_files $uri $uri/ /index.html`.
   - Asset caching configured for 1-year immutable caching on content-hashed files, with `no-store` on `index.html`.
   - Reverse proxies `/api/` and `/socket.io/` with `Upgrade` and `Connection` headers for WebSocket connections.
3. **Container Isolation & Networking:**
   - Services communicate over a dedicated bridge network (`codesync-network`).
   - MongoDB database port is isolated within the Docker network and not exposed to the public Internet.
4. **Health Checks:**
   - Backend exposes `/api/health` and runs an internal HTTP check.
   - Frontend exposes `/healthz` on Nginx and verifies HTTP 200 via `wget`.
   - MongoDB verifies readiness using `mongosh --eval "db.adminCommand('ping')"`.

---

## Troubleshooting

### 1. Cookies Not Setting or 401 Unauthorized
- **Cause:** `NODE_ENV=production` sets `secure: true` and `SameSite: None` on the `jwt` cookie, which modern browsers reject on plain HTTP (`http://localhost`).
- **Fix:** In `.env`, ensure `NODE_ENV=development` for local Docker runs.

### 2. MongoDB Atlas Connection Timeout
- **Cause:** MongoDB Atlas IP access list does not include your current public IP address.
- **Fix:** Log in to [MongoDB Atlas](https://cloud.mongodb.com/) → **Network Access** → add your current IP address (or `0.0.0.0/0` for development). Alternatively, launch the local database with `docker compose --profile local-db up -d`.

### 3. Port Conflicts (`4000` or `5173` already in use)
- **Cause:** A local dev server (`npm run dev`) is already running on port 4000 or 5173.
- **Fix:** Terminate local Node processes or adjust `PORT` in `.env` and port mappings in `docker-compose.yml`.

### 4. Socket.IO Connection Rejected (CORS)
- **Cause:** Frontend origin not listed in backend `ALLOWED_ORIGINS`.
- **Fix:** Add `http://localhost:5173,http://localhost:3000,http://localhost:80,http://localhost` to `ALLOWED_ORIGINS` in `.env`.

---

## Limits and next steps

- Room documents live in the memory of one server process. Running several would need a shared Socket.IO adapter and one owner per document.
- There is no TURN server for calls on restrictive networks.
- Edits are saved with a two-second delay, so a hard crash can lose the last moments that no client still holds.

See [SECURITY.md](SECURITY.md) to report a problem, and [CONTRIBUTING.md](CONTRIBUTING.md) to propose a change.

## License

[MIT](LICENSE)
