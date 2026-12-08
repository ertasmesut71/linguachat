const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * The interface language (users.ui_lang: menus and texts) is separate from the
 * chat / translation language (users.primary_lang and each chat's
 * "receive messages in" setting). Changing ui_lang must never touch those, and
 * messages keep being translated into the same language.
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const auth = (t) => ({ Authorization: `Bearer ${t}` });

async function register(app, body) {
  const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, password: "verysecure123", ...body });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user };
}

describe("ui_lang does not change primaryLang, chat settings or translation", () => {
  test("switching the interface language TR ↔ EN leaves the translation language as it was", async () => {
    const { app, store } = buildApp();
    const translationService = require("../../server/modules/translation/translation.service");
    const ayse = await register(app, { email: "ui1@t.io", displayName: "Ayşe", primaryLang: "tr" });
    const hans = await register(app, { email: "ui2@t.io", displayName: "Hans", primaryLang: "de" });

    const chat = (await request(app).post("/api/chats/direct").set(auth(ayse.token)).send({ otherUserId: hans.user.id })).body.data.chat;
    // Hans receives this chat's messages in French.
    const set = await request(app).patch(`/api/chats/${chat.id}/my-settings`).set(auth(hans.token)).send({ receiveLang: "fr", autoTranslate: true });
    expect(set.status).toBe(200);

    const snapshot = async () => {
      const me = (await request(app).get("/api/auth/me").set(auth(hans.token))).body.data.user;
      const member = await store.findChatMember(chat.id, hans.user.id);
      return { primaryLang: me.primaryLang, receiveLang: member.receiveLang, autoTranslate: member.autoTranslate,
        effective: await store.getEffectiveReceiveLang(chat.id, hans.user.id) };
    };
    const before = await snapshot();
    expect(before).toEqual({ primaryLang: "de", receiveLang: "fr", autoTranslate: true, effective: "fr" });

    for (const uiLang of ["en", "tr", null]) {
      const res = await request(app).patch("/api/users/me/profile").set(auth(hans.token)).send({ uiLang });
      expect(res.status).toBe(200);
      expect(res.body.data.user.uiLang).toBe(uiLang);
      expect(res.body.data.user.primaryLang).toBe("de");
      expect(await snapshot()).toEqual(before);
    }

    // A message from Ayşe is still translated into French for Hans.
    const sent = await request(app).post(`/api/chats/${chat.id}/messages`).set(auth(ayse.token)).send({ content: "Merhaba, nasılsın?", type: "text" });
    expect(sent.status).toBeLessThan(300);
    const msg = sent.body.data.message;
    const tx = await translationService.translateForRecipients(msg.id, msg.content, "tr", chat.id, ayse.user.id);
    expect(tx[hans.user.id].targetLang).toBe("fr");

    // Ayşe's own settings are untouched as well.
    const ayseMe = (await request(app).get("/api/auth/me").set(auth(ayse.token))).body.data.user;
    expect(ayseMe.primaryLang).toBe("tr");
  });

  test("client: the interface language code only ever sends { uiLang }", () => {
    const i18n = read("client/src/i18n/index.js");
    // (its header comment names primaryLang only to say it is a different setting)
    expect(i18n).not.toMatch(/primaryLang\s*:|receiveLang|\bapi\.|import .*api/);
    expect(read("client/src/App.jsx")).toMatch(/api\.patch\("\/users\/me\/profile", \{ uiLang: toSave \}\)/);
    const profile = read("client/src/pages/ProfilePage.jsx");
    expect(profile).toMatch(/await api\.patch\("\/users\/me\/profile", \{ uiLang \}\);/);
    expect(read("client/src/components/ui/AuthLangSwitch.jsx")).not.toMatch(/primaryLang|api\./);
  });
});
