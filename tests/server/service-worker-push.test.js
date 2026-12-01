const fs = require("fs");
const path = require("path");
const vm = require("vm");

/**
 * Service worker push handler (client/public/service-worker.js), loaded in a
 * sandbox with fake self/clients/registration. The server pushes every message;
 * the worker hides it only when a visible, focused window exists AND the browser
 * is known to allow that (Chromium, Firefox). Safari/iOS/unknown always show.
 */
const SW_SOURCE = fs.readFileSync(path.resolve(__dirname, "../../client/public/service-worker.js"), "utf8");

const UA = {
  chromeAndroid: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  chromeIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1",
};

function loadWorker({ userAgent, windows = [], matchAllError = false }) {
  const handlers = {};
  const showNotification = jest.fn(() => Promise.resolve());
  const clients = {
    matchAll: jest.fn(() => (matchAllError ? Promise.reject(new Error("boom")) : Promise.resolve(windows))),
    claim: jest.fn(),
    openWindow: jest.fn(),
  };
  const self = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    registration: { showNotification },
    clients,
    navigator: userAgent === undefined ? undefined : { userAgent },
    location: { origin: "https://app.test" },
    skipWaiting: jest.fn(),
  };
  vm.runInNewContext(SW_SOURCE, { self, clients, caches: {}, fetch: () => {}, URL, Request: class {}, Response: class {}, console });

  async function pushData(data) {
    let done;
    handlers.push({ data, waitUntil: (p) => { done = p; } });
    await done;
  }
  const push = (payload) => pushData({ json: () => payload });
  return { push, pushData, showNotification, clients };
}

const focused = [{ visibilityState: "visible", focused: true, url: "https://app.test/chats/c1" }];
const payload = { title: "Alice", body: "hi", chatId: "c1", url: "/chats/c1" };

describe("Service worker push display", () => {
  test.each([["Chrome Android", UA.chromeAndroid], ["Edge", UA.edge], ["Firefox", UA.firefox]])(
    "%s with a visible, focused window → no notification", async (_name, ua) => {
      const sw = loadWorker({ userAgent: ua, windows: focused });
      await sw.push(payload);
      expect(sw.showNotification).not.toHaveBeenCalled();
    });

  test("Chrome, window hidden → notification with the chat tag", async () => {
    const sw = loadWorker({ userAgent: UA.chromeAndroid, windows: [{ visibilityState: "hidden", focused: false }] });
    await sw.push(payload);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
    const [title, opts] = sw.showNotification.mock.calls[0];
    expect(title).toBe("Alice");
    expect(opts.tag).toBe("chat-c1");
    expect(opts.renotify).toBe(true);
    expect(opts.data.url).toBe("/chats/c1");
  });

  test("Chrome, visible but not focused → notification", async () => {
    const sw = loadWorker({ userAgent: UA.chromeAndroid, windows: [{ visibilityState: "visible", focused: false }] });
    await sw.push(payload);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
  });

  test("Chrome, no window at all (app closed) → notification", async () => {
    const sw = loadWorker({ userAgent: UA.chromeAndroid, windows: [] });
    await sw.push(payload);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
  });

  test("clients.matchAll fails → notification (fail open)", async () => {
    const sw = loadWorker({ userAgent: UA.chromeAndroid, matchAllError: true });
    await sw.push(payload);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["Safari macOS", UA.safariMac],
    ["Safari iPhone", UA.iphone],
    ["Chrome on iOS", UA.chromeIos],
    ["unknown browser", "SomeBrowser/1.0"],
    ["empty user agent", ""],
    ["no navigator", undefined],
  ])("%s with a focused window → still shown, quietly, one per chat", async (_name, ua) => {
    const sw = loadWorker({ userAgent: ua, windows: focused });
    await sw.push(payload);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
    const [, opts] = sw.showNotification.mock.calls[0];
    expect(opts.tag).toBe("chat-c1");
    expect(opts.renotify).toBe(false);
    expect(opts.silent).toBe(true);
  });

  test("Safari, app not focused → normal notification (renotify, not silent)", async () => {
    const sw = loadWorker({ userAgent: UA.iphone, windows: [] });
    await sw.push(payload);
    const [, opts] = sw.showNotification.mock.calls[0];
    expect(opts.renotify).toBe(true);
    expect(opts.silent).toBeUndefined();
  });

  test("bad payload → default title/body still shown", async () => {
    const sw = loadWorker({ userAgent: UA.chromeAndroid, windows: [] });
    await sw.pushData({ json: () => { throw new Error("bad"); } });
    expect(sw.showNotification).toHaveBeenCalledWith("Interlisan", expect.objectContaining({ body: "New message", tag: "default" }));
  });
});
