import { env, SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "../src/index";

const origin = "https://meetup.example";
const partner = "https://slides.example";

it("scopes browser requests to the configured origins without opening private operations to embeds", async () => {
  const settings = { ...env, ALLOWED_ORIGINS: String(partner) } as Env;
  const send = (path: string, method: string, headers: HeadersInit) =>
    worker.fetch(new Request(origin + path, { method, headers }), settings);
  const denied: HeadersInit[] = [{ Origin: "https://elsewhere.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }];
  for (const headers of denied) {
    expect((await send("/api/question", "POST", headers)).status).toBe(403);
    expect((await send("/api/live", "GET", headers)).status).toBe(403);
  }
  for (const path of ["/api/moderator/session", "/api/admin/config", "/api/events"]) {
    expect((await send(path, "POST", { Origin: partner })).status).toBe(403);
  }
  for (const site of [origin, partner]) {
    const preflight = await send("/api/question", "OPTIONS", { Origin: site });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(site);
    expect((await send("/api/live", "GET", { Origin: site })).status).toBe(426);
  }
  expect((await send("/api/state", "GET", {})).status).toBe(200);
});

it("returns a stable error for malformed input without echoing submitted information", async () => {
  for (const [type, body] of [
    ["application/json", "private submission"],
    ["application/jsonl", JSON.stringify({ voterId: crypto.randomUUID() })],
  ] as const) {
    const response = await SELF.fetch(origin + "/api/me", { method: "POST", headers: { "Content-Type": type }, body });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid request" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  }
  const problem = await worker.fetch(new Request(origin + "/api/state"), {
    ...env, LIVE_SESSION: { getByName() { throw new Error("storage details"); } } as unknown as Env["LIVE_SESSION"],
  });
  expect(problem.status).toBe(500);
  expect(await problem.json()).toEqual({ error: "request failed", requestId: expect.any(String) });
});

it("protects private pages, permits valid long titles and rejects non-string session modes", async () => {
  const headers = { "Content-Type": "application/json; charset=utf-8", "CF-Connecting-IP": "192.0.2.162" };
  const create = (title: string) => SELF.fetch(origin + "/api/events", {
    method: "POST", headers, body: JSON.stringify({ title, locale: "fr", description: "Un message\nsur deux lignes" }),
  });
  expect((await create("a".repeat(161))).status).toBe(400);
  const event = await create("a".repeat(160));
  expect(event.status).toBe(201);
  const { eventId, moderatorUrl, setupUrl } = await event.json<{ eventId: string; moderatorUrl: string; setupUrl: string }>();
  for (const link of [moderatorUrl, setupUrl]) {
    const page = await SELF.fetch(link.split("#")[0]!);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("content-security-policy")).toContain("form-action 'none'");
    expect(page.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("permissions-policy")).toContain("microphone=()");
  }
  const token = new URLSearchParams(new URL(moderatorUrl).hash.slice(1)).get("access");
  const mode = await SELF.fetch(origin + "/api/events/" + eventId + "/moderator/session", {
    method: "POST", headers: { ...headers, Authorization: "Bearer " + token }, body: JSON.stringify({ mode: ["closed"] }),
  });
  expect(mode.status).toBe(400);

  const logoutUrl = origin + "/api/events/" + eventId + "/moderator/logout";
  const foreign = await SELF.fetch(logoutUrl, { method: "POST", headers: { Origin: partner } });
  expect(foreign.status).toBe(403);
  expect(foreign.headers.has("Set-Cookie")).toBe(false);
  const logout = await SELF.fetch(logoutUrl, { method: "POST", headers: { Origin: origin } });
  expect(logout.status).toBe(204);
  expect(logout.headers.get("Set-Cookie")).toBe(
    `call_in_moderator=; Path=/api/events/${eventId}/moderator; Max-Age=0; HttpOnly; Secure; SameSite=Strict`,
  );
  expect(logout.headers.get("Cache-Control")).toBe("no-store");
});

it("exports user-supplied CSV cells as text even when they start with spreadsheet operators", async () => {
  const stub = env.LIVE_SESSION.getByName("export-text-spec");
  const { submission } = await stub.ask('=1 + 1, "deux"', "@Lou", null, crypto.randomUUID());
  await stub.moderateQuestion(submission.id, "restore", "other");
  expect(await stub.exportTttcCsv()).toContain(`"'@Lou","'=1 + 1, ""deux"""`);
});
