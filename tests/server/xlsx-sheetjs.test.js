const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/**
 * Spreadsheets are parsed with SheetJS 0.20.3, vendored from cdn.sheetjs.com
 * (npm's "xlsx" stops at 0.18.5, which has a prototype-pollution and a ReDoS
 * advisory). Both .xlsx and legacy .xls still work, Turkish text included,
 * and the Docker image installs the same vendored file.
 */
const ROOT = path.resolve(__dirname, "../..");
const TGZ = "vendor/xlsx-0.20.3.tgz";

describe("SheetJS 0.20.3 (vendored)", () => {
  test("package.json and the lock file point at the vendored tarball", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.dependencies.xlsx).toBe(`file:${TGZ}`);
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
    const entry = lock.packages["node_modules/xlsx"];
    expect(entry.version).toBe("0.20.3");
    const sri = "sha512-" + crypto.createHash("sha512").update(fs.readFileSync(path.join(ROOT, TGZ))).digest("base64");
    expect(entry.integrity).toBe(sri);
  });

  test("installed version is past both advisories (< 0.19.3, < 0.20.2)", () => {
    expect(require("xlsx").version).toBe("0.20.3");
  });

  test("Dockerfile copies vendor/ before every npm ci of the root package", () => {
    const lines = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8").split(/\r?\n/);
    const rootCi = lines.map((l, i) => [l.trim(), i]).filter(([l]) => /^RUN npm ci( --omit=dev)?$/.test(l));
    expect(rootCi.length).toBe(2);
    for (const [, i] of rootCi) {
      const before = lines.slice(0, i).reverse();
      const vendorAt = before.findIndex((l) => l.trim() === "COPY vendor/ ./vendor/");
      const fromAt = before.findIndex((l) => /^FROM /.test(l.trim()));
      expect(vendorAt).toBeGreaterThanOrEqual(0);
      expect(vendorAt).toBeLessThan(fromAt);          // same build stage
    }
  });

  describe("extraction through documents.service", () => {
    let documentsService, XLSX;
    beforeEach(() => {
      jest.resetModules();
      documentsService = require("../../server/modules/ai/documents.service");
      XLSX = require("xlsx");
    });

    function workbook() {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Ad", "Şehir", "Yaş"], ["Ayşe Gül", "İzmir", 30], ["Çağrı", "Muğla", 41]]), "Kişiler");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Ürün", "Fiyat"], ["Çay", 12.5]]), "Satış");
      return wb;
    }

    test(".xlsx with Turkish text and two sheets", async () => {
      const buf = XLSX.write(workbook(), { type: "buffer", bookType: "xlsx" });
      const r = await documentsService.extract(buf, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "rapor.xlsx");
      expect(r.kind).toBe("xlsx");
      expect(r.sheets).toEqual(["Kişiler", "Satış"]);
      expect(r.text).toContain("Ayşe Gül,İzmir,30");
      expect(r.text).toContain("=== Sheet: Satış ===\nÜrün,Fiyat\nÇay,12.5");
    });

    test("legacy .xls (BIFF8) still works", async () => {
      const buf = XLSX.write(workbook(), { type: "buffer", bookType: "biff8" });
      const r = await documentsService.extract(buf, "application/vnd.ms-excel", "eski.xls");
      expect(r.sheets).toEqual(["Kişiler", "Satış"]);
      expect(r.text).toContain("Çağrı,Muğla,41");
    });

    test("a corrupt spreadsheet is a clean extraction error", async () => {
      await expect(documentsService.extract(Buffer.from("PK\u0003\u0004 not really a zip"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "bozuk.xlsx"))
        .rejects.toThrow(/extraction failed/);
    });
  });
});
