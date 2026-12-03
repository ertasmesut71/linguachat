const fs = require("fs");
const path = require("path");

/**
 * The paid plan is called "Plus" everywhere users can see it (the internal
 * PREMIUM_REQUIRED code stays). Plus-only features — chat summary, tone rewrite,
 * document summary / ask / OCR — show a lock to free users; tapping opens the
 * Plus promo and sends no request. Grammar stays free.
 *
 * Client files are ESM/JSX that Jest does not transform here, so the wiring is
 * pinned at source level (same approach as smart-replies-on-demand.test.js).
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|html)$/.test(f)) out.push(p);
  }
  return out;
}

describe("Plan name: Plus", () => {
  test("no client file shows the word 'Premium' (identifiers like requirePremium are fine)", () => {
    const hits = walk(path.join(root, "client/src"))
      .filter((f) => /\bPremium\b/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f));
    expect(hits).toEqual([]);
  });

  test("the server's 403 says Plus and keeps the PREMIUM_REQUIRED code", () => {
    const { requirePremium } = require("../../server/middleware/requirePremium");
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    requirePremium({ user: { subscriptionStatus: "free" } }, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Bu özellik yalnızca Plus üyeler için geçerlidir.", code: "PREMIUM_REQUIRED" });
    expect(next).not.toHaveBeenCalled();
    requirePremium({ user: { subscriptionStatus: "active" } }, res, next);
    expect(next).toHaveBeenCalled();
  });
});

describe("Plus features are locked for free users (source-level)", () => {
  const chatView = read("client/src/components/chat/ChatView.jsx");
  const bubble = read("client/src/components/chat/MessageBubble.jsx");
  const toolbar = read("client/src/components/chat/AiToolbar.jsx");
  const promo = read("client/src/components/PlusPromo.jsx");

  test("useIsPlus is the shared check", () => {
    expect(promo).toMatch(/export function useIsPlus\(\)/);
    expect(promo).toContain('s.user?.subscriptionStatus === "active"');
  });

  test("chat summary: free users get the promo instead of the panel", () => {
    expect(chatView).toContain('onClick={() => (isPlus ? togglePanel("summary") : setShowPlusPromo(true))}');
    expect(chatView).toContain("<Lock size={9}");
    expect(chatView).toContain("{showPlusPromo && <PlusPromo onClose=");
  });

  test("document summary / ask / OCR: the panel never opens for free users", () => {
    const open = chatView.slice(chatView.indexOf("const handleOpenDocChat"), chatView.indexOf("const togglePanel"));
    const guard = open.indexOf("if (!isPlus) { setShowPlusPromo(true); return; }");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(open.indexOf("setDocChatFile("));
    expect(bubble).toContain('const plusLocked = me?.subscriptionStatus !== "active";');
    expect(bubble).toContain("icon={plusLocked ? Lock : Eye}");
    expect(bubble).toContain("icon={plusLocked ? Lock : Sparkles}");
    expect(bubble).toContain("icon={plusLocked ? Lock : FileText}");
  });

  test("tone rewrite: locked before any request; grammar stays free", () => {
    const tone = toolbar.slice(toolbar.indexOf("const handleTone"), toolbar.indexOf("if (disabled ||"));
    const guard = tone.indexOf("if (!isPlus) { setShowPlusPromo(true); return; }");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(tone.indexOf('api.post("/ai/rewrite"'));
    const grammar = toolbar.slice(toolbar.indexOf("const handleGrammar"), toolbar.indexOf("const handleTone"));
    expect(grammar).not.toContain("isPlus");
    expect(toolbar).toContain("isPlus ? <Icon size={11} /> : <Lock size={11} />");
  });
});
