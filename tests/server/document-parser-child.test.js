const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * PDF and spreadsheet parsing run in a short-lived child process with a time
 * limit, a heap limit and at most 2 at once: results are the same as before,
 * a parser that never finishes is killed without blocking the server's event
 * loop, and a parser that eats memory dies on its own heap limit.
 */
const POOL = "../../server/modules/ai/documentParserPool";

// Smallest valid PDF with one line of text (xref offsets computed below).
function tinyPdf(text) {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 20 50 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function xlsxBuffer(rows) {
  const XLSX = require("xlsx");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

function tempScript(name, code) {
  const file = path.join(os.tmpdir(), `interlisan-${name}-${process.pid}-${Date.now()}.js`);
  fs.writeFileSync(file, code);
  return file;
}

describe("Document parsing in a child process", () => {
  let pool, documentsService;
  beforeEach(() => {
    jest.resetModules();
    pool = require(POOL);
    documentsService = require("../../server/modules/ai/documents.service");
  });

  test("spreadsheet result is identical to parsing in-process", async () => {
    const buf = xlsxBuffer([["a", "b"], [1, 2]]);
    const viaChild = await documentsService.extract(buf, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "t.xlsx");
    const direct = await require("../../server/modules/ai/documentParsers").extractXlsx(buf);
    expect(viaChild).toEqual(direct);
  });

  test("PDF text is extracted (native canvas module loads safely in the child)", async () => {
    const r = await documentsService.extract(tinyPdf("Merhaba Interlisan"), "application/pdf", "t.pdf");
    expect(r.kind).toBe("pdf");
    expect(r.text).toContain("Merhaba Interlisan");
  });

  test("PDF, spreadsheet, PDF, PDF in a row — the sequence that crashed worker threads", async () => {
    const pdf = tinyPdf("abc");
    const xls = xlsxBuffer([["x"]]);
    for (const [kind, buf] of [["pdf", pdf], ["xlsx", xls], ["pdf", pdf], ["pdf", pdf]]) {
      expect((await pool.runParser(kind, buf)).kind).toBe(kind);
    }
  });

  test("a corrupt PDF is a clean extraction error", async () => {
    await expect(documentsService.extract(Buffer.from("%PDF-1.4 garbage"), "application/pdf", "x.pdf"))
      .rejects.toThrow(/PDF extraction failed/);
  });

  test("timeout → child killed, error says extraction failed", async () => {
    await expect(pool.runParser("xlsx", xlsxBuffer([["x"]]), { timeoutMs: 1 }))
      .rejects.toThrow(/XLSX extraction failed: timed out after 1 ms/);
    expect(pool._stats()).toMatchObject({ active: 0, waiting: 0 });
  });

  test("a parser stuck in an endless loop is killed and does not block the event loop", async () => {
    const spin = tempScript("spin", "process.once('message', () => { for (;;) {} });\n");
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    try {
      const started = Date.now();
      await expect(pool._runInChild("pdf", Buffer.from("x"), 500, spin)).rejects.toThrow(/timed out after 500 ms/);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(ticks).toBeGreaterThan(5); // main thread kept running while the child spun
    } finally {
      clearInterval(timer);
      fs.unlinkSync(spin);
    }
  });

  test("a parser that eats memory dies on its heap limit", async () => {
    process.env.DOC_PARSE_MAX_MB = "48";
    jest.resetModules();
    const small = require(POOL);
    delete process.env.DOC_PARSE_MAX_MB;
    expect(small._stats().MAX_HEAP_MB).toBe(48);
    const hog = tempScript("hog", "process.once('message', () => { const a = []; for (;;) a.push(new Array(1e6).fill(7)); });\n");
    try {
      await expect(small._runInChild("xlsx", Buffer.from("x"), 15000, hog)).rejects.toThrow(/XLSX extraction failed: parser exited/);
    } finally {
      fs.unlinkSync(hog);
    }
  });

  test("at most 2 parses run at once; the rest wait their turn", async () => {
    const buf = xlsxBuffer([["q"], [1]]);
    const { MAX_CONCURRENT } = pool._stats();
    expect(MAX_CONCURRENT).toBe(2);
    const jobs = Array.from({ length: MAX_CONCURRENT + 1 }, () => pool.runParser("xlsx", buf));
    expect(pool._stats()).toMatchObject({ active: MAX_CONCURRENT, waiting: 1 });
    const results = await Promise.all(jobs);
    expect(results.every((r) => r.kind === "xlsx")).toBe(true);
    expect(pool._stats()).toMatchObject({ active: 0, waiting: 0 });
  });
});
