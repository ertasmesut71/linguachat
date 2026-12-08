const fs = require("fs");
const path = require("path");
const vm = require("vm");

/**
 * Chat header on narrow phones (≤430px): name on one line with "…", search and
 * AI summary in the "⋮" menu, the language button shows only the flag, every
 * button at least 44px. Wider screens keep the old header.
 * Checked in the browser at 360, 390 and 430px and on desktop (1280px).
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const css = read("client/src/styles/globals.css");
const view = read("client/src/components/chat/ChatView.jsx");

function narrowBlock() {
  const start = css.indexOf("@media (max-width: 430px)");
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error("unclosed block");
}
const rule = (block, selector) => {
  const i = block.indexOf(`${selector} {`);
  expect(i).toBeGreaterThan(-1);
  return block.slice(i, block.indexOf("}", i));
};

function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}

describe("Mobile chat header (≤430px)", () => {
  test("the name stays on one line and ends with …; the status line too", () => {
    const b = narrowBlock();
    expect(b).toMatch(/\.chat-header-name,\s*\.chat-header-status \{\s*white-space: nowrap;\s*overflow: hidden;\s*text-overflow: ellipsis;/);
    expect(view).toMatch(/<div className="chat-header-info" style=\{\{ flex: 1, minWidth: 0 \}\}>/);
    expect(view).toContain('<div className="chat-header-name"');
    // Only the name block may shrink, so nothing overlaps the buttons.
    expect(rule(b, ".chat-header > :not(.chat-header-info)")).toContain("flex-shrink: 0;");
  });

  test("search and AI summary move into the ⋮ menu; call and attach stay visible", () => {
    const b = narrowBlock();
    expect(rule(b, ".chat-header-secondary")).toContain("display: none !important;");
    expect(rule(b, ".chat-header-more")).toContain("display: block;");
    expect((view.match(/chat-header-secondary/g) || []).length).toBe(2);
    expect(view).toMatch(/className=\{`icon-btn chat-touch-target chat-header-secondary\$\{rightPanel === "search"/);
    expect(view).toMatch(/className=\{`icon-btn chat-touch-target chat-header-secondary\$\{rightPanel === "summary"/);
    // The attach and call buttons carry no class that hides them.
    expect(view).toMatch(/className="icon-btn chat-touch-target" title=\{t\("chat\.attach"\)\}/);
    expect(view).toMatch(/!isSelfChat && <button\s+onClick=\{\(\) => \(!isGroup \? startCall/);
    // The menu offers both moved actions, each at least 44px tall, and closes on tap outside.
    const menu = view.slice(view.indexOf('<div className="chat-header-more"'), view.indexOf("</div>\n        </div>", view.indexOf('<div className="chat-header-more"')));
    expect(menu).toContain('key: "search"');
    expect(menu).toContain('key: "summary"');
    expect(menu).toContain("minHeight: 44");
    expect(menu).toContain('onClick={() => setShowMore(false)} style={{ position: "fixed", inset: 0');
    expect(menu).toContain('aria-label={t("chat.more")}');
  });

  test("the language button shows only the flag and is 44px", () => {
    const b = narrowBlock();
    const lang = rule(b, ".chat-header-lang");
    expect(lang).toContain("min-width: 44px;");
    expect(lang).toContain("min-height: 44px;");
    expect(b).toMatch(/\.chat-header-lang-globe,\s*\.chat-header-lang-label \{\s*display: none;/);
    expect(view).toContain('<Globe size={12} className="chat-header-lang-globe" /> {rl?.flag} <span className="chat-header-lang-label">{rl && t.langName(rl.code)}</span>');
  });

  test("every header button is at least 44px on phones (chat-touch-target)", () => {
    expect(css).toMatch(/\.chat-touch-target \{\s*min-width: var\(--touch-target\);\s*min-height: var\(--touch-target\);/);
    expect(css).toMatch(/--touch-target: 44px/);
    // Header buttons up to the ⋮ menu (its items set minHeight: 44 themselves).
    const header = view.slice(view.indexOf('<div className="chat-header"'), view.indexOf('<div role="menu"'));
    const buttons = header.split("<button").slice(1);
    expect(buttons.length).toBe(7); // back, search, AI, attach, call, saved-messages settings, ⋮
    for (const b of buttons) expect(b).toMatch(/className=\{?[`"][^`"]*chat-touch-target/);
  });

  test("desktop unchanged: ⋮ hidden outside the narrow block, header padding and gap as before", () => {
    const outside = css.replace(narrowBlock(), "");
    expect(outside).toMatch(/\.chat-header-more \{\s*display: none;\s*\}/);
    expect(outside).not.toMatch(/\.chat-header-secondary|\.chat-header-lang-label|\.chat-header-name/);
    expect(view).toContain('<div className="chat-header" style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", background: "var(--bg-secondary)", display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>');
  });

  test("menu label in TR and EN", () => {
    expect(loadDict("tr")["chat.more"]).toBe("Diğer");
    expect(loadDict("en")["chat.more"]).toBe("More");
  });
});
