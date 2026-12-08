const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");
const { pushLang, pushText, TEXTS } = require("../../server/utils/pushText");
const { mediaPreviewText } = require("../../server/utils/messagePreview");

/**
 * 6b(f) — group system messages carry metadata.event { key, vars } so the client
 * shows them in the interface language (old ones keep their stored content), and
 * push texts follow the recipient's interface language.
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}
const tr = loadDict("tr");
const en = loadDict("en");
const auth = (t) => ({ Authorization: `Bearer ${t}` });

async function register(app, body) {
  const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, password: "verysecure123", primaryLang: "en", ...body });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user };
}

describe("Group system messages: metadata.event", () => {
  test("create, add, remove and leave store an event key with names; content stays as fallback", async () => {
    const { app, store } = buildApp();
    const a = await register(app, { email: "sa@t.io", displayName: "Ayşe" });
    const b = await register(app, { email: "sb@t.io", displayName: "Burak" });
    const c = await register(app, { email: "sc@t.io", displayName: "Cem" });

    const g = (await request(app).post("/api/chats/group").set(auth(a.token)).send({ name: "Proje", memberIds: [b.user.id] })).body.data.chat;
    expect((await request(app).post(`/api/chats/${g.id}/members`).set(auth(a.token)).send({ userId: c.user.id })).status).toBeLessThan(300);
    expect((await request(app).delete(`/api/chats/${g.id}/members/${c.user.id}`).set(auth(a.token))).status).toBeLessThan(300);
    expect((await request(app).delete(`/api/chats/${g.id}/members/${b.user.id}`).set(auth(b.token))).status).toBeLessThan(300);

    const system = [...store._raw.messages.values()].filter((m) => m.chatId === g.id && m.type === "system");
    const events = system.map((m) => m.metadata?.event);
    expect(events).toEqual([
      { key: "groupCreated", vars: { name: "Ayşe", group: "Proje" } },
      { key: "memberAdded", vars: { name: "Ayşe", target: "Cem" } },
      { key: "memberRemoved", vars: { name: "Ayşe", target: "Cem" } },
      { key: "memberLeft", vars: { name: "Burak" } },
    ]);
    expect(system[0].content).toBe('Ayşe created the group "Proje"');
  });

  test("every event key has TR and EN text using only its vars", () => {
    for (const [key, vars] of [["groupCreated", ["name", "group"]], ["memberAdded", ["name", "target"]], ["memberRemoved", ["name", "target"]], ["memberLeft", ["name"]]]) {
      for (const dict of [tr, en]) {
        const text = dict[`system.${key}`];
        expect(typeof text).toBe("string");
        const used = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        expect(used).toEqual([...vars].sort());
      }
    }
    expect(en["system.memberLeft"]).toBe("{name} left the group");
    expect(tr["system.memberLeft"]).toBe("{name} gruptan ayrıldı");
  });

  test("client: bubble and chat list render system lines through systemText (old records: content)", () => {
    const lib = read("client/src/lib/callText.js");
    expect(lib).toMatch(/export function systemText\(message\)/);
    expect(lib).toMatch(/hasKey\(`system\.\$\{ev\.key\}`\)/);
    expect(lib).toMatch(/return message\?\.content \|\| ""/);
    expect(read("client/src/components/chat/MessageBubble.jsx")).toMatch(/\{systemText\(message\)\}/);
    expect(read("client/src/components/chat/ChatList.jsx")).toMatch(/lastMsg\.type === "system"\) \{\s*preview = systemText\(lastMsg\)/);
  });
});

describe("Push texts in the recipient's interface language", () => {
  test("saved ui_lang wins; without it Turkish primaryLang → tr, anything else → en", () => {
    expect(pushLang({ uiLang: "en", primaryLang: "tr" })).toBe("en");
    expect(pushLang({ uiLang: "tr", primaryLang: "de" })).toBe("tr");
    expect(pushLang({ uiLang: null, primaryLang: "tr" })).toBe("tr");
    expect(pushLang({ uiLang: null, primaryLang: "de" })).toBe("en");
    expect(pushLang(null)).toBe("en");
  });

  test("TR and EN have the same keys; texts", () => {
    expect(Object.keys(TEXTS.en).sort()).toEqual(Object.keys(TEXTS.tr).sort());
    expect(pushText("tr", "missedCall")).toBe("📞 Cevapsız arama");
    expect(pushText("en", "missedCall")).toBe("📞 Missed call");
    expect(pushText("en", "incomingCall")).toBe("📞 Incoming call");
    expect(pushText("tr", "voice")).toBe("🎤 Sesli mesaj");
    expect(pushText("en", "voice")).toBe("🎤 Voice message");
    expect(mediaPreviewText("image", "x.jpg", "en")).toBe("📷 Photo");
    expect(mediaPreviewText("file", "Rapor.pdf", "en")).toBe("📎 File: Rapor.pdf");
    expect(mediaPreviewText("file", "Rapor.pdf")).toBe("📎 Dosya: Rapor.pdf");
    expect(mediaPreviewText("text", "x")).toBeNull();
  });

  test("call and voice pushes use the text keys, not fixed strings", () => {
    const calls = read("server/modules/calls/callManager.js");
    expect(calls).toMatch(/sendPush\(callee\.userId, chatId, "incomingCall"/);
    expect(calls.match(/chatId, "missedCall", /g)).toHaveLength(2);
    expect(calls).not.toMatch(/sendPush\([^)]*"📞/);
    expect(calls).toMatch(/title: pushText\(pushLang\(user\), textKey\)/);
    const ws = read("server/ws/socketServer.js");
    expect(ws).toMatch(/body: pushText\(lang, "voice"\)/);
    expect(ws).not.toMatch(/"🎤 Voice message"|"New message"|"Voice message"/);
  });
});
