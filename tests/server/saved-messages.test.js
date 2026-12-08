const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");
const { isSavedMessagesChat } = require("../../server/utils/savedMessages");

/**
 * Saved Messages: empty → not in the chat list, the button opens it.
 * With messages it can be in the list, and "Remove from list" only hides it:
 * the messages stay and the button opens it again. Never disappears.
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const auth = (t) => ({ Authorization: `Bearer ${t}` });

function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}

async function register(app, name) {
  const res = await request(app).post("/api/auth/register")
    .send({ email: `${name}@t.io`, password: "verysecure123", displayName: name, kvkkAccepted: true, termsAccepted: true, ageConfirmed: true });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, id: res.body.data.user.id };
}

describe("Server: Saved Messages in the chat list", () => {
  let app, store, me;
  const list = async () => (await request(app).get("/api/chats").set(auth(me.token))).body.data.chats.map((c) => c.id);
  const openSaved = async () => (await request(app).post("/api/chats/self").set(auth(me.token))).body.data.chat;
  const send = (chatId, content) => request(app).post(`/api/chats/${chatId}/messages`).set(auth(me.token)).send({ content });

  beforeEach(async () => {
    ({ app, store } = buildApp());
    me = await register(app, "saver");
  });

  test("empty: the button opens it, but it is not in the list", async () => {
    const saved = await openSaved();
    expect(saved.id).toBeTruthy();
    expect(await list()).not.toContain(saved.id);
    expect((await openSaved()).id).toBe(saved.id); // same chat every time
  });

  test("with a message it is in the list, with its last message", async () => {
    const saved = await openSaved();
    expect((await send(saved.id, "note to self")).status).toBe(201);
    const chats = (await request(app).get("/api/chats").set(auth(me.token))).body.data.chats;
    const row = chats.find((c) => c.id === saved.id);
    expect(row).toBeTruthy();
    expect(row.lastMessage.content).toBe("note to self");
  });

  test('"Remove from list" only hides it: messages stay, the button opens it again, sending keeps it hidden', async () => {
    const saved = await openSaved();
    await send(saved.id, "keep me");
    expect((await request(app).delete(`/api/chats/${saved.id}/local`).set(auth(me.token))).status).toBe(200);
    expect(await list()).not.toContain(saved.id);

    expect((await openSaved()).id).toBe(saved.id);
    const msgs = await request(app).get(`/api/chats/${saved.id}/messages`).set(auth(me.token));
    expect(msgs.status).toBe(200);
    expect(msgs.body.data.messages.map((m) => m.content)).toContain("keep me");

    await send(saved.id, "another");
    expect(await list()).not.toContain(saved.id);
  });

  test("never disappears: a timer cannot be set, and an old timer is ignored", async () => {
    const saved = await openSaved();
    const r = await request(app).patch(`/api/chats/${saved.id}`).set(auth(me.token)).send({ disappearingTimer: 30 });
    expect(r.status).toBe(400);
    expect((await request(app).patch(`/api/chats/${saved.id}`).set(auth(me.token)).send({ disappearingTimer: null })).status).toBe(200);

    await store.updateChat(saved.id, { disappearingTimer: 30 }); // set before this fix
    const m = await send(saved.id, "forever");
    expect(m.status).toBe(201);
    expect(m.body.data.message.expiresAt).toBeNull();
  });

  test("other chats keep disappearing messages", async () => {
    const other = await register(app, "friend");
    const dm = (await request(app).post("/api/chats/direct").set(auth(me.token)).send({ otherUserId: other.id })).body.data.chat;
    expect((await request(app).patch(`/api/chats/${dm.id}`).set(auth(me.token)).send({ disappearingTimer: 30 })).status).toBe(200);
    const m = await send(dm.id, "bye soon");
    expect(m.body.data.message.expiresAt).toBeTruthy();
    expect(await list()).toContain(dm.id); // an empty-looking DM is unaffected by the filter
  });

  test("isSavedMessagesChat: only the creator's own direct chat named Saved Messages", () => {
    const base = { type: "direct", name: "Saved Messages", createdBy: "u1" };
    expect(isSavedMessagesChat(base)).toBe(true);
    expect(isSavedMessagesChat({ ...base, members: [{ userId: "u1" }] })).toBe(true);
    expect(isSavedMessagesChat({ ...base, members: [{ userId: "u1" }, { userId: "u2" }] })).toBe(false);
    expect(isSavedMessagesChat({ ...base, type: "group" })).toBe(false);
    expect(isSavedMessagesChat({ type: "direct", name: null, createdBy: "u1" })).toBe(false);
    expect(isSavedMessagesChat(null)).toBe(false);
  });
});

describe("Client: Saved Messages", () => {
  function loadChatStore() {
    const src = read("client/src/store/chatStore.js")
      .replace(/^import .*$/gm, "")
      .replace(/^export (const|function|let)/gm, "$1");
    const calls = [];
    const savedChat = { id: "saved-1", type: "direct", name: "Saved Messages", members: [{ userId: "me" }] };
    const api = { post: async (url) => { calls.push(["post", url]); return { data: { chat: savedChat } }; }, get: async (url) => { calls.push(["get", url]); return { data: { messages: [], settings: {} } }; } };
    const create = (fn) => { let state; const set = (p) => { state = { ...state, ...(typeof p === "function" ? p(state) : p) }; }; state = fn(set, () => state); return { getState: () => state }; };
    const socket = { openChat: () => {}, on: () => {} };
    const store = vm.runInNewContext(`${src}\n;useChatStore`, {
      create, api, socket, t: (k) => k, useAuthStore: { getState: () => ({ user: { id: "me" } }) },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      setTimeout, clearTimeout, setInterval, clearInterval, console, Date, Promise, Set, Map, Object, Array, JSON,
    });
    return { store, calls, savedChat };
  }

  test("the button opens Saved Messages without adding it to the list", async () => {
    const { store, savedChat } = loadChatStore();
    await store.getState().openSavedMessages();
    const s = store.getState();
    expect(s.chats).toEqual([]);
    expect(s.activeChatId).toBe(savedChat.id);
    expect(s.getActiveChat()).toEqual(savedChat);
  });

  test("the first message sent there refreshes the list (the server decides whether it shows)", () => {
    const src = read("client/src/store/chatStore.js");
    const handler = src.slice(src.indexOf('socket.on("message:sent"'), src.indexOf('socket.on("message:status"'));
    expect(handler).toMatch(/get\(\)\.savedChat\?\.id === message\.chatId && !get\(\)\.chats\.some\(\(c\) => c\.id === message\.chatId\)\) get\(\)\.fetchChats\(\)/);
  });

  test("icon: initials use whole characters, so 📌 is not cut into �", () => {
    const src = read("client/src/lib/constants.js");
    const fnSrc = src.slice(src.indexOf("export function getInitials"), src.indexOf("}", src.indexOf("return (first(")) + 1).replace("export ", "");
    const getInitials = vm.runInNewContext(`${fnSrc}\n;getInitials`, { Array });
    expect(getInitials("📌")).toBe("📌");
    expect(getInitials("😀 Ayşe Kaya")).toBe("😀K");
    expect(getInitials("Elif Yılmaz")).toBe("EY");
    expect(getInitials("")).toBe("?");
    // The list shows the same pin tile as the chat header, not an avatar made from "📌".
    const list = read("client/src/components/chat/ChatList.jsx");
    expect(list).not.toMatch(/displayName: "📌"/);
    expect(list).toMatch(/isSelfChat \? \(\s*<div aria-hidden="true"[^>]*>📌<\/div>/);
  });

  test("chat header: no call button and no translation language in Saved Messages; a settings button instead", () => {
    const view = read("client/src/components/chat/ChatView.jsx");
    expect(view).toMatch(/\{!isSelfChat && <button\s+onClick=\{\(\) => \(!isGroup \? startCall\(chat\.id\)/);
    expect(view).toMatch(/\{isSelfChat \? <button onClick=\{\(\) => togglePanel\("settings"\)\}[^>]*><Settings size=\{15\} \/><\/button> : <div className="chat-header-lang" onClick=\{\(\) => togglePanel\("settings"\)\}/);
  });

  test("settings: translation language, auto-translate, bilingual view and disappearing messages hidden; remove says 'Remove from list'", () => {
    const s = read("client/src/components/chat/ChatSettings.jsx");
    const hidden = s.slice(s.indexOf("{!isSelfChat && <>"), s.indexOf("</>}"));
    expect(hidden).toContain('t("settings.receiveIn")');
    expect(hidden).toContain('t("settings.autoTranslate")');
    expect(hidden).toContain('t("settings.bilingual")');
    expect(s).toMatch(/\{!isSelfChat && <div style=\{\{ marginTop: 16,[^\n]*\n[^\n]*\n\s*<Timer size=\{13\} \/> \{t\("settings\.disappearing"\)\}/);
    expect(s).toContain('t(isSelfChat ? "settings.removeFromList" : "settings.deleteChat")');
    expect(s).toContain('t(isSelfChat ? "settings.confirmRemoveSaved" : "settings.confirmRemove")');
    const tr = loadDict("tr"), en = loadDict("en");
    expect(tr["settings.removeFromList"]).toBe("Listeden kaldır");
    expect(en["settings.removeFromList"]).toBe("Remove from list");
    expect(tr["settings.confirmRemoveSaved"]).toMatch(/silinmez/);
    expect(en["settings.confirmRemoveSaved"]).toMatch(/not deleted/);
  });
});
