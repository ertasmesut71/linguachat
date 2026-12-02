// Child process: parse one uploaded document and send the result back over IPC,
// then exit. Started by documentParserPool.js. Running in its own process (not a
// worker thread) keeps native modules loaded by pdf-parse (@napi-rs/canvas)
// safe, and lets the pool kill a stuck parse outright.
const { extractPdf, extractXlsx } = require("./documentParsers");

const PARSERS = { pdf: extractPdf, xlsx: extractXlsx };

process.once("message", async (job) => {
  let reply;
  try {
    const parse = PARSERS[job && job.kind];
    if (!parse) throw new Error(`Unknown document parser: ${job && job.kind}`);
    const bytes = job.bytes;
    const result = await parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    reply = { ok: true, result };
  } catch (err) {
    reply = { ok: false, message: (err && err.message) || String(err) };
  }
  process.send(reply, () => process.exit(0));
});
