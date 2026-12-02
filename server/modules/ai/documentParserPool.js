const path = require("path");
const { fork } = require("child_process");

/**
 * Run PDF / spreadsheet parsing in a short-lived child process with a time
 * limit and a heap limit, so a malicious or pathological file can never block
 * or crash the server. On timeout the process is killed and the call fails like
 * any other extraction error ("... extraction failed: ..." → 400 in ai.controller).
 *
 * A child process (not a worker thread): pdf-parse loads the native
 * @napi-rs/canvas module, and terminating a worker thread that loaded it
 * crashes the whole Node process (seen on Windows and on the Linux image).
 *
 * Env overrides: DOC_PARSE_TIMEOUT_MS (default 20000), DOC_PARSE_MAX_MB
 * (child heap limit, default 512), DOC_PARSE_CONCURRENCY (default 2).
 */
const CHILD_FILE = path.join(__dirname, "documentParser.child.js");
const LABEL = { pdf: "PDF", xlsx: "XLSX" };

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const DEFAULT_TIMEOUT_MS = num(process.env.DOC_PARSE_TIMEOUT_MS, 20_000);
const MAX_HEAP_MB = num(process.env.DOC_PARSE_MAX_MB, 512);
const MAX_CONCURRENT = num(process.env.DOC_PARSE_CONCURRENCY, 2);

let active = 0;
const waiting = [];

function acquire() {
  if (active < MAX_CONCURRENT) { active++; return Promise.resolve(); }
  return new Promise((resolve) => waiting.push(resolve));
}
function release() {
  const next = waiting.shift();
  if (next) next(); else active--;
}

function runInChild(kind, buffer, timeoutMs, childFile = CHILD_FILE) {
  const label = LABEL[kind] || "Document";
  return new Promise((resolve, reject) => {
    const child = fork(childFile, [], {
      execArgv: [`--max-old-space-size=${MAX_HEAP_MB}`],
      serialization: "advanced",              // Buffers/Uint8Arrays cross IPC as binary
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`${label} extraction failed: timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );
    child.once("message", (m) => (m && m.ok ? finish(resolve, m.result) : finish(reject, new Error(m?.message || `${label} extraction failed`))));
    child.once("error", (err) => finish(reject, new Error(`${label} extraction failed: ${err.message}`)));
    child.once("exit", (code, signal) => finish(reject, new Error(`${label} extraction failed: parser exited (${signal || code})`)));
    child.send({ kind, bytes: new Uint8Array(buffer) }, (err) => {
      if (err) finish(reject, new Error(`${label} extraction failed: ${err.message}`));
    });
  });
}

/** Parse `buffer` as `kind` ("pdf" | "xlsx") in a child process; at most MAX_CONCURRENT at once. */
async function runParser(kind, buffer, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  await acquire();
  try {
    return await runInChild(kind, buffer, timeoutMs);
  } finally {
    release();
  }
}

module.exports = {
  runParser,
  // test helpers
  _runInChild: runInChild,
  _stats: () => ({ active, waiting: waiting.length, MAX_CONCURRENT, MAX_HEAP_MB }),
};
