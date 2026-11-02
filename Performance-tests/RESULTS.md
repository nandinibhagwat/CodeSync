# CodeCollab Performance Benchmark Report

**Target Application:** CodeCollab (MERN + Socket.IO + Yjs)  
**Execution Date:** 2026-11-02  
**Test Harness Location:** `C:\Users\Nandini\Downloads\Real-time-CodeCollab-main (1)\Performance-tests`

---

## 1. Environment & Setup

- **Machine Hardware:**
  - **CPU:** 12th Gen Intel(R) Core(TM) i7-12650H
  - **Cores / Logical Processors:** 16
  - **Total System RAM:** 15.68 GB
- **Operating System:** Windows_NT 10.0.26200 (x64) (Windows 11)
- **Node.js Runtime:** `v24.21.0`
- **Target Backend:**
  - **Base URL:** `http://localhost:4000` (Local Node/Express + Socket.IO process)
  - **Server Mode:** Local, `NODE_ENV=development` (started via `npm run dev` in `backend\`)
  - **Database:** MongoDB Atlas (Cloud Remote over Internet)
- **Git Commit (Project Root):** `4584816f38d7f4bb22a8b78ad153f5610ac00263`
- **Exact Execution Commands:**
  - CRDT Convergence: `node convergence.js`
  - Edit-Sync Latency: `node sync-latency.js`
  - Authenticated API Load: `node api-load.js`
  - Full Suite Runner: `.\run-all.ps1`
  - Fault Injection Test: `node mock-server.js` (Port 4001, `DROP_RATE=0.02`) & `node convergence.js`

---

## 2. Benchmark Metrics & Real Measured Data

### Metric 1: CRDT Concurrent-Edit Convergence
- **Protocol:** Each round creates $N$ Socket.IO clients joined sequentially to a throwaway room `perf-conv-<timestamp>-r<round>`, receives authoritative state via `yjs-init`, applies $M = 200$ randomized operations per client concurrently (~70% insert unique tokens, ~30% delete 1–5 characters, with 0–4 ms random delay), waits for quiet window (no updates for 1500 ms), connects a late-joiner verifier socket, and computes SHA-256 state hashes across all replicas and the verifier.
- **Data Trace:**
  - $N=2$: `results/convergence-N2-2026-11-02T07-04-43-890Z.json`
  - $N=5$: `results/convergence-N5-2026-11-02T07-05-04-147Z.json`
  - $N=10$: `results/convergence-N10-2026-11-02T07-05-25-811Z.json`
  - Fault Injection (Mock): `results/convergence-N5-2026-11-02T06-48-01-047Z.json`

| Configuration ($N$ Clients) | Edits / Client ($M$) | Edits / Round | Rounds Run | Rounds Converged | Rounds Diverged | Convergence Rate | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **$N = 2$** | 200 | 400 | 5 | 5 | 0 | **100.0%** | **PASSED** |
| **$N = 5$** | 200 | 1,000 | 5 | 5 | 0 | **100.0%** | **PASSED** |
| **$N = 10$** | 200 | 2,000 | 5 | 5 | 0 | **100.0%** | **PASSED** |
| **Fault Injection Mock (2% drop)** | 100 | 500 | 1 | 0 | 1 | **0.0%** | **DIVERGED (Expected)** |

#### Per-Round Detail (Local Backend)
- **$N = 2$ (400 edits/round):**
  - Round 1: 1659.47 ms duration, 1,937 chars, hash `995de19e8f` — **CONVERGED**
  - Round 2: 1836.71 ms duration, 1,932 chars, hash `cf5c8fa1c2` — **CONVERGED**
  - Round 3: 2137.40 ms duration, 1,894 chars, hash `a8fcb315a8` — **CONVERGED**
  - Round 4: 1887.32 ms duration, 2,014 chars, hash `fb84ee7f31` — **CONVERGED**
  - Round 5: 2170.51 ms duration, 1,988 chars, hash `f37a2bdc67` — **CONVERGED**
- **$N = 5$ (1,000 edits/round):**
  - Round 1: 1218.09 ms duration, 4,926 chars, hash `3c869552d4` — **CONVERGED**
  - Round 2: 1277.01 ms duration, 5,018 chars, hash `843bc03f64` — **CONVERGED**
  - Round 3: 1417.21 ms duration, 4,738 chars, hash `4e8b4319f1` — **CONVERGED**
  - Round 4: 1437.16 ms duration, 5,181 chars, hash `a5408b1a0e` — **CONVERGED**
  - Round 5: 1441.62 ms duration, 4,907 chars, hash `182f23ccaa` — **CONVERGED**
- **$N = 10$ (2,000 edits/round):**
  - Round 1: 732.53 ms duration, 10,144 chars, hash `35a6cd2c34` — **CONVERGED**
  - Round 2: 905.95 ms duration, 10,183 chars, hash `eb1c5929ca` — **CONVERGED**
  - Round 3: 823.65 ms duration, 9,961 chars, hash `b473c59d62` — **CONVERGED**
  - Round 4: 1320.39 ms duration, 10,255 chars, hash `4ea5a9884c` — **CONVERGED**
  - Round 5: 1120.73 ms duration, 9,913 chars, hash `282ac57d45` — **CONVERGED**

---

### Metric 2: Edit-Sync Latency (Single Clock, End-to-End Server Relay)
- **Protocol:** All sockets run in one Node process to eliminate clock-skew. Client A (sender) appends unique marker `@@s<index>_<ts>@@` to `ytext` ($t_0$), server applies update and relays to room, Client B observes `ytext` until marker arrives ($t_1$). Latency = $t_1 - t_0$. 20 warmup samples discarded, 500 timed samples recorded per run, 75 ms spacing gap, repeated 3 times per configuration.
- **Measurement Scope:** Server relay latency: Node client $\to$ Socket.IO $\to$ Yjs apply on server $\to$ relay $\to$ Node client. Excludes browser rendering, Monaco editor, and y-monaco bindings.
- **Data Trace:** `results/sync-latency-2026-11-02T07-12-30-206Z.json`

| Clients ($N$) | Samples Planned | Samples Recorded | Lost Samples | Run 1 p50 / p95 | Run 2 p50 / p95 | Run 3 p50 / p95 | **Median p50** | **Median p95** | **Median p99** | Mean (Reference) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **2** | 500 | 500 | 0 | 1.03 / 1.45 ms | 1.04 / 1.55 ms | 0.95 / 1.62 ms | **1.03 ms** | **1.55 ms** | **2.05 ms** | 1.05 ms |
| **5** | 500 | 500 | 0 | 0.95 / 1.42 ms | 1.21 / 1.67 ms | 0.96 / 1.47 ms | **0.96 ms** | **1.47 ms** | **1.89 ms** | 1.07 ms |
| **10** | 500 | 500 | 0 | 0.94 / 1.51 ms | 0.92 / 1.39 ms | 0.92 / 1.76 ms | **0.92 ms** | **1.51 ms** | **1.75 ms** | 0.99 ms |

- **Lost Samples:** 0 out of 4,500 total recorded samples (0.0% loss).
- **Run-to-Run Spread:**
  - $N=2$: p50 spread: [0.95, 1.03, 1.04] ms; p95 spread: [1.45, 1.55, 1.62] ms
  - $N=5$: p50 spread: [0.95, 0.96, 1.21] ms; p95 spread: [1.42, 1.47, 1.67] ms
  - $N=10$: p50 spread: [0.92, 0.92, 0.94] ms; p95 spread: [1.39, 1.51, 1.76] ms
- **Baseline Ping/Ack:** Baseline unavailable (no custom ping/ack added to production server).

---

### Metric 3: Authenticated API Load & Throughput (`GET /api/room/:roomId`)
- **Protocol:** Built-in load generator using Node 24 native `fetch`. Tests authenticated read endpoint `GET /api/room/:roomId` (which executes `auth` middleware with `User.findById`, then `Room.findOne` populating owner and participants). 5s warmup (discarded), 30s measurement back-to-back per worker, across 1, 10, and 50 concurrent workers, repeated 3 times per configuration. Dynamically creates test room (`67b96181-3a3f-44cf-8d8b-49ea39d69402`) and cleans it up via `POST /api/room/close` in a `finally` block.
- **Disclosure:** Local Express backend queries remote MongoDB Atlas over the Internet; latency is dominated by the network round-trip to Atlas, not Express. No database-free authenticated routes exist in the backend.
- **Data Trace:** `results/api-load-2026-11-02T07-18-36-627Z.json`

| Connections ($C$) | Total Requests | Error Count | Valid Config | Run 1 Req/s (p95) | Run 2 Req/s (p95) | Run 3 Req/s (p95) | **Median Req/s** | **Median p50** | **Median p95** | **Median p99** |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | 320 | 0 | **YES** | 3.07 (685.77 ms) | 3.87 (386.75 ms) | 3.73 (377.97 ms) | **3.73 req/s** | **247.80 ms** | **386.75 ms** | 631.61 ms |
| **10** | 2,297 | 0 | **YES** | 25.36 (828.82 ms) | 24.76 (811.91 ms) | 26.42 (689.66 ms) | **25.36 req/s** | **284.82 ms** | **811.91 ms** | 992.00 ms |
| **50** | 2,788 | 0 | **YES** | 30.56 (2362.99 ms) | 32.02 (2121.97 ms) | 30.32 (3845.65 ms) | **30.56 req/s** | **1,639.44 ms** | **2,362.99 ms** | 3,102.68 ms |

- **Run-to-Run Spread:**
  - $C=1$: Throughput [3.07, 3.73, 3.87] req/s; p95 [377.97, 386.75, 685.77] ms
  - $C=10$: Throughput [24.76, 25.36, 26.42] req/s; p95 [689.66, 811.91, 828.82] ms
  - $C=50$: Throughput [30.32, 30.56, 32.02] req/s; p95 [2121.97, 2362.99, 3845.65] ms

---

## 3. Resume-Ready Statements

*(Filled strictly from measured data; no flattering rounding or extrapolations)*

1. **CRDT Convergence Line:**
   > **"Verified CRDT convergence with 10 concurrent simulated editors across 2,000 total edits per round over 5 rounds, 0 divergence (localhost)."**
   - *Selection justification:* $N = 10$ represents the maximum concurrent concurrency tested locally under high mutation load (2,000 edits/round applied in under 1.5 seconds) with 100% replica identity across all 5 rounds.

2. **Sync Latency Line:**
   > **"0.92 ms p50 / 1.51 ms p95 server-relay edit-sync latency with 10 clients (localhost, 500 samples)."**
   - *Selection justification:* Quoted at the highest fan-out tier ($N = 10$), proving that relaying updates across 10 in-room sockets maintains sub-millisecond p50 and 1.51 ms p95 on localhost without message drops (0 lost samples).

3. **API Throughput & Latency Line:**
   > **"p95 811.91 ms at 25.36 req/s with 10 concurrent connections on an authenticated read endpoint (localhost backend, remote MongoDB Atlas)."**
   - *Selection justification:* Quoting the 10-connection configuration represents the stable operational saturation point (25.36 req/s with zero errors); at 50 connections, queuing on the remote Atlas round-trip increases p95 to 2.36 seconds.

---

## 4. What This Does NOT Prove

1. **CRDT Convergence:**
   - This test measures headless Node.js clients emitting raw `yjs-update` buffers. It does **not** test browser DOM event handling, Monaco editor cursor transformations, or `y-monaco` binding overhead.
   - It proves convergence under high concurrency and reordering on a single server instance, but does **not** simulate network partitions or split-brain multi-server topologies.
2. **Edit-Sync Latency:**
   - The measured ~1 ms latency is purely server relay latency (Node client $\to$ WebSocket $\to$ Server Yjs merge $\to$ WebSocket $\to$ Node client).
   - It explicitly excludes browser rendering frames (requestAnimationFrame / 16.6 ms per frame), JavaScript single-thread layout recalculations, Monaco syntax highlighting tokenization, and cross-country client network hops.
3. **API Load & Throughput:**
   - Both the test client and the backend ran on the same host machine (12th Gen Intel Core i7), eliminating physical client-to-server network transit latency.
   - Latencies (~250–800 ms) reflect the physical round-trip between the local development machine and MongoDB Atlas cloud servers. Express itself processes requests in <1 ms, but database-bound operations are bounded by cloud database network latency.
   - Login throughput was explicitly not tested, as bcrypt password hashing is intentionally CPU-intensive and cannot be extrapolated from read throughput.

---

## 5. Interview Notes

1. **Why CRDT over Last-Write-Wins (LWW) & Network Partition Behavior:**
   - Naive collaborative editors using Last-Write-Wins (such as emitting the entire file string on change) inevitably overwrite adjacent concurrent edits, causing catastrophic character truncation when two developers type simultaneously. Yjs treats the document as a Conflict-free Replicated Data Type (CRDT) sequence where every character insertion is uniquely addressed with a Lamport timestamp and client ID, making merges deterministic, order-independent, and commutative.
   - In a network partition, disconnected clients can continue editing locally; their changes generate independent CRDT update vectors. When connectivity is restored, exchanging the missing update vectors automatically converges both replicas to the exact same text without requiring central locking. *(Note: this benchmark validated concurrent reordering on a single server, not an actual network partition).*

2. **Why p95 Latency Instead of the Mean:**
   - The arithmetic mean disguises tail latency, skewing optimistic when 95% of operations are fast but 5% stall due to event-loop lag, garbage collection pauses, or OS context switching. In a collaborative editor, a user notices typing stutter whenever even a single keypress is delayed; p95 measures the threshold that 95% of users experience under load, providing a realistic bound on real-time performance and user-perceived responsiveness.

3. **Where Sync Latency Originates:**
   - Edit synchronization latency consists of seven sequential pipeline stages: (1) Client Yjs binary update encoding; (2) Socket.IO JSON/Buffer serialization; (3) WebSocket transport hop across the network; (4) Server-side `Y.applyUpdate` execution on the in-memory room doc; (5) Socket.IO room broadcast fan-out; (6) WebSocket transport hop to receiving peers; and (7) Peer deserialization and CRDT state vector merge. On localhost this completes in ~1 ms, while over the public Internet WAN latency typically contributes 30–80 ms per hop.

4. **Why Login Was Excluded From API Load Testing:**
   - The login endpoint executes `bcrypt.compare(password, room.password)` with a salt work factor of 10, which deliberately consumes tens of milliseconds of CPU compute to defend against brute-force and dictionary attacks. Benchmarking login under high concurrency tests OpenSSL CPU saturation rather than application server request throughput; operational read endpoints (like `GET /api/room/:roomId`) reflect actual user traffic capacity during ongoing editing sessions.

---

## 6. Backend Maintenance Notice
> [!IMPORTANT]
> The backend server maintains in-memory `Y.Doc` instances in the `roomDocs` map for all rooms joined during testing. Because throwaway rooms (`perf-conv-*`, `perf-sync-*`) were used, these documents remain allocated in backend RAM. **Please restart your local backend server (`npm run dev`) to clear memory.**
