const {
  loadEnv,
  login,
  sleep,
  percentile,
  getEnvironmentSnapshot,
  saveResults,
} = require("./lib/common");

async function createTestRoom(baseUrl, cookie) {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/room/create`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie,
    },
    body: JSON.stringify({
      roomName: `perf-load-${Date.now()}`,
      language: "javascript",
      isPrivate: false,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to create test room: ${res.status} ${res.statusText} - ${text}`);
  }

  const data = await res.json();
  if (!data.room || !data.room.roomId) {
    throw new Error(`Malformed create room response: ${JSON.stringify(data)}`);
  }

  return data.room.roomId;
}

async function closeTestRoom(baseUrl, cookie, roomId) {
  if (!roomId) return;
  const url = `${baseUrl.replace(/\/+$/, "")}/api/room/close`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie,
      },
      body: JSON.stringify({ roomId }),
    });
    if (!res.ok) {
      console.warn(`Warning: failed to close test room ${roomId}: ${res.status}`);
    } else {
      console.log(`Successfully cleaned up and closed test room: ${roomId}`);
    }
  } catch (err) {
    console.warn(`Warning: error closing test room ${roomId}: ${err.message}`);
  }
}

async function runLoadRun({
  runIndex,
  baseUrl,
  cookie,
  roomId,
  numConnections,
  warmupSec,
  durationSec,
}) {
  const targetUrl = `${baseUrl.replace(/\/+$/, "")}/api/room/${roomId}`;
  console.log(`\n--- [Conns=${numConnections}, Run ${runIndex + 1}/3] Target: GET /api/room/${roomId} ---`);

  let active = true;
  let inMeasurement = false;
  const latencies = [];
  const statusCounts = {};
  const errorSamples = [];

  const worker = async () => {
    while (active) {
      const t0 = performance.now();
      try {
        const res = await fetch(targetUrl, {
          headers: { cookie },
        });
        const t1 = performance.now();
        const status = res.status;
        await res.text(); // consume body

        if (inMeasurement) {
          const lat = t1 - t0;
          latencies.push(lat);
          statusCounts[status] = (statusCounts[status] || 0) + 1;
          if (status < 200 || status >= 300) {
            if (errorSamples.length < 5) {
              errorSamples.push(`HTTP ${status}`);
            }
          }
        }
      } catch (err) {
        if (inMeasurement) {
          if (errorSamples.length < 5) {
            errorSamples.push(err.message);
          }
        }
      }
    }
  };

  // Start concurrent worker loops
  const workers = Array.from({ length: numConnections }, () => worker());

  // Warmup phase
  console.log(`  Warming up for ${warmupSec}s (${numConnections} workers)...`);
  await sleep(warmupSec * 1000);

  // Measurement phase
  console.log(`  Measuring for ${durationSec}s...`);
  const measureStartTime = performance.now();
  inMeasurement = true;

  await sleep(durationSec * 1000);

  inMeasurement = false;
  const measureEndTime = performance.now();
  active = false;

  await Promise.all(workers);

  const measuredDurationSec = (measureEndTime - measureStartTime) / 1000;
  latencies.sort((a, b) => a - b);

  const totalRequests = latencies.length;
  let non2xxCount = 0;
  for (const [code, count] of Object.entries(statusCounts)) {
    const num = parseInt(code, 10);
    if (num < 200 || num >= 300) {
      non2xxCount += count;
    }
  }
  const errorCount = non2xxCount + (errorSamples.length > 0 && totalRequests === 0 ? 1 : 0);
  const isValid = errorCount === 0 && totalRequests > 0;
  const rps = totalRequests / measuredDurationSec;

  const min = latencies.length ? latencies[0] : 0;
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const p99 = percentile(latencies, 99);
  const max = latencies.length ? latencies[latencies.length - 1] : 0;

  console.log(`Run ${runIndex + 1} Results (Conns=${numConnections}):`);
  console.log(`  Valid:         ${isValid ? "YES" : "NO (ERRORS DETECTED)"}`);
  console.log(`  Duration:      ${measuredDurationSec.toFixed(2)}s`);
  console.log(`  Requests:      ${totalRequests}`);
  console.log(`  Errors:        ${errorCount} ${errorSamples.length ? `(${errorSamples.join(", ")})` : ""}`);
  console.log(`  Throughput:    ${rps.toFixed(2)} req/sec`);
  console.log(`  p50 Latency:   ${p50.toFixed(2)} ms`);
  console.log(`  p95 Latency:   ${p95.toFixed(2)} ms`);
  console.log(`  p99 Latency:   ${p99.toFixed(2)} ms`);
  console.log(`  Max Latency:   ${max.toFixed(2)} ms`);

  return {
    runIndex,
    numConnections,
    measuredDurationSec: Number(measuredDurationSec.toFixed(2)),
    totalRequests,
    statusCounts,
    errorCount,
    isValid,
    errorSamples,
    rps: Number(rps.toFixed(2)),
    min: Number(min.toFixed(2)),
    p50: Number(p50.toFixed(2)),
    p95: Number(p95.toFixed(2)),
    p99: Number(p99.toFixed(2)),
    max: Number(max.toFixed(2)),
  };
}

async function runApiLoad(options = {}) {
  const env = loadEnv();
  const baseUrl = options.baseUrl || process.env.BASE_URL || env.BASE_URL || "http://localhost:4000";
  const connectionsSweep = options.connectionsSweep || (process.env.CONNECTIONS ? [parseInt(process.env.CONNECTIONS, 10)] : [1, 10, 50]);
  const durationSec = parseInt(options.duration || process.env.DURATION_S || "30", 10);
  const warmupSec = parseInt(options.warmup || process.env.WARMUP_S || "5", 10);
  const repeats = 3;

  console.log("================================================================================");
  console.log("AUTHENTICATED API LOAD BENCHMARK (GET /api/room/:roomId)");
  console.log("================================================================================");
  console.log(`Target Base URL:       ${baseUrl}`);
  console.log(`Connection Sweep:      [${connectionsSweep.join(", ")}] concurrent workers`);
  console.log(`Warmup Duration:       ${warmupSec} seconds`);
  console.log(`Measurement Duration:  ${durationSec} seconds per run`);
  console.log(`Repeats per Config:    ${repeats}`);
  console.log("DISCLOSURE:            Backend connects to MongoDB Atlas over the Internet;");
  console.log("                       latency is dominated by Atlas cloud round-trip, not Express.");
  console.log("DB-less route check:   No authenticated database-free route exists (auth middleware");
  console.log("                       queries User.findById on every protected route).");

  console.log("\nLogging in to obtain JWT cookie...");
  const cookie = await login(baseUrl, env.EMAIL, env.PASSWORD);
  console.log("Authentication successful.");

  let createdRoomId = null;
  const sweepResults = [];

  try {
    console.log("\nSetting up benchmark room via POST /api/room/create...");
    createdRoomId = await createTestRoom(baseUrl, cookie);
    console.log(`Created test room: ${createdRoomId}`);

    for (const c of connectionsSweep) {
      console.log(`\n================================================================================`);
      console.log(`SWEEP CONFIGURATION: CONCURRENT WORKERS = ${c}`);
      console.log(`================================================================================`);

      const runs = [];
      for (let r = 0; r < repeats; r++) {
        const res = await runLoadRun({
          runIndex: r,
          baseUrl,
          cookie,
          roomId: createdRoomId,
          numConnections: c,
          warmupSec,
          durationSec,
        });
        runs.push(res);
        await sleep(1000);
      }

      const validRuns = runs.filter((r) => r.isValid);
      const isConfigValid = validRuns.length === runs.length;

      const p50s = runs.map((r) => r.p50).sort((a, b) => a - b);
      const p95s = runs.map((r) => r.p95).sort((a, b) => a - b);
      const p99s = runs.map((r) => r.p99).sort((a, b) => a - b);
      const rpsList = runs.map((r) => r.rps).sort((a, b) => a - b);

      const medianP50 = percentile(p50s, 50);
      const medianP95 = percentile(p95s, 50);
      const medianP99 = percentile(p99s, 50);
      const medianRps = percentile(rpsList, 50);
      const totalErrors = runs.reduce((acc, r) => acc + r.errorCount, 0);

      sweepResults.push({
        connections: c,
        warmupSec,
        durationSec,
        isConfigValid,
        totalErrors,
        summary: {
          medianP50,
          medianP95,
          medianP99,
          medianRps,
          p50Spread: p50s,
          p95Spread: p95s,
          rpsSpread: rpsList,
        },
        runs,
      });
    }
  } finally {
    if (createdRoomId) {
      console.log(`\nTearing down test room: ${createdRoomId}...`);
      await closeTestRoom(baseUrl, cookie, createdRoomId);
    }
  }

  const snapshot = getEnvironmentSnapshot(baseUrl);
  const fullReport = {
    test: "api-load",
    targetUrl: baseUrl,
    environment: snapshot,
    endpoint: "GET /api/room/:roomId",
    databaseDisclosure: "Local backend talks to MongoDB Atlas over the internet; read latency is dominated by Atlas round-trip.",
    configurations: sweepResults,
  };

  console.log("\n================================================================================");
  console.log("API LOAD BENCHMARK SUMMARY (Median of 3 Runs)");
  console.log("================================================================================");
  console.log("Conns | Valid | Total Errors | Median Req/s | Median p50 | Median p95 | Median p99 | p95 Spread [r1,r2,r3]");
  console.log("---------------------------------------------------------------------------------------------------------");
  for (const c of sweepResults) {
    const s = c.summary;
    console.log(
      `${String(c.connections).padEnd(5)} | ${String(c.isConfigValid ? "YES" : "NO").padEnd(5)} | ` +
      `${String(c.totalErrors).padEnd(12)} | ${String(s.medianRps.toFixed(2)).padEnd(12)} | ` +
      `${String(s.medianP50.toFixed(2) + " ms").padEnd(10)} | ${String(s.medianP95.toFixed(2) + " ms").padEnd(10)} | ` +
      `${String(s.medianP99.toFixed(2) + " ms").padEnd(10)} | [${s.p95Spread.map((v) => v.toFixed(2)).join(", ")}]`
    );
  }

  const savedPath = saveResults("api-load", fullReport);
  console.log(`\nResults written to: ${savedPath}`);

  return fullReport;
}

if (require.main === module) {
  runApiLoad().catch((err) => {
    console.error(`\nFATAL ERROR in API load benchmark: ${err.message}`);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  });
}

module.exports = { runApiLoad };
