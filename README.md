# CodeSync — Real-Time Collaborative Code Editor

CodeSync is a production-grade, real-time collaborative coding platform combining React, Node.js/Express, Socket.IO, Yjs Conflict-Free Replicated Data Types (CRDTs), WebRTC mesh video/audio signaling, and MongoDB.

---

## Architecture Overview

```
                      +-----------------------------------+
                      |       Client Web Browser          |
                      |  (React 19 + Vite + Monaco Editor)|
                      +-----------------+-----------------+
                                        |
                   HTTP /api calls      |    WebSocket (Socket.IO + Yjs)
                 (Port 4000 or Nginx)   |        (Port 4000 or Nginx)
                                        v
                      +-----------------+-----------------+
                      |     Nginx Reverse Proxy / SPA     |
                      |         (Container: :80)          |
                      |     Mapped to Host Port 5173      |
                      +-----------------+-----------------+
                                        |
                             Proxies /api & /socket.io
                                        v
                      +-----------------+-----------------+
                      |     Node.js Backend Service       |
                      |   Express + Socket.IO + Y.Doc     |
                      |        (Container: :4000)         |
                      +--------+-----------------+--------+
                               |                 |
             Persists room code|                 | WebRTC Relay Signaling
                               v                 v
                      +--------+--------+     +--+----------------+
                      |     MongoDB     |     |   Peer WebRTC     |
                      | (Atlas or Local)|     | (STUN: Google)    |
                      +-----------------+     +-------------------+
```

- **Frontend:** React 19, Vite, Tailwind CSS v4, Monaco Editor, Lucide Icons.
- **Backend:** Node.js 20, Express 5, Socket.IO 4.8, Yjs 13, JWT cookies, bcrypt.
- **Real-Time Synchronization:** Yjs binary CRDT update vectors relayed over Socket.IO rooms with in-memory authoritative `Y.Doc` state and MongoDB persistence debounce.
- **Signaling:** WebRTC peer-to-peer audio/video mesh via Socket.IO offer/answer/ICE relay.
- **Database:** MongoDB Atlas (cloud production) or local MongoDB 7.0 container.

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
- **Using Cloud MongoDB Atlas (Default):** Set `MONGO_URL` to your MongoDB Atlas connection string.
- **Using Local Docker MongoDB:** Keep `MONGO_URL=mongodb://mongo:27017/codesync`.
- Ensure `JWT_SECRET_KEY` is set to a secure random string.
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
- **Fix:** Log in to [MongoDB Atlas](https://cloud.mongodb.com/) $\to$ **Network Access** $\to$ add your current IP address (or `0.0.0.0/0` for development). Alternatively, launch the local database with `docker compose --profile local-db up -d`.

### 3. Port Conflicts (`4000` or `5173` already in use)
- **Cause:** A local dev server (`npm run dev`) is already running on port 4000 or 5173.
- **Fix:** Terminate local Node processes or adjust `PORT` in `.env` and port mappings in `docker-compose.yml`.

### 4. Socket.IO Connection Rejected (CORS)
- **Cause:** Frontend origin not listed in backend `ALLOWED_ORIGINS`.
- **Fix:** Add `http://localhost:5173,http://localhost:3000,http://localhost:80,http://localhost` to `ALLOWED_ORIGINS` in `.env`.
