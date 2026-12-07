const fs = require("fs");
const path = require("path");

/**
 * Build setup (Render / Docker):
 *  - the production stage copies schema.prisma before `npm ci --omit=dev`, so the
 *    root postinstall (`prisma generate`) finds it ("Could not load --schema" fix)
 *  - npm 11 allowScripts: the install scripts we need are approved by name
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

describe("Docker production stage", () => {
  test("schema.prisma is copied before npm ci --omit=dev", () => {
    const docker = read("Dockerfile");
    const runner = docker.slice(docker.indexOf("AS runner"));
    const schema = runner.indexOf("COPY server/db/prisma/schema.prisma ./server/db/prisma/");
    const ci = runner.indexOf("RUN npm ci --omit=dev");
    expect(schema).toBeGreaterThan(-1);
    expect(ci).toBeGreaterThan(schema);
  });
});

describe("npm allowScripts", () => {
  test("root approves the Prisma install scripts by name (no version pin)", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.allowScripts).toEqual({ "@prisma/client": true, "@prisma/engines": true, prisma: true });
    expect(pkg.scripts.postinstall).toMatch(/prisma generate --schema=server\/db\/prisma\/schema\.prisma/);
  });

  test("client approves esbuild (used by vite)", () => {
    const pkg = JSON.parse(read("client/package.json"));
    expect(pkg.allowScripts).toEqual({ esbuild: true });
  });
});
