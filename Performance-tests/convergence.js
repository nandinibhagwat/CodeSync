const { io } = require("socket.io-client");
const Y = require("yjs");
const crypto = require("crypto");
const {
  loadEnv,
  login,
  sleep,
  mulberry32,
  getEnvironmentSnapshot,
  saveResults,
} = require("./lib/common");

async function runRound({
  roundIndex,
  baseUrl,
  cookie,
  numClients,
  numEdits,
  quietMs,
  maxDelayMs,
}) {
  const timestamp = Date.now();
  const roomId = `perf-conv-${timestamp}-r${roundIndex}`;
  const clients = [];
  let roundDiverged = false;
  let disconnectError = null;

  console.log(`\n--- [Round ${roundIndex + 1}] Starting with roomId: ${roomId} ---`);

  try {
    // 1. Create CLIENTS sequentially
    for (let i = 0; i < numClients; i++) {
      const doc = new Y.Doc();
      const ytext = doc.getText("code");

      const socket = io(baseUrl, {
        extraHeaders: { cookie },
        transports: ["websocket"],
        reconnection: false,
        forceNew: true,
        timeout: 10000,
      });

      const clientObj = {
        id: i,
        socket,
        doc,
        ytext,
        updatesReceived: 0,
        lastUpdate: Date.now(),
      };

      // Handle socket errors and unexpected disconnects
      socket.on("connect_error", (err) => {
        disconnectError = `Client ${i} connect_error: ${err.message}`;
      });
      socket.on("disconnect", (reason) => {
        if (!clientObj.cleanedUp) {
          disconnectError = `Client ${i} unexpectedly disconnected: ${reason}`;
        }
      });

      // Bind outgoing local edits
      doc.on("update", (update, origin) => {
        if (origin !== "remote") {
          socket.emit("yjs-update", { roomId, update: Array.from(update) });
        }
      });

      // Bind incoming remote edits
      socket.on("yjs-update", (update) => {
        clientObj.updatesReceived++;
        clientObj.lastUpdate = Date.now();
        Y.applyUpdate(doc, new Uint8Array(update), "remote");
      });

      // Connect and await handshake with 10s timeout
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timeout waiting for client ${i} yjs-init on ${roomId}`));
        }, 10000);

        socket.on("connect", () => {
          socket.emit("yjs-join", { roomId });
        });

        socket.on("yjs-init", (state) => {
          clearTimeout(timeout);
          Y.applyUpdate(doc, new Uint8Array(state), "remote");
          resolve();
        });

        socket.on("connect_error", (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });

      clients.push(clientObj);
    }

    if (disconnectError) {
      throw new Error(`Client setup failed: ${disconnectError}`);
    }

    // 2. Concurrently apply random edits
    const editStartTime = performance.now();

    const clientWorkers = clients.map((client, idx) => {
      const clientSeed = 1000 + roundIndex * 100 + idx;
      const rng = mulberry32(clientSeed);

      return (async () => {
        for (let e = 0; e < numEdits; e++) {
          if (disconnectError) throw new Error(disconnectError);

          const delay = Math.floor(rng() * (maxDelayMs + 1));
          if (delay > 0) await sleep(delay);

          const currentLen = client.ytext.length;
          const op = rng();

          if (op < 0.7 || currentLen <= 20) {
            // ~70% insert unique token
            const pos = Math.floor(rng() * (currentLen + 1));
            const token = `[c${idx}_e${e}]`;
            client.ytext.insert(pos, token);
          } else {
            // ~30% delete 1-5 characters
            const delCount = Math.min(currentLen - 20, Math.floor(rng() * 5) + 1);
            const pos = Math.floor(rng() * (currentLen - delCount + 1));
            client.ytext.delete(pos, delCount);
          }
        }
      })();
    });

    await Promise.all(clientWorkers);
    const editDurationMs = performance.now() - editStartTime;

    // 3. Wait for quiet period (no updates for QUIET_MS, max 60s)
    const quietStartTime = Date.now();
    while (true) {
      if (disconnectError) throw new Error(disconnectError);

      const now = Date.now();
      if (now - quietStartTime > 60000) {
        throw new Error("Quiet wait exceeded 60s timeout: updates never ceased.");
      }

      const mostRecentUpdate = Math.max(...clients.map((c) => c.lastUpdate));
      if (now - mostRecentUpdate >= quietMs) {
        break;
      }
      await sleep(100);
    }

    // 4. Late-joiner verifier check (connects after quiet period)
    const verifierDoc = new Y.Doc();
    const verifierSocket = io(baseUrl, {
      extraHeaders: { cookie },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      timeout: 10000,
    });

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Timeout (10s) waiting for late-joiner verifier yjs-init"));
      }, 10000);

      verifierSocket.on("connect", () => {
        verifierSocket.emit("yjs-join", { roomId });
      });

      verifierSocket.on("yjs-init", (state) => {
        clearTimeout(timeout);
        Y.applyUpdate(verifierDoc, new Uint8Array(state), "remote");
        resolve();
      });

      verifierSocket.on("connect_error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    // 5. Compare replica states
    const verifierText = verifierDoc.getText("code").toString();
    const verifierHash = crypto.createHash("sha256").update(verifierText).digest("hex").slice(0, 10);

    const clientResults = clients.map((c) => {
      const text = c.ytext.toString();
      const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 10);
      return {
        id: c.id,
        length: text.length,
        hash,
        text,
      };
    });

    const allReplicas = [...clientResults, { id: "verifier", length: verifierText.length, hash: verifierHash, text: verifierText }];
    const targetHash = verifierHash;
    const differing = allReplicas.filter((r) => r.hash !== targetHash);

    if (differing.length > 0 || disconnectError) {
      roundDiverged = true;
    }

    console.log(`Round ${roundIndex + 1} Result: ${roundDiverged ? "DIVERGED" : "CONVERGED"}`);
    console.log(`  Total edits: ${numClients * numEdits} (${numClients} clients x ${numEdits} edits)`);
    console.log(`  Edit duration: ${editDurationMs.toFixed(2)} ms`);
    console.log(`  Verifier length: ${verifierText.length}, hash: ${verifierHash}`);
    console.log(`  Client hashes: ${clientResults.map((c) => `c${c.id}:${c.hash}`).join(" ")}`);

    if (roundDiverged) {
      console.error(`  [DIVERGENCE DETECTED]`);
      console.error(`  Differing replicas: ${differing.map((d) => `replica_${d.id}(len=${d.length}, hash=${d.hash})`).join(", ")}`);
      console.error(`  Replay seeds: client 0..${numClients - 1} seed base: ${1000 + roundIndex * 100}`);
    }

    verifierSocket.disconnect();

    return {
      roundIndex,
      roomId,
      converged: !roundDiverged,
      totalEdits: numClients * numEdits,
      editDurationMs,
      finalLength: verifierText.length,
      verifierHash,
      clientHashes: clientResults.map((c) => ({ id: c.id, hash: c.hash, length: c.length })),
      differingReplicas: differing.map((d) => ({ id: d.id, hash: d.hash, length: d.length })),
      replaySeedBase: 1000 + roundIndex * 100,
    };
  } finally {
    for (const c of clients) {
      c.cleanedUp = true;
      try {
        c.socket.disconnect();
      } catch {}
    }
  }
}

async function runConvergenceSuiteForClients({
  numClients,
  baseUrl,
  cookie,
  numEdits,
  numRounds,
  quietMs,
  maxDelayMs,
}) {
  console.log("\n================================================================================");
  console.log(`CRDT CONVERGENCE BENCHMARK: CLIENTS N = ${numClients}`);
  console.log("================================================================================");
  console.log(`Target Base URL:   ${baseUrl}`);
  console.log(`Clients (N):       ${numClients}`);
  console.log(`Edits per client:  ${numEdits}`);
  console.log(`Rounds:            ${numRounds}`);
  console.log(`Quiet wait:        ${quietMs} ms`);
  console.log(`Max inter-op delay:${maxDelayMs} ms`);

  const roundResults = [];
  let roundsDiverged = 0;

  for (let r = 0; r < numRounds; r++) {
    const res = await runRound({
      roundIndex: r,
      baseUrl,
      cookie,
      numClients,
      numEdits,
      quietMs,
      maxDelayMs,
    });
    roundResults.push(res);
    if (!res.converged) {
      roundsDiverged++;
    }
  }

  const snapshot = getEnvironmentSnapshot(baseUrl);
  const summary = {
    test: "crdt-convergence",
    targetUrl: baseUrl,
    environment: snapshot,
    parameters: {
      clients: numClients,
      editsPerClient: numEdits,
      totalEditsPerRound: numClients * numEdits,
      rounds: numRounds,
      quietMs,
      maxDelayMs,
    },
    results: {
      roundsRun: numRounds,
      roundsConverged: numRounds - roundsDiverged,
      roundsDiverged,
      allConverged: roundsDiverged === 0,
    },
    rounds: roundResults,
  };

  console.log("\n--------------------------------------------------------------------------------");
  console.log(`CONVERGENCE SUMMARY FOR N = ${numClients}`);
  console.log("--------------------------------------------------------------------------------");
  console.log(`Clients (N):            ${numClients}`);
  console.log(`Edits per client (M):   ${numEdits}`);
  console.log(`Total edits per round:  ${numClients * numEdits}`);
  console.log(`Rounds run:             ${numRounds}`);
  console.log(`Rounds diverged:        ${roundsDiverged}`);
  console.log(`Status:                 ${roundsDiverged === 0 ? "PASSED (All converged)" : "FAILED (Divergence detected)"}`);

  const savedPath = saveResults(`convergence-N${numClients}`, summary);
  console.log(`Results written to: ${savedPath}`);

  return summary;
}

async function runConvergence(options = {}) {
  const env = loadEnv();
  const baseUrl = options.baseUrl || process.env.BASE_URL || env.BASE_URL || "http://localhost:4000";
  const numEdits = parseInt(options.edits || process.env.EDITS || env.M || "200", 10);
  const numRounds = parseInt(options.rounds || process.env.ROUNDS || "5", 10);
  const quietMs = parseInt(options.quietMs || process.env.QUIET_MS || "2000", 10);
  const maxDelayMs = parseInt(options.maxDelayMs || process.env.MAX_DELAY_MS || "4", 10);

  const clientSweep = options.clients
    ? [parseInt(options.clients, 10)]
    : process.env.CLIENTS
    ? [parseInt(process.env.CLIENTS, 10)]
    : [2, 5, 10];

  console.log("================================================================================");
  console.log("CRDT CONVERGENCE SCALE SWEEP (Socket.IO + Yjs Relay Pipeline)");
  console.log("================================================================================");
  console.log(`Target Base URL:   ${baseUrl}`);
  console.log(`Client Sweep:      [${clientSweep.join(", ")}]`);
  console.log(`Edits per client:  ${numEdits}`);
  console.log(`Rounds per config: ${numRounds}`);

  // Obtain authentication cookie once and reuse across rounds
  console.log("\nLogging in to obtain JWT cookie...");
  const cookie = await login(baseUrl, env.EMAIL, env.PASSWORD);
  console.log("Authentication successful (JWT cookie acquired).");

  const sweepResults = [];
  let totalDivergedRounds = 0;

  for (const n of clientSweep) {
    const res = await runConvergenceSuiteForClients({
      numClients: n,
      baseUrl,
      cookie,
      numEdits,
      numRounds,
      quietMs,
      maxDelayMs,
    });
    sweepResults.push(res);
    totalDivergedRounds += res.results.roundsDiverged;
  }

  console.log("\n================================================================================");
  console.log("ALL CONVERGENCE CONFIGURATIONS SUMMARY");
  console.log("================================================================================");
  console.log("Clients | Edits/Client | Total Edits/Round | Rounds Run | Rounds Diverged | Status");
  console.log("--------------------------------------------------------------------------------");
  for (const s of sweepResults) {
    console.log(
      `${String(s.parameters.clients).padEnd(7)} | ` +
      `${String(s.parameters.editsPerClient).padEnd(12)} | ` +
      `${String(s.parameters.totalEditsPerRound).padEnd(17)} | ` +
      `${String(s.results.roundsRun).padEnd(10)} | ` +
      `${String(s.results.roundsDiverged).padEnd(15)} | ` +
      `${s.results.allConverged ? "PASSED" : "FAILED"}`
    );
  }

  if (totalDivergedRounds > 0) {
    console.error(`\nFAILED: Divergence was detected in ${totalDivergedRounds} total round(s).`);
    process.exit(1);
  }

  return sweepResults;
}

if (require.main === module) {
  runConvergence().catch((err) => {
    console.error(`\nFATAL ERROR in convergence benchmark: ${err.message}`);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  });
}

module.exports = { runConvergence };
