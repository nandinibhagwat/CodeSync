const { io } = require("socket.io-client");
const Y = require("yjs");
const {
  loadEnv,
  login,
  sleep,
  percentile,
  getEnvironmentSnapshot,
  saveResults,
} = require("./lib/common");

async function runSyncLatencyRun({
  runIndex,
  baseUrl,
  cookie,
  numClients,
  numSamples,
  numWarmup,
  gapMs,
}) {
  const timestamp = Date.now();
  const roomId = `perf-sync-${timestamp}-c${numClients}-r${runIndex}`;
  const clients = [];

  console.log(`\n--- [Config N=${numClients}, Run ${runIndex + 1}/3] Room: ${roomId} ---`);

  try {
    // 1. Join all clients sequentially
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

      const clientObj = { id: i, socket, doc, ytext };

      doc.on("update", (update, origin) => {
        if (origin !== "remote") {
          socket.emit("yjs-update", { roomId, update: Array.from(update) });
        }
      });

      socket.on("yjs-update", (update) => {
        Y.applyUpdate(doc, new Uint8Array(update), "remote");
      });

      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timeout (10s) connecting client ${i} to ${roomId}`));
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

    const senderA = clients[0];
    const observerB = clients[1];

    const latencies = [];
    let lostCount = 0;
    const totalIterations = numWarmup + numSamples;

    // We let text append/grow with each sample marker (avoids extra delete update traffic during GAP_MS)
    let pendingMarker = null;
    let sampleResolve = null;

    observerB.ytext.observe(() => {
      if (pendingMarker && sampleResolve) {
        const str = observerB.ytext.toString();
        if (str.includes(pendingMarker)) {
          const t1 = performance.now();
          const resolve = sampleResolve;
          pendingMarker = null;
          sampleResolve = null;
          resolve(t1);
        }
      }
    });

    for (let s = 0; s < totalIterations; s++) {
      const isWarmup = s < numWarmup;
      const marker = `@@s${s}_${Date.now()}@@`;
      pendingMarker = marker;

      const markerPromise = new Promise((resolve) => {
        sampleResolve = resolve;
      });

      const timeoutPromise = new Promise((resolve) => {
        setTimeout(() => resolve(null), 5000); // 5s sample timeout
      });

      const t0 = performance.now();
      senderA.ytext.insert(senderA.ytext.length, marker);

      const t1 = await Promise.race([markerPromise, timeoutPromise]);

      if (t1 === null) {
        // Sample timed out
        pendingMarker = null;
        sampleResolve = null;
        if (!isWarmup) {
          lostCount++;
        }
      } else {
        const latency = t1 - t0;
        if (!isWarmup) {
          latencies.push(latency);
        }
      }

      await sleep(gapMs);
    }

    latencies.sort((a, b) => a - b);

    const min = latencies.length ? latencies[0] : 0;
    const p50 = percentile(latencies, 50);
    const p95 = percentile(latencies, 95);
    const p99 = percentile(latencies, 99);
    const max = latencies.length ? latencies[latencies.length - 1] : 0;
    const sum = latencies.reduce((acc, v) => acc + v, 0);
    const mean = latencies.length ? sum / latencies.length : 0;

    console.log(`Run ${runIndex + 1} Results (N=${numClients}):`);
    console.log(`  Measured samples: ${latencies.length}/${numSamples} (Lost: ${lostCount})`);
    console.log(`  Min:  ${min.toFixed(2)} ms`);
    console.log(`  p50:  ${p50.toFixed(2)} ms`);
    console.log(`  p95:  ${p95.toFixed(2)} ms`);
    console.log(`  p99:  ${p99.toFixed(2)} ms`);
    console.log(`  Max:  ${max.toFixed(2)} ms`);
    console.log(`  Mean: ${mean.toFixed(2)} ms (for comparison with p95)`);

    return {
      runIndex,
      numClients,
      samplesPlanned: numSamples,
      samplesRecorded: latencies.length,
      lost: lostCount,
      min: Number(min.toFixed(2)),
      p50: Number(p50.toFixed(2)),
      p95: Number(p95.toFixed(2)),
      p99: Number(p99.toFixed(2)),
      max: Number(max.toFixed(2)),
      mean: Number(mean.toFixed(2)),
      latencies,
    };
  } finally {
    for (const c of clients) {
      try {
        c.socket.disconnect();
      } catch {}
    }
  }
}

async function runSyncLatency(options = {}) {
  const env = loadEnv();
  const baseUrl = options.baseUrl || process.env.BASE_URL || env.BASE_URL || "http://localhost:4000";
  const clientSweep = options.clientSweep || (process.env.CLIENTS ? [parseInt(process.env.CLIENTS, 10)] : [2, 5, 10]);
  const numSamples = parseInt(options.samples || process.env.SAMPLES || "500", 10);
  const numWarmup = parseInt(options.warmup || process.env.WARMUP || "20", 10);
  const gapMs = parseInt(options.gapMs || process.env.GAP_MS || "75", 10);
  const repeats = 3;

  console.log("================================================================================");
  console.log("EDIT-SYNC LATENCY BENCHMARK (p50 / p95 / p99)");
  console.log("================================================================================");
  console.log(`Target Base URL:     ${baseUrl}`);
  console.log(`Client Sweep:        [${clientSweep.join(", ")}]`);
  console.log(`Samples per run:     ${numSamples} (+ ${numWarmup} warmup discarded)`);
  console.log(`Inter-sample gap:    ${gapMs} ms`);
  console.log(`Runs per config:     ${repeats}`);
  console.log(`Measurement scope:   server relay latency: Node client -> Socket.IO -> Yjs apply on server -> relay -> Node client`);
  console.log(`                     (Excludes browser Monaco rendering and y-monaco bindings)`);
  console.log(`Baseline round-trip: baseline unavailable (no custom ping/ack added to production server)`);
  console.log(`Text update policy:  Text appends with unique markers (avoids delete queueing during gap)`);

  console.log("\nLogging in to obtain JWT cookie...");
  const cookie = await login(baseUrl, env.EMAIL, env.PASSWORD);
  console.log("Authentication successful.");

  const sweepResults = [];

  for (const n of clientSweep) {
    console.log(`\n================================================================================`);
    console.log(`SWEEP CONFIGURATION: CLIENTS N = ${n}`);
    console.log(`================================================================================`);

    const runs = [];
    for (let r = 0; r < repeats; r++) {
      const res = await runSyncLatencyRun({
        runIndex: r,
        baseUrl,
        cookie,
        numClients: n,
        numSamples,
        numWarmup,
        gapMs,
      });
      runs.push(res);
      await sleep(1000);
    }

    const p50s = runs.map((r) => r.p50).sort((a, b) => a - b);
    const p95s = runs.map((r) => r.p95).sort((a, b) => a - b);
    const p99s = runs.map((r) => r.p99).sort((a, b) => a - b);
    const medianP50 = percentile(p50s, 50);
    const medianP95 = percentile(p95s, 50);
    const medianP99 = percentile(p99s, 50);
    const totalLost = runs.reduce((acc, r) => acc + r.lost, 0);

    sweepResults.push({
      clients: n,
      samplesPerRun: numSamples,
      warmupPerRun: numWarmup,
      gapMs,
      runs: runs.map(({ latencies, ...rest }) => rest), // exclude raw arrays from summary object for brevity
      rawRuns: runs,
      summary: {
        medianP50,
        medianP95,
        medianP99,
        totalLost,
        p50Spread: p50s,
        p95Spread: p95s,
      },
    });
  }

  const snapshot = getEnvironmentSnapshot(baseUrl);
  const fullReport = {
    test: "sync-latency",
    targetUrl: baseUrl,
    environment: snapshot,
    measurementScope:
      "server relay latency: Node client -> Socket.IO -> Yjs apply on server -> relay -> Node client (excludes browser rendering and Monaco)",
    latencySources: [
      "Client Yjs binary update encoding",
      "JSON array serialization (Array.from(update)) over Socket.IO",
      "WebSocket transport hop (client -> server)",
      "Server Y.applyUpdate on in-memory room doc",
      "Server relay fan-out across connected room sockets",
      "WebSocket transport hop (server -> observer client)",
      "Observer Socket.IO deserialization and Y.applyUpdate CRDT merge",
    ],
    configurations: sweepResults.map((c) => ({
      clients: c.clients,
      summary: c.summary,
      runs: c.runs,
    })),
  };

  console.log("\n================================================================================");
  console.log("SYNC LATENCY BENCHMARK SUMMARY (Median of 3 Runs)");
  console.log("================================================================================");
  console.log("Clients | Samples/Run | Lost | Median p50 | Median p95 | Median p99 | p50 Spread [r1,r2,r3] | p95 Spread [r1,r2,r3]");
  console.log("------------------------------------------------------------------------------------------------------------------");
  for (const c of sweepResults) {
    const s = c.summary;
    console.log(
      `${String(c.clients).padEnd(7)} | ${String(c.samplesPerRun).padEnd(11)} | ${String(s.totalLost).padEnd(4)} | ` +
      `${String(s.medianP50.toFixed(2) + " ms").padEnd(10)} | ${String(s.medianP95.toFixed(2) + " ms").padEnd(10)} | ` +
      `${String(s.medianP99.toFixed(2) + " ms").padEnd(10)} | [${s.p50Spread.map((v) => v.toFixed(2)).join(", ")}] | ` +
      `[${s.p95Spread.map((v) => v.toFixed(2)).join(", ")}]`
    );
  }

  const savedPath = saveResults("sync-latency", fullReport);
  console.log(`\nResults written to: ${savedPath}`);

  return fullReport;
}

if (require.main === module) {
  runSyncLatency().catch((err) => {
    console.error(`\nFATAL ERROR in sync latency benchmark: ${err.message}`);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  });
}

module.exports = { runSyncLatency };
