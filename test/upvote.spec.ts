import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("LiveSession.upvote", () => {
  it("starts at zero and lets another device toggle its upvote", async () => {
    const stub = env.LIVE_SESSION.getByName("upvote-toggle-spec:default");
    const author = crypto.randomUUID();
    const fan = crypto.randomUUID();
    await stub.registerParticipant("Upvote Author", "2026-08-15", author);
    const submission = await stub.ask("A question for testing upvotes", "", "clarify", author);
    await stub.moderateQuestion(submission.submission.id, "restore", "other");

    // the count means how many devices pressed "me too": the author is not one of them
    expect(submission.submission.upvotes).toBe(0);

    const liked = await stub.upvote(submission.submission.id, fan);
    const likedRow = liked.questions.find((question) => question.id === submission.submission.id);
    expect(likedRow?.upvotes).toBe(1);

    const unliked = await stub.upvote(submission.submission.id, fan);
    const unlikedRow = unliked.questions.find((question) => question.id === submission.submission.id);
    expect(unlikedRow?.upvotes).toBe(0);
  });
});

it("sends public counts to compact clients and preserves full snapshots for older clients", async () => {
  const api = "https://example.com/api/demo/fr";
  async function connect(query = "") {
    const response = await SELF.fetch(api + "/live" + query, { headers: { Upgrade: "websocket" } });
    const socket = response.webSocket!;
    socket.accept();
    const next = () => new Promise<string>((resolve) =>
      socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true }));
    const first = JSON.parse(await next());
    expect(first.type).toBe("snapshot");
    return { socket, next, question: first.data.questions[0] };
  }
  const compact = await connect("?updates=compact");
  const legacy = await connect();
  const questionId = compact.question.id;
  const voterId = crypto.randomUUID();
  const send = async (supported: boolean) => {
    const response = await SELF.fetch(api + "/upvote", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questionId, voterId, supported, compact: true }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  try {
    const pong = compact.next();
    compact.socket.send("ping");
    expect(await pong).toBe("pong");
    for (const supported of [true, false]) {
      const [update, snapshot, result] = await Promise.all([compact.next(), legacy.next(), send(supported)]);
      const upvotes = compact.question.upvotes + Number(supported);
      expect(JSON.parse(update)).toEqual({ type: "upvote", data: { questionId, upvotes, updatedAt: expect.any(Number) } });
      expect(update.length).toBeLessThan(160);
      expect(result).toEqual({ questionId, supported, upvotes, updatedAt: expect.any(Number) });
      expect(JSON.parse(snapshot).data.questions[0].upvotes).toBe(upvotes);
      expect(await send(supported)).toEqual(result);
    }
    const pending = compact.next();
    const submitted = await SELF.fetch(api + "/question", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nickname: "Lou", text: "Question en attente", voterId }),
    });
    expect(submitted.ok).toBe(true);
    expect(JSON.parse(await pending)).toEqual({ type: "moderation-activity", data: { updatedAt: expect.any(Number) } });
  } finally {
    compact.socket.close();
    legacy.socket.close();
  }
});
