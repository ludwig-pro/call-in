import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const eventUrl = "https://example.test/e/0123456789abcdef0123456789abcdef/";

function browser(t, url) {
  const { window } = new JSDOM("", { url, pretendToBeVisual: true });
  const globals = ["window", "location", "history", "document", "navigator", "WebSocket", "sessionStorage"];
  const previous = new Map(globals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of globals) {
    Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
  }
  t.after(() => {
    window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  return window;
}

test("private links are scoped to one room and role and are scrubbed even when storage is disabled", async (t) => {
  const token = "a".repeat(64);
  const url = eventUrl + "setup/#access=" + token;
  browser(t, url);
  const { consumeAccessToken, parseAccessToken, storeAccessToken, accessTokenKey } = await import("../public/event-context.js?access");
  assert.equal(consumeAccessToken("admin"), token);
  assert.equal(location.hash, "");
  assert.equal(sessionStorage.length, 0, "persist only after successful login");
  assert.equal(parseAccessToken(url), token);
  assert.equal(parseAccessToken(token), token);
  assert.equal(parseAccessToken(url.replace("setup", "moderate")), "");
  assert.equal(parseAccessToken(url.replace("example.test", "other.test")), "");
  assert.equal(parseAccessToken(url.replace("01234", "43210")), "");
  storeAccessToken(accessTokenKey("admin"), token);
  assert.equal(consumeAccessToken("admin"), token);
  assert.equal(consumeAccessToken("moderator"), "");
  storeAccessToken(accessTokenKey("admin"), "");
  assert.equal(consumeAccessToken("admin"), "");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("blocked"); } });
  history.replaceState(null, "", url);
  assert.equal(consumeAccessToken("admin"), token);
  assert.equal(location.hash, "");
  assert.doesNotThrow(() => storeAccessToken(accessTokenKey("admin"), token));
  assert.equal(consumeAccessToken("admin"), "");
});

test("live updates fall back to HTTP, recover a silent connection and discard stale messages", async (t) => {
  const window = browser(t, eventUrl);
  const timers = new Map();
  let nextId = 0;
  window.setTimeout = (handler, delay) => {
    timers.set(++nextId, { handler, delay });
    return nextId;
  };
  window.clearTimeout = (id) => timers.delete(id);
  function fire(min, max = min) {
    const timer = [...timers].find(([, { delay }]) => delay >= min && delay <= max);
    assert.ok(timer, `missing timer within ${min}–${max}ms`);
    timers.delete(timer[0]);
    timer[1].handler();
  }
  let now = 100;
  t.mock.method(Date, "now", () => now);
  const sockets = [];
  globalThis.WebSocket = class extends window.EventTarget {
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }
    send(value) { this.sent = value; }
    receive(data) { this.dispatchEvent(new window.MessageEvent("message", { data })); }
    close() { this.closed = true; this.dispatchEvent(new window.CloseEvent("close")); }
  };
  const { watchLive } = await import("../public/live.js");
  const messages = [];
  const status = [];
  let polls = 0;
  watchLive({
    onStatus: (value) => status.push(value),
    onMessage: (message) => messages.push(message),
    onFallback: () => { polls++; },
  });
  const [first] = sockets;
  assert.match(first.url, /live\?updates=compact$/);
  first.receive(JSON.stringify({ type: "upvote", data: {} }));
  assert.equal(messages.length, 0, "ignore updates before the initial snapshot");
  fire(1000);
  assert.equal(polls, 1);
  const snapshot = JSON.stringify({ type: "snapshot", data: { questions: [] } });
  first.receive(snapshot);
  assert.equal(status.at(-1), "online");
  assert.equal(timers.size, 1);
  now += 45000;
  fire(45000);
  assert.equal(first.sent, "ping");
  first.receive("pong");
  assert.equal(timers.size, 1);
  now += 45000;
  fire(45000);
  fire(10000);
  assert.equal(first.closed, true);
  assert.equal(status.at(-1), "reconnecting");
  fire(630, 970);
  sockets[1].receive(snapshot);
  first.receive(snapshot);
  assert.equal(messages.length, 2);
  assert.equal(status.at(-1), "online");
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(timers.size, 0);
  assert.equal(sockets[1].closed, true);
  window.dispatchEvent(new window.Event("pageshow"));
  assert.equal(sockets.length, 3);
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(timers.size, 0);
});
