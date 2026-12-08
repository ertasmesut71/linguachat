const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Privacy: other users' email / phone / subscription status must never reach
 * a client. The user's own record (/auth/me, /users/me/profile, own /users/:id)
 * keeps them.
 *
 *  - utils/publicUser: strips the private fields, keeps the public profile
 *  - real server/db/store.js (Prisma stubbed): listUsers, searchUsers,
 *    getChatMembers return public users; searchUsers matches email / phone
 *    exactly (case-insensitive email, normalized phone), name partially
 *  - HTTP (in-memory store): /users/:id of another user, message sender in
 *    send + list responses
 */

const PRIVATE = ["email", "phoneNumber", "subscriptionStatus", "passwordHash"];

function expectNoPrivate(user) {
  expect(user).toBeTruthy();
  for (const f of PRIVATE) expect(user).not.toHaveProperty(f);
}

const fullRecord = () => ({
  id: "11111111-1111-1111-1111-111111111111",
  email: "elif@t.io",
  phoneNumber: "905551234567",
  passwordHash: "hash",
  subscriptionStatus: "active",
  displayName: "Elif",
  avatarUrl: null,
  bio: "Merhaba",
  role: "user",
  status: "online",
  primaryLang: "tr",
  lastSeenAt: new Date("2026-11-01T10:00:00Z"),
  createdAt: new Date("2026-11-01T10:00:00Z"),
  updatedAt: new Date("2026-11-01T10:00:00Z"),
});

describe("utils/publicUser", () => {
  const { publicUser } = require("../../server/utils/publicUser");

  test("removes email, phone, subscription and password hash", () => {
    const pub = publicUser(fullRecord());
    expectNoPrivate(pub);
  });

  test("keeps the public profile fields", () => {
    const pub = publicUser(fullRecord());
    expect(pub).toMatchObject({ id: fullRecord().id, displayName: "Elif", bio: "Merhaba", primaryLang: "tr", status: "online" });
  });

  test("returns null for a missing user and does not mutate the input", () => {
    expect(publicUser(null)).toBeNull();
    const rec = fullRecord();
    publicUser(rec);
    expect(rec.email).toBe("elif@t.io");
  });
});

describe("server/db/store.js (Prisma stubbed)", () => {
  let store;
  let saved;

  beforeAll(() => {
    store = jest.requireActual("../../server/db/store");
    saved = {
      userFindMany: store.prisma.user.findMany,
      memberFindMany: store.prisma.chatMember.findMany,
    };
  });

  afterEach(() => {
    store.prisma.user.findMany = saved.userFindMany;
    store.prisma.chatMember.findMany = saved.memberFindMany;
  });

  test("listUsers returns users without private fields", async () => {
    store.prisma.user.findMany = jest.fn().mockResolvedValue([fullRecord()]);
    const users = await store.listUsers({ excludeId: "x" });
    expect(users).toHaveLength(1);
    expectNoPrivate(users[0]);
    expect(users[0].displayName).toBe("Elif");
    expect(typeof users[0].createdAt).toBe("string"); // still sanitized (ISO dates)
  });

  test("getChatMembers returns member users without private fields", async () => {
    store.prisma.chatMember.findMany = jest.fn().mockResolvedValue([
      { id: "m1", chatId: "c1", userId: fullRecord().id, role: "member", user: fullRecord() },
    ]);
    const members = await store.getChatMembers("c1");
    expect(members[0].userId).toBe(fullRecord().id);
    expectNoPrivate(members[0].user);
    expect(members[0].user.displayName).toBe("Elif");
  });

  test("searchUsers: name partial, email exact (case-insensitive), phone exact after normalization", async () => {
    const findMany = jest.fn().mockResolvedValue([fullRecord()]);
    store.prisma.user.findMany = findMany;

    const users = await store.searchUsers("  +90 (555) 123-4567 ", "me");
    expectNoPrivate(users[0]);

    const or = findMany.mock.calls[0][0].where.AND[1].OR;
    expect(or).toContainEqual({ displayName: { contains: "+90 (555) 123-4567", mode: "insensitive" } });
    expect(or).toContainEqual({ email: { equals: "+90 (555) 123-4567", mode: "insensitive" } });
    expect(or).toContainEqual({ phoneNumber: { equals: "905551234567" } });
    // No partial (contains) match on email or phone anywhere
    for (const cond of or) {
      if (cond.email) expect(cond.email.contains).toBeUndefined();
      if (cond.phoneNumber) expect(cond.phoneNumber.contains).toBeUndefined();
    }
  });

  test("searchUsers: email query is lowercased; short digit strings do not search phone", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    store.prisma.user.findMany = findMany;

    await store.searchUsers("Elif@T.io", "me");
    let or = findMany.mock.calls[0][0].where.AND[1].OR;
    expect(or).toContainEqual({ email: { equals: "elif@t.io", mode: "insensitive" } });

    await store.searchUsers("5551", "me");
    or = findMany.mock.calls[1][0].where.AND[1].OR;
    expect(or.some((c) => c.phoneNumber)).toBe(false);
  });
});

describe("HTTP responses do not expose other users' private fields", () => {
  let app, store, alice, bob, chat;

  async function registerUser(email) {
    const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
      email, password: "verysecure123", displayName: email.split("@")[0], primaryLang: "en",
    });
    return { token: res.body.data.accessToken, user: res.body.data.user };
  }

  beforeEach(async () => {
    ({ app, store } = buildApp());
    alice = await registerUser("alice@t.io");
    bob = await registerUser("bob@t.io");
    await store.updateUser(bob.user.id, { subscriptionStatus: "active" });
    const res = await request(app).post("/api/chats/direct")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ otherUserId: bob.user.id });
    chat = res.body.data.chat;
  });

  test("GET /api/users/:id of another user hides email / phone / subscription", async () => {
    const res = await request(app).get(`/api/users/${bob.user.id}`)
      .set("Authorization", `Bearer ${alice.token}`);
    expect(res.status).toBe(200);
    expectNoPrivate(res.body.data.user);
    expect(res.body.data.user.displayName).toBe("bob");
  });

  test("own record still includes email: /users/:id (self) and /auth/me", async () => {
    const self = await request(app).get(`/api/users/${bob.user.id}`)
      .set("Authorization", `Bearer ${bob.token}`);
    expect(self.body.data.user.email).toBe("bob@t.io");
    expect(self.body.data.user.subscriptionStatus).toBe("active");

    const me = await request(app).get("/api/auth/me")
      .set("Authorization", `Bearer ${bob.token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe("bob@t.io");
  });

  test("message sender in send and list responses has no private fields", async () => {
    const sent = await request(app).post(`/api/chats/${chat.id}/messages`)
      .set("Authorization", `Bearer ${bob.token}`)
      .send({ content: "merhaba", type: "text" });
    expect(sent.status).toBe(201);
    expectNoPrivate(sent.body.data.message.sender);
    expect(sent.body.data.message.sender.displayName).toBe("bob");

    const list = await request(app).get(`/api/chats/${chat.id}/messages`)
      .set("Authorization", `Bearer ${alice.token}`);
    expect(list.status).toBe(200);
    const msg = list.body.data.messages.find((m) => m.content === "merhaba");
    expectNoPrivate(msg.sender);
  });
});
