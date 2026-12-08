const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Archived chats stay archived (like WhatsApp): a new message (or call) only
 * brings back a HIDDEN ("deleted locally") chat. Reopening a chat from
 * Contacts is an explicit choice and takes it out of the archive too.
 */
describe("store.unhideChatForUser (real store)", () => {
  test("clears hidden_at only — archived_at is never touched", async () => {
    jest.resetModules();
    const calls = [];
    jest.doMock("@prisma/client", () => ({
      PrismaClient: class { constructor() { this.$executeRawUnsafe = async (sql, ...args) => { calls.push({ sql, args }); return 1; }; this.$on = () => {}; } },
    }));
    const store = require("../../server/db/store");
    await store.unhideChatForUser("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002");
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/SET hidden_at = NULL WHERE/);
    expect(calls[0].sql).not.toMatch(/archived_at/);
    jest.dontMock("@prisma/client");
  });
});

describe("Archive vs hidden on new messages and Contacts reopen", () => {
  let app, store, alice, bob, chat;
  const auth = (u) => ({ Authorization: `Bearer ${u.token}` });

  async function register(suffix) {
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `arc${suffix}@t.io`, password: "Pass1234!", displayName: `Arc${suffix}` });
    return { token: r.body.data.accessToken, userId: r.body.data.user.id };
  }

  beforeEach(async () => {
    ({ app, store } = buildApp());
    alice = await register("a");
    bob = await register("b");
    const c = await request(app).post("/api/chats/direct").set(auth(alice)).send({ otherUserId: bob.userId });
    chat = c.body.data.chat;
  });

  test("new message: a hidden chat comes back, an archived one stays archived", async () => {
    const t = new Date().toISOString();
    await store.updateChatMember(chat.id, bob.userId, { hiddenAt: t, archivedAt: t });
    await request(app).post(`/api/chats/${chat.id}/messages`).set(auth(alice)).send({ content: "merhaba" }).expect(201);
    const m = await store.findChatMember(chat.id, bob.userId);
    expect(m.hiddenAt).toBeNull();
    expect(m.archivedAt).toBe(t);
    // and it is listed under the archive, not the inbox
    const inbox = await request(app).get("/api/chats").set(auth(bob));
    expect(inbox.body.data.chats.some((c) => c.id === chat.id)).toBe(false);
  });

  test("reopening from Contacts takes the chat out of hidden AND the archive", async () => {
    const t = new Date().toISOString();
    await store.updateChatMember(chat.id, bob.userId, { hiddenAt: t, archivedAt: t });
    await request(app).post("/api/chats/direct").set(auth(bob)).send({ otherUserId: alice.userId });
    const m = await store.findChatMember(chat.id, bob.userId);
    expect(m.hiddenAt).toBeNull();
    expect(m.archivedAt).toBeNull();
    // only for the requester
    expect((await store.findChatMember(chat.id, alice.userId)).archivedAt).toBeNull();
  });
});
