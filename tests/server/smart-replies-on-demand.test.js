const fs = require("fs");
const path = require("path");

/**
 * Smart replies are made only when the user taps "Yanıt öner" (cost):
 * never on chat open, on an incoming message or after sending. Free users
 * see the button locked; tapping it opens the Plus promo and sends no request.
 *
 * The client is ESM/JSX that Jest does not transform here, so these pin the
 * wiring at source level (same approach as lc25-realtime-delete.test.js).
 */
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../client/src", p), "utf8");

describe("Smart replies only on request (source-level)", () => {
  const store = read("store/chatStore.js");
  const input = read("components/chat/MessageInput.jsx");
  const chips = read("components/chat/SmartReplies.jsx");

  test("chatStore never fetches suggestions by itself", () => {
    // The only occurrence is the action's own definition.
    expect(store.match(/fetchSmartReplies/g)).toHaveLength(1);
    expect(store).toMatch(/fetchSmartReplies: async \(chatId\) =>/);
  });

  test("an incoming message clears old suggestions instead of fetching new ones", () => {
    const handler = store.slice(store.indexOf('socket.on("message:new"'), store.indexOf('socket.on("chat:updated"'));
    expect(handler).toContain("set({ smartReplies: [] })");
    expect(handler).not.toContain("fetchSmartReplies");
  });

  test("opening a chat clears suggestions", () => {
    const open = store.slice(store.indexOf("openDirectChat:"), store.indexOf("setActiveChat:"));
    expect(open).toContain("smartReplies: []");
    const setActive = store.slice(store.indexOf("setActiveChat:"), store.indexOf("// ═══ MESSAGES ═══"));
    expect(setActive).toContain("smartReplies: []");
  });

  test("the store action sends no request for a free user", () => {
    const action = store.slice(store.indexOf("fetchSmartReplies: async"), store.indexOf("// ═══ MESSAGE ACTIONS ═══"));
    const guard = action.indexOf('subscriptionStatus !== "active") return;');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(action.indexOf("api.get("));
  });

  test("MessageInput calls it only from the button handler; free users get the promo", () => {
    expect(input.match(/fetchSmartReplies\(/g)).toHaveLength(1);
    const handler = input.slice(input.indexOf("const handleRequestReplies"), input.indexOf("const handleSend"));
    expect(handler).toContain("if (!isPlus) { setShowPlusPromo(true); return; }");
    expect(handler).toContain("fetchSmartReplies(activeChatId)");
    expect(input).not.toMatch(/setTimeout\([^)]*fetchSmartReplies/);
    expect(input).toContain("<PlusPromo onClose=");
  });

  test("the button shows a lock for free users and is labelled 'Yanıt öner'", () => {
    // Label from the TR/EN dictionaries (i18n).
    expect(chips).toContain('t("smart.request")');
    expect(read("i18n/tr.js")).toContain('"smart.request": "Yanıt öner"');
    expect(chips).toMatch(/locked \? <Lock/);
    expect(chips).toContain("onClick={onRequest}");
  });

  test("the promo names the plan Plus and links to the pricing page", () => {
    const promo = read("components/PlusPromo.jsx");
    expect(promo).toContain("Interlisan Plus");
    expect(promo).toContain('navigate("/pricing")');
    expect(promo).not.toMatch(/Premium/);
    expect(promo).not.toMatch(/api\./); // no request from the promo
  });
});
