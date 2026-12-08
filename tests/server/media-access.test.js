const path = require("path");
const request = require("supertest");
const { buildApp, createMemoryStore } = require("../helpers/buildApp");

/**
 * Media, document and voice-audio access is limited to the members of the chat
 * the file was sent in. Avatars stay readable by any signed-in user. Before a
 * file is sent only its uploader can read it; once every message carrying it is
 * deleted for everyone, nobody can.
 */

async function register(app, suffix) {
  const r = await request(app).post("/api/auth/register")
    .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `ma${suffix}@t.io`, password: "Pass1234!", displayName: `MA${suffix}` });
  if (r.status !== 201) throw new Error(`register failed: ${r.status}`);
  return { token: r.body.data.accessToken, userId: r.body.data.user.id };
}

describe("Media access control (HTTP)", () => {
  let app, store, alice, bob, eve, chat;
  const auth = (u) => ({ Authorization: `Bearer ${u.token}` });
  const get = (u, url) => request(app).get(url).set(auth(u));

  async function upload(u, { text = "hello document", name = "notes.txt", mime = "text/plain" } = {}) {
    const r = await request(app).post("/api/media/upload").set(auth(u))
      .send({ data: Buffer.from(text).toString("base64"), originalName: name, mimeType: mime });
    expect(r.status).toBe(201);
    return r.body.data;
  }
  async function sendFile(u, file, chatId = chat.id) {
    return request(app).post(`/api/chats/${chatId}/messages`).set(auth(u))
      .send({ content: file.originalName, type: "file", metadata: { url: file.url, fileId: file.fileId, originalName: file.originalName, mimeType: file.mimeType } });
  }

  beforeEach(async () => {
    ({ app, store } = buildApp());
    alice = await register(app, "a");
    bob = await register(app, "b");
    eve = await register(app, "e");
    for (const u of [alice, bob, eve]) await store.updateUser(u.userId, { subscriptionStatus: "active" });
    const c = await request(app).post("/api/chats/direct").set(auth(alice)).send({ otherUserId: bob.userId });
    chat = c.body.data.chat;
  });

  test("before sending: only the uploader can read it", async () => {
    const f = await upload(alice);
    expect((await get(alice, f.url)).status).toBe(200);
    expect((await get(bob, f.url)).status).toBe(403);
    expect((await get(eve, f.url)).status).toBe(403);
  });

  test("after sending: chat members can read, others get 403 (serve, download, AI)", async () => {
    const f = await upload(alice);
    expect((await sendFile(alice, f)).status).toBe(201);

    expect((await get(bob, f.url)).status).toBe(200);
    expect((await get(bob, `${f.url}/download`)).status).toBe(200);
    expect((await get(alice, f.url)).status).toBe(200);

    expect((await get(eve, f.url)).status).toBe(403);
    expect((await get(eve, `${f.url}/download`)).status).toBe(403);
    const ai = await request(app).post(`/api/ai/files/${f.fileId}/summarize`).set(auth(eve)).send({});
    expect(ai.status).toBe(403);
    const ask = await request(app).post(`/api/ai/files/${f.fileId}/ask`).set(auth(eve)).send({ question: "what?" });
    expect(ask.status).toBe(403);
    const okAi = await request(app).post(`/api/ai/files/${f.fileId}/summarize`).set(auth(bob)).send({});
    expect(okAi.status).toBe(200);
  });

  test("image thumbnail follows the original's access", async () => {
    const sharp = require("sharp");
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#f00" } }).png().toBuffer();
    const r = await request(app).post("/api/media/upload").set(auth(alice))
      .send({ data: png.toString("base64"), originalName: "p.png", mimeType: "image/png" });
    const f = r.body.data;
    await request(app).post(`/api/chats/${chat.id}/messages`).set(auth(alice))
      .send({ content: "p.png", type: "image", metadata: { url: f.url, fileId: f.fileId } }).expect(201);
    const thumb = f.thumbnailUrl || `/api/media/${f.fileId}_thumb`;
    expect((await get(eve, thumb)).status).toBe(403);
    if (f.thumbnailUrl) expect((await get(bob, thumb)).status).toBe(200);
  });

  test("delete for everyone → nobody can read the file any more", async () => {
    const f = await upload(alice);
    const sent = await sendFile(alice, f);
    const msgId = sent.body.data.message.id;
    expect((await get(bob, f.url)).status).toBe(200);
    await request(app).delete(`/api/messages/${msgId}`).set(auth(alice)).expect(200);
    expect((await get(bob, f.url)).status).toBe(404);
    expect((await get(alice, f.url)).status).toBe(404);
    // and it cannot be revived by sending it again
    expect((await sendFile(alice, f)).status).toBe(403);
  });

  test("member removed from a group loses access", async () => {
    const g = await request(app).post("/api/chats/group").set(auth(alice)).send({ name: "G", memberIds: [bob.userId] });
    const group = g.body.data.chat;
    const f = await upload(alice);
    expect((await sendFile(alice, f, group.id)).status).toBe(201);
    expect((await get(bob, f.url)).status).toBe(200);
    await request(app).delete(`/api/chats/${group.id}/members/${bob.userId}`).set(auth(alice)).expect(200);
    expect((await get(bob, f.url)).status).toBe(403);
  });

  test("cannot attach someone else's file (that would grant access)", async () => {
    const f = await upload(alice);
    const c = await request(app).post("/api/chats/direct").set(auth(eve)).send({ otherUserId: bob.userId });
    const r = await sendFile(eve, f, c.body.data.chat.id);
    expect(r.status).toBe(403);
    expect((await get(eve, f.url)).status).toBe(403);
  });

  test("unknown or legacy file id (no access record) → 404", async () => {
    expect((await get(alice, "/api/media/00000000-0000-4000-8000-000000000000")).status).toBe(404);
  });

  test("avatars stay readable by any signed-in user, not anonymously", async () => {
    const png = await require("sharp")({ create: { width: 8, height: 8, channels: 3, background: "#00f" } }).png().toBuffer();
    const r = await request(app).post("/api/users/me/avatar").set(auth(alice))
      .send({ data: png.toString("base64"), mimeType: "image/png" });
    expect(r.status).toBe(200);
    const url = r.body.data.avatarUrl;
    expect((await get(eve, url)).status).toBe(200);
    expect((await request(app).get(url)).status).toBe(401);
  });

  test("voice audio: uploader before sending, then chat members only", async () => {
    const up = await request(app).post("/api/voice/upload").set(auth(alice))
      .send({ audio: Buffer.from("fake-audio").toString("base64"), mimeType: "audio/webm", duration: 1 });
    expect(up.status).toBe(201);
    const { audioId, audioUrl } = up.body.data;
    expect((await get(alice, audioUrl)).status).toBe(200);
    expect((await get(bob, audioUrl)).status).toBe(403);

    const msg = await store.createMessage({ chatId: chat.id, senderId: alice.userId, type: "voice", content: "x", metadata: { audioId, audioUrl } });
    await store.linkMediaFileToMessage({ fileId: audioId, messageId: msg.id, chatId: chat.id });
    expect((await get(bob, audioUrl)).status).toBe(200);
    expect((await get(eve, audioUrl)).status).toBe(403);
    const tr = await request(app).post("/api/voice/transcribe").set(auth(eve)).send({ audioId });
    expect(tr.status).toBe(403);
    // a media id is not an audio id
    expect((await get(alice, `/api/media/${audioId}`)).status).toBe(404);
  });
});

describe("Voice pipeline records and links its audio", () => {
  test("processVoiceMessage stores an access record and links it to the message", async () => {
    jest.resetModules();
    const store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    jest.spyOn(console, "error").mockImplementation(() => {});
    const voiceService = require("../../server/modules/voice/voice.service");
    const a = await store.createUser({ email: "va@t.io", passwordHash: "x", displayName: "A", primaryLang: "en" });
    const b = await store.createUser({ email: "vb@t.io", passwordHash: "x", displayName: "B", primaryLang: "en" });
    const chat = await store.createChat({ type: "direct", createdBy: a.id });
    await store.addChatMember({ chatId: chat.id, userId: a.id });
    await store.addChatMember({ chatId: chat.id, userId: b.id });

    const { message } = await voiceService.processVoiceMessage(Buffer.from("x"), "audio/webm", 1, a.id, chat.id);
    const audioId = message.metadata.audioId;
    expect(await store.findMediaFile(audioId)).toMatchObject({ kind: "audio", uploadedBy: a.id, purpose: "message" });
    expect(await store.listMediaFileLinks(audioId)).toEqual([expect.objectContaining({ messageId: message.id, chatId: chat.id })]);
    jest.restoreAllMocks();
  });
});
