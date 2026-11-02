const path = require("path");
const fs = require("fs");
const os = require("os");
const { execSync } = require("child_process");
const dotenv = require("dotenv");

function loadEnv() {
  const envPath = path.resolve(__dirname, "..", ".env");
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
  return {
    BASE_URL: process.env.BASE_URL || process.env.SERVER_URL || "http://localhost:4000",
    EMAIL: process.env.EMAIL,
    PASSWORD: process.env.PASSWORD,
    COOKIE_HEADER: process.env.COOKIE_HEADER,
  };
}

async function login(baseUrl, email, password) {
  if (!email || !password) {
    if (process.env.COOKIE_HEADER) {
      const cookie = process.env.COOKIE_HEADER.trim();
      const match = cookie.match(/(?:^|;\s*)(jwt=[^;]+)/);
      if (match) {
        return match[1];
      }
      return cookie;
    }
    throw new Error(
      "Login credentials missing: EMAIL and PASSWORD must be provided in Performance-tests/.env or environment variables."
    );
  }

  const loginUrl = `${baseUrl.replace(/\/+$/, "")}/api/user/login`;
  let res;
  try {
    res = await fetch(loginUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (err) {
    throw new Error(`Login request to ${loginUrl} failed: ${err.message}`);
  }

  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(
      `Login failed with status ${res.status} (${res.statusText}): ${bodyText}`
    );
  }

  let rawCookies = [];
  if (typeof res.headers.getSetCookie === "function") {
    rawCookies = res.headers.getSetCookie();
  } else {
    const sc = res.headers.get("set-cookie");
    if (sc) rawCookies = [sc];
  }

  let jwtCookie = null;
  for (const c of rawCookies) {
    const match = c.match(/(?:^|;\s*)(jwt=[^;]+)/);
    if (match) {
      jwtCookie = match[1];
      break;
    }
  }

  if (!jwtCookie) {
    throw new Error(
      `Login succeeded (status 200) but no 'jwt' cookie was set in response headers. Response: ${bodyText}`
    );
  }

  return jwtCookie;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mulberry32(a) {
  let s = (a >>> 0);
  return function () {
    let t = (s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, p) {
  if (!sorted || sorted.length === 0) return 0;
  if (p <= 0) return sorted[0];
  if (p >= 100) return sorted[sorted.length - 1];
  // Nearest-rank method: n = ceil(p / 100 * N)
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.max(0, Math.min(sorted.length - 1, rank - 1));
  return sorted[index];
}

function getEnvironmentSnapshot(baseUrl) {
  let gitCommit = "n/a";
  try {
    const projectDir = path.resolve(__dirname, "..", "..", "Real-time-CodeCollab-main");
    gitCommit = execSync("git rev-parse HEAD", {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    }).trim();
  } catch {
    gitCommit = "n/a";
  }

  const cpus = os.cpus();
  const cpuModel = cpus && cpus[0] ? cpus[0].model.trim() : "unknown";
  const cpuCount = cpus ? cpus.length : 0;
  const totalRamGB = Number((os.totalmem() / 1024 ** 3).toFixed(2));

  return {
    date: new Date().toISOString(),
    nodeVersion: process.version,
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    cpuModel,
    cpuCount,
    totalRamGB,
    gitCommit,
    baseUrl: baseUrl || "http://localhost:4000",
    serverMode: "local, NODE_ENV=development (assumed)",
  };
}

function saveResults(name, data) {
  const resultsDir = path.resolve(__dirname, "..", "results");
  if (!fs.existsSync(resultsDir)) {
    fs.mkdirSync(resultsDir, { recursive: true });
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `${name}-${timestamp}.json`;
  const filePath = path.join(resultsDir, filename);

  // Clean data of any sensitive fields if accidentally present
  const sanitized = JSON.parse(
    JSON.stringify(data, (key, value) => {
      if (/password|token|cookie|secret/i.test(key) && typeof value === "string") {
        return "[REDACTED]";
      }
      return value;
    })
  );

  fs.writeFileSync(filePath, JSON.stringify(sanitized, null, 2), "utf8");
  return filePath;
}

module.exports = {
  loadEnv,
  login,
  sleep,
  mulberry32,
  percentile,
  getEnvironmentSnapshot,
  saveResults,
};
