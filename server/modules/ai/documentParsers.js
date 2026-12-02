/**
 * PDF and spreadsheet text extraction. Runs inside a child process
 * (documentParser.child.js) — never call these directly from request code;
 * use runParser() in documentParserPool.js, which enforces a time limit.
 */
let _pdfParseMod = null;
let _xlsxMod = null;

function pdfParser() {
  if (!_pdfParseMod) _pdfParseMod = require("pdf-parse");
  return _pdfParseMod;
}
function xlsx() {
  if (!_xlsxMod) _xlsxMod = require("xlsx");
  return _xlsxMod;
}

async function extractPdf(buffer) {
  try {
    const { PDFParse } = pdfParser();
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    const result = await parser.getText();
    const text = (result?.text || "").trim();
    const pages = result?.pages?.length || result?.total || null;
    return { text, pages, kind: "pdf" };
  } catch (err) {
    throw new Error(`PDF extraction failed: ${err.message}`);
  }
}

async function extractXlsx(buffer) {
  try {
    const XLSX = xlsx();
    const wb = XLSX.read(buffer, { type: "buffer" });
    const parts = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet);
      parts.push(`=== Sheet: ${sheetName} ===\n${csv}`);
    }
    return { text: parts.join("\n\n").trim(), sheets: wb.SheetNames, kind: "xlsx" };
  } catch (err) {
    throw new Error(`XLSX extraction failed: ${err.message}`);
  }
}

module.exports = { extractPdf, extractXlsx };
