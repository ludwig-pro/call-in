import { creationGuard, creationSettings } from "./creation-guard";
import QRCode from "qrcode";
import { timingSafeEqual } from "node:crypto";
import { EVENT_CONFIG, QUESTION_LENSES, REACTION_KINDS, validateEventConfig } from "./config";
import { LiveSession } from "./live-session";
import type {
  FlagReason,
  ModerationReason,
  PublicEventConfig,
  QuestionLens,
  ReactionKind,
  SessionMode,
} from "./types";
import { isRecord, readBoundedFormData, readSmallJsonRequest } from "./validation";

export { LiveSession } from "./live-session";

const hostedEventIdPattern = /^[a-f0-9]{32}$/;
const hostedEventLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const maxHostedPdfBytes = 20 * 1024 * 1024;
const permanentDemoCreatedAt = Date.UTC(2026, 7, 27);
const permanentDemoSeedVersion = "2026-08-27-v2";
type HostedLocale = "zh-Hant-TW" | "en" | "fr";

type SessionApiContext = {
  stub: DurableObjectStub<LiveSession>;
  hostedEventId?: string;
  demoLocale?: HostedLocale;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      // Check browser writes and upgrades before contacting a room. CORS on its
      // own governs which responses scripts may read, not which requests run.
      if (url.pathname.startsWith("/api/") &&
          (request.method !== "GET" || url.pathname.endsWith("/live") || isPrivateApi(url.pathname)) &&
          !allowedOrigin(request, env, url)) {
        return jsonError("origin not allowed", 403);
      }
      if (request.method === "OPTIONS") {
        return withCors(new Response(null, { status: 204 }), request, env);
      }

      if (!url.pathname.startsWith("/api/")) {
        if (url.pathname === "/present/pdf-viewer" || url.pathname === "/present/pdf-viewer.html") {
          const asset = await env.ASSETS.fetch(request);
          const headers = new Headers(asset.headers);
          // An opaque sandbox has no reliable 'self' in all browser engines.
          // Name the public parser assets and event files it is allowed to read.
          const origin = url.origin;
          let pdfSource = "'none'";
          const file = URL.canParse(url.searchParams.get("file") || "", origin)
            ? new URL(url.searchParams.get("file") || "", origin) : null;
          if (file?.origin === origin && /^\/api\/events\/[a-f0-9]{32}\/deck\.pdf$/.test(file.pathname)) {
            pdfSource = origin + file.pathname;
          }
          headers.set("Cache-Control", "private, no-store");
          headers.set("Content-Security-Policy", [
            "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
            "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
            `script-src ${origin}/present/pdf-viewer.js ${origin}/present/pdf-links.js ${origin}/vendor/pdfjs/ ${origin}/brand/theme.js`,
            `worker-src data: ${origin}/vendor/pdfjs/pdf.worker.mjs`,
            `connect-src ${pdfSource}`,
            `style-src ${origin} 'unsafe-inline'`, `font-src ${origin}/brand/ blob: data:`,
            "img-src blob: data:",
          ].join("; "));
          return new Response(asset.body, { status: asset.status, headers });
        }
        const creatorRedirect = creatorRedirectTarget(url.pathname);
        if (creatorRedirect && ["GET", "HEAD"].includes(request.method)) {
          return Response.redirect(new URL(creatorRedirect, url.origin).toString(), 308);
        }
        const hostedPage = parseHostedPage(url.pathname);
        if (!hostedPage) {
          const demoAsset = demoAssetPath(url.pathname);
          if (!demoAsset) return env.ASSETS.fetch(request);
          return env.ASSETS.fetch(new Request(new URL(demoAsset, url.origin), request));
        }
        const stub = env.LIVE_SESSION.getByName(`hosted:${hostedPage.eventId}`);
        if (!(await stub.isHostedEvent())) return noStore(new Response("Événement introuvable ou expiré.", { status: 404 }));
        const assetUrl = new URL(hostedPage.assetPath, url.origin);
        if (hostedPage.assetPath !== "/audience/" || request.method !== "GET") {
          const asset = await env.ASSETS.fetch(new Request(assetUrl, request));
          return hostedPage.assetPath === "/setup/" || hostedPage.assetPath === "/moderate/"
            ? noStore(asset) : asset;
        }
        // The asset's ETag describes the shared template, not this event's title.
        const pageRequest = new Request(assetUrl, request);
        pageRequest.headers.delete("If-None-Match");
        pageRequest.headers.delete("If-Modified-Since");
        const [asset, config] = await Promise.all([env.ASSETS.fetch(pageRequest), stub.eventConfig()]);
        if (asset.status !== 200) return asset;
        const title = `${config.title} · Call-in BordeauxJS`;
        const canonical = `${url.origin}/e/${hostedPage.eventId}/`;
        const page = new HTMLRewriter()
          .on("title", { element(el) { el.setInnerContent(title); } })
          .on('meta[property="og:title"], meta[name="twitter:title"]', {
            element(el) { el.setAttribute("content", title.replaceAll("&", "&amp;")); },
          })
          .on("head", { element(el) {
            el.append(`<meta property="og:url" content="${canonical}"><link rel="canonical" href="${canonical}">`, { html: true });
          } })
          .transform(asset);
        page.headers.delete("ETag");
        page.headers.delete("Last-Modified");
        return noStore(page);
      }

      if (url.pathname === "/api/creation-settings" && request.method === "GET") {
        return noStore(Response.json(creationSettings(env)));
      }
      if (url.pathname === "/api/events") {
        if (request.method !== "POST") return jsonError("method not allowed", 405);
        return withCors(await createHostedEvent(request, env), request, env);
      }

      if (url.pathname.startsWith("/api/demo/")) {
        const demoApi = parseDemoApi(url);
        if (!demoApi) return withCors(jsonError("not found", 404), request, env);
        const stub = env.LIVE_SESSION.getByName(`demo:permanent:${demoApi.locale}`);
        await stub.ensureDemoSession(
          permanentDemoConfig(demoApi.locale, url.origin),
          Date.now(),
          nextTaipeiMidnight(Date.now()),
          permanentDemoSeedVersion,
        );
        return await handleSessionApi(request, env, demoApi.path, {
          stub,
          demoLocale: demoApi.locale,
        });
      }

      const hostedApi = parseHostedApi(url.pathname);
      if (hostedApi) {
        const stub = env.LIVE_SESSION.getByName(`hosted:${hostedApi.eventId}`);
        if (!(await stub.isHostedEvent())) return withCors(jsonError("not found", 404), request, env);
        return await handleSessionApi(request, env, hostedApi.path, {
          stub,
          hostedEventId: hostedApi.eventId,
        });
      }

      const stub = env.LIVE_SESSION.getByName(`${EVENT_CONFIG.eventId}:${env.ROOM_ID}`);
      return await handleSessionApi(request, env, url.pathname.slice(4) || "/", { stub });
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      if (!publicErrors.has(message)) {
        const requestId = crypto.randomUUID();
        console.error(JSON.stringify({ message: "request failed", requestId }));
        return withCors(noStore(Response.json({ error: "request failed", requestId }, { status: 500 })), request, env);
      }
      const status = message === "event not found" ? 404
        : message.includes("limit") || message.includes("cooldown") ? 429
        : message.includes("too large") ? 413 : 400;
      return withCors(jsonError(message, status), request, env);
    }
  },
} satisfies ExportedHandler<Env>;

async function createHostedEvent(request: Request, env: Env): Promise<Response> {
  const denied = await creationGuard(request, env);
  if (denied) return denied;
  const mediaType = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  const contentLength = Number(request.headers.get("Content-Length") || "0");
  if (mediaType === "multipart/form-data" && contentLength > maxHostedPdfBytes + 1024 * 1024) {
    return jsonError("PDF is too large (20 MB maximum)", 413);
  }

  let title = "";
  let description = "";
  let deckUrl = "";
  let locale: HostedLocale = "zh-Hant-TW";
  let deckFile: File | null = null;
  if (mediaType === "multipart/form-data") {
    const form = await readBoundedFormData(request, maxHostedPdfBytes + 1024 * 1024);
    title = formText(form, "title");
    description = formText(form, "description");
    deckUrl = formText(form, "deckUrl");
    locale = normalizeHostedLocale(formText(form, "locale"));
    const upload = form.get("deckFile");
    deckFile = upload instanceof File && (upload.name || upload.size) ? upload : null;
  } else {
    const body = await readSmallJsonRequest(request);
    if (!isRecord(body)) return jsonError("invalid request", 400);
    title = typeof body.title === "string" ? body.title.trim() : "";
    description = typeof body.description === "string" ? body.description.trim() : "";
    deckUrl = typeof body.deckUrl === "string" ? body.deckUrl.trim() : "";
    locale = normalizeHostedLocale(typeof body.locale === "string" ? body.locale : "");
  }
  if (!title) return jsonError("title is required", 400);
  if (title.length > 160 || /[\u0000-\u001F\u007F]/.test(title)) return jsonError("invalid title", 400);
  if (description.length > 500) return jsonError("invalid description", 400);
  description = description.replace(/[\u0000-\u001F\u007F]+/g, " ");
  if (!deckFile && deckUrl.length > 2048) return jsonError("invalid deck URL", 400);
  if (deckFile) await assertHostedPdf(deckFile);
  else if (deckUrl) assertHostedDeckUrl(deckUrl, request);

  const createdAt = Date.now();
  const limiter = env.LIVE_SESSION.getByName("hosted:creation-limiter");
  await limiter.reserveHostedEvent(createdAt, deckFile?.size ?? 0);

  const eventId = crypto.randomUUID().replaceAll("-", "");
  const adminToken = randomToken();
  const moderatorToken = randomToken();
  const publicOrigin = new URL(request.url).origin;
  const apiBase = `${publicOrigin}/api/events/${eventId}`;
  const config = hostedEventConfig(
    eventId,
    title,
    description,
    deckFile ? `${apiBase}/deck.pdf` : deckUrl,
    createdAt,
    locale,
  );
  const expiresAt = createdAt + hostedEventLifetimeMs;
  const stub = env.LIVE_SESSION.getByName(`hosted:${eventId}`);
  await stub.initializeHostedEvent(
    config,
    await hashToken(adminToken),
    await hashToken(moderatorToken),
    createdAt,
    expiresAt,
  );
  if (deckFile) {
    const target = new URL("https://call-in.internal/deck");
    target.searchParams.set("filename", deckFile.name || "slides.pdf");
    const stored = await stub.fetch(
      new Request(target, {
        method: "PUT",
        headers: { "Content-Length": String(deckFile.size) },
        body: deckFile.stream(),
      }),
    );
    if (!stored.ok) {
      await stub.deleteHostedEvent();
      throw new Error(await stored.text());
    }
  }

  const base = `${publicOrigin}/e/${eventId}`;
  const response = Response.json(
    {
      eventId,
      title,
      expiresAt,
      audienceUrl: `${base}/`,
      presenterUrl: `${base}/present/`,
      setupUrl: `${base}/setup/#access=${adminToken}`,
      moderatorUrl: `${base}/moderate/#access=${moderatorToken}`,
      deckMode: deckFile ? "upload" : deckUrl ? "url" : "none",
    },
    {
      status: 201,
      headers: { "Set-Cookie": moderatorAccessCookie(eventId, moderatorToken, expiresAt) },
    },
  );
  return noStore(
    response,
  );
}

async function handleSessionApi(
  request: Request,
  env: Env,
  path: string,
  context: SessionApiContext,
): Promise<Response> {
  const { stub, hostedEventId, demoLocale } = context;
  const url = new URL(request.url);
  if (path === "/config" && request.method === "GET") {
    const config = demoLocale
      ? permanentDemoConfig(demoLocale, url.origin)
      : await stub.eventConfig();
    return withCors(Response.json(config), request, env);
  }
  if (path === "/qr.svg" && request.method === "GET") {
    const target = hostedEventId
      ? `${url.origin}/e/${hostedEventId}/`
      : demoLocale
        ? `${url.origin}/${demoLocale === "en" ? "en/" : demoLocale === "fr" ? "fr/" : ""}demo/audience/`
        : `${url.origin}/`;
    const svg = await QRCode.toString(target, {
      type: "svg",
      color: { dark: "#081225", light: "#f3eee4" },
      margin: 1,
      width: 320,
      errorCorrectionLevel: "M",
    });
    return new Response(svg, {
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "private, max-age=300",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (path === "/deck.pdf" && request.method === "GET") {
    return stub.fetch(new Request("https://call-in.internal/deck", { method: "GET" }));
  }

  if (path === "/live" && request.method === "GET") return stub.fetch(request);
  if (path === "/state" && request.method === "GET") {
    return withCors(Response.json(await stub.snapshot()), request, env);
  }

  // Talk to the City 匯入格式：與 /state 同一份公開問題，無需權杖
  if (path === "/export/tttc.csv" && request.method === "GET") {
    return withCors(
      noStore(
        new Response(await stub.exportTttcCsv(), {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="tttc.csv"',
          },
        }),
      ),
      request,
      env,
    );
  }

  if (path === "/moderator/state" && request.method === "GET") {
    if (!(await isRoleAuthorized(request, env, context, "moderator"))) return jsonError("not found", 404);
    return noStore(Response.json(await stub.moderatorSnapshot()));
  }

  if (path === "/moderator/logout" && hostedEventId && request.method === "POST") {
    return noStore(new Response(null, {
      status: 204,
      headers: { "Set-Cookie": moderatorAccessCookie(hostedEventId, "", 0) },
    }));
  }

  if (path === "/admin/export" && request.method === "GET") {
    if (!(await isRoleAuthorized(request, env, context, "admin"))) return jsonError("not found", 404);
    return noStore(Response.json(await stub.exportData()));
  }
  if (path === "/admin/event") {
    if (!hostedEventId || !(await isRoleAuthorized(request, env, context, "admin"))) {
      return withCors(jsonError("not found", 404), request, env);
    }
    if (request.method !== "DELETE") return withCors(jsonError("method not allowed", 405), request, env);
    await stub.deleteHostedEvent();
    return withCors(new Response(null, {
      status: 204,
      headers: { "Set-Cookie": moderatorAccessCookie(hostedEventId, "", 0) },
    }), request, env);
  }
  if (path === "/admin/reset" && request.method === "POST") {
    if (!(await isRoleAuthorized(request, env, context, "admin"))) return jsonError("not found", 404);
    return noStore(Response.json(await stub.reset()));
  }
  if (path === "/admin/config") {
    if (!(await isRoleAuthorized(request, env, context, "admin"))) return jsonError("not found", 404);
    if (request.method === "GET") {
      return noStore(Response.json({ config: await stub.eventConfig() }));
    }
    if (request.method === "POST") {
      const config = await readSmallJsonRequest(request, 16_384);
      if (hostedEventId && isRecord(config) && typeof config.deckUrl === "string" && config.deckUrl) {
        assertHostedDeckUrl(config.deckUrl, request);
      }
      try {
        validateEventConfig(config);
      } catch {
        return jsonError("invalid event configuration", 400);
      }
      return noStore(Response.json(await stub.updateEventConfig(config)));
    }
    return jsonError("method not allowed", 405);
  }

  if (request.method !== "POST") return withCors(jsonError("method not allowed", 405), request, env);
  const body = await readSmallJsonRequest(request);
  if (!isRecord(body)) return withCors(jsonError("invalid request", 400), request, env);

  if (path === "/participant") {
    if (
      typeof body.alias !== "string" ||
      typeof body.cocVersion !== "string" ||
      typeof body.voterId !== "string"
    ) {
      return withCors(jsonError("invalid participant", 400), request, env);
    }
    return withCors(
      Response.json(await stub.registerParticipant(body.alias, body.cocVersion, body.voterId)),
      request,
      env,
    );
  }

  if (path === "/me") {
    if (typeof body.voterId !== "string") {
      return withCors(jsonError("invalid participant", 400), request, env);
    }
    return withCors(Response.json(await stub.participantState(body.voterId)), request, env);
  }

  if (path.startsWith("/moderator/")) {
    if (!(await isRoleAuthorized(request, env, context, "moderator"))) return jsonError("not found", 404);
    if (path === "/moderator/question") {
      if (
        typeof body.questionId !== "string" ||
        !isQuestionAction(body.action) ||
        !isModerationReason(body.reason)
      ) {
        return jsonError("invalid moderation action", 400);
      }
      return noStore(Response.json(await stub.moderateQuestion(body.questionId, body.action, body.reason)));
    }
    if (path === "/moderator/participant") {
      if (
        typeof body.voterId !== "string" ||
        !isParticipantAction(body.action) ||
        !isModerationReason(body.reason)
      ) {
        return jsonError("invalid moderation action", 400);
      }
      return noStore(Response.json(await stub.moderateParticipant(body.voterId, body.action, body.reason)));
    }
    if (path === "/moderator/session") {
      if (!isSessionMode(body.mode)) return jsonError("invalid session mode", 400);
      return noStore(Response.json(await stub.setSessionMode(body.mode)));
    }
  }

  if (path === "/vote") {
    if (
      typeof body.pollId !== "string" ||
      typeof body.optionIndex !== "number" ||
      typeof body.voterId !== "string"
    ) {
      return withCors(jsonError("invalid vote", 400), request, env);
    }
    return withCors(Response.json(await stub.vote(body.pollId, body.optionIndex, body.voterId)), request, env);
  }

  if (path === "/question") {
    const hasLens = body.lens !== undefined && body.lens !== null;
    if (
      typeof body.text !== "string" ||
      (typeof body.nickname !== "string" && body.nickname !== undefined) ||
      typeof body.voterId !== "string" ||
      (hasLens && (typeof body.lens !== "string" || !QUESTION_LENSES.has(body.lens as QuestionLens))) ||
      (!hasLens && typeof body.nickname !== "string")
    ) {
      return withCors(jsonError("invalid question", 400), request, env);
    }
    return withCors(
      Response.json(
        await stub.ask(
          body.text,
          typeof body.nickname === "string" ? body.nickname : "",
          hasLens ? body.lens as QuestionLens : null,
          body.voterId,
        ),
      ),
      request,
      env,
    );
  }

  if (path === "/upvote") {
    if (typeof body.questionId !== "string" || typeof body.voterId !== "string" ||
        (body.supported !== undefined && typeof body.supported !== "boolean")) {
      return withCors(jsonError("invalid upvote", 400), request, env);
    }
    const result = body.compact === true && typeof body.supported === "boolean"
      ? await stub.setSupport(body.questionId, body.voterId, body.supported)
      : await stub.upvote(body.questionId, body.voterId, body.supported);
    return withCors(Response.json(result), request, env);
  }

  if (path === "/flag") {
    if (
      typeof body.questionId !== "string" ||
      typeof body.voterId !== "string" ||
      !isFlagReason(body.reason)
    ) {
      return withCors(jsonError("invalid flag", 400), request, env);
    }
    return withCors(Response.json(await stub.flagQuestion(body.questionId, body.reason, body.voterId)), request, env);
  }

  if (path === "/reaction") {
    if (
      typeof body.kind !== "string" ||
      typeof body.voterId !== "string" ||
      !REACTION_KINDS.has(body.kind as ReactionKind)
    ) {
      return withCors(jsonError("invalid reaction", 400), request, env);
    }
    return withCors(Response.json(await stub.react(body.kind as ReactionKind, body.voterId)), request, env);
  }

  return withCors(jsonError("not found", 404), request, env);
}

async function isRoleAuthorized(
  request: Request,
  env: Env,
  context: SessionApiContext,
  role: "admin" | "moderator",
): Promise<boolean> {
  if (context.hostedEventId) {
    const token = bearerToken(request) || (role === "moderator" ? cookieToken(request, "call_in_moderator") : "");
    return context.stub.isHostedAuthorized(role, token);
  }
  return role === "admin"
    ? isAuthorized(request, env.ADMIN_TOKEN_SHA256, env.ADMIN_TOKEN)
    : isAuthorized(request, env.MODERATOR_TOKEN_SHA256, env.MODERATOR_TOKEN);
}

function hostedEventConfig(
  eventId: string,
  title: string,
  description: string,
  deckUrl: string,
  createdAt: number,
  locale: HostedLocale,
): PublicEventConfig {
  const english = locale === "en";
  return validateEventConfig({
    ...structuredClone(EVENT_CONFIG),
    eventId,
    eyebrow: "Call-in",
    title,
    description:
      description ||
      (english
        ? "Scan the QR code to ask a question."
        : "掃描 QR Code 即可提問。"),
    dashboardTitle: english ? dashboardTitle(title, " · Live call-in") : dashboardTitle(title, "・現場叩應"),
    deckUrl,
    locale,
    question: {
      title: english ? "Ask anytime" : "隨時提問",
      placeholder: english
        ? "What is unclear, worth following up on, or useful to discuss together?"
        : "寫下不清楚、想繼續追問，或值得一起討論的地方",
      maxPerDevice: 20,
      lenses: english
        ? [
            { id: "clarify", label: "Clarify", description: "Help me understand this idea or method" },
            { id: "chorus", label: "Me too", description: "See who else shares this question" },
            { id: "bridge", label: "Bridge", description: "Connect two directions or trade-offs" },
            { id: "keeper", label: "Keep this", description: "Preserve this condition, risk, or limit" },
          ]
        : [
            { id: "clarify", label: "請講清楚", description: "幫我理解這個觀念或方法" },
            { id: "chorus", label: "我也想問", description: "看看還有誰關心同一個問題" },
            { id: "bridge", label: "連結兩邊", description: "一起釐清兩種方向之間的取捨" },
            { id: "keeper", label: "請留下來", description: "這個條件、風險或限制值得保留" },
          ],
    },
    moderation: {
      enabled: true,
      presentationDelaySeconds: 8,
      questionCooldownSeconds: 20,
      questionsPerTenMinutes: 5,
      slowModeSeconds: 90,
      flags: {
        enabled: true,
        maxPerDevice: 8,
        autoHoldMin: 3,
        autoHoldMax: 5,
        autoHoldParticipantRatio: 0.03,
      },
      codeOfConduct: {
        version: new Date(createdAt).toISOString().slice(0, 10),
        title: english ? "Keep the conversation useful" : "一起維持有用的討論",
        summary: english
          ? "Discuss ideas, methods, and conclusions directly so questions can move the room forward."
          : "直接討論觀點、方法與結論，讓問題能推進現場交流。",
        rules: english
          ? [
              "No personal attacks, harassment, threats, or disclosure of private information.",
              "No spam, impersonation, or deliberate disruption.",
              "Moderators may hold or hide content and limit questions for this event.",
            ]
          : [
              "不做人身攻擊、騷擾、威脅或揭露私人資訊。",
              "不洗版、冒充他人或刻意干擾討論。",
              "管理者可以暫緩或隱藏內容，並限制本場活動的提問權限。",
            ],
      },
    },
    reactions: english
      ? [
          { id: "applause", emoji: "👏", label: "Well said" },
          { id: "insight", emoji: "💡", label: "Insight" },
          { id: "resonate", emoji: "❤️", label: "Resonates" },
          { id: "pause", emoji: "🤔", label: "Hold on" },
        ]
      : [
          { id: "applause", emoji: "👏", label: "說得好" },
          { id: "insight", emoji: "💡", label: "有收穫" },
          { id: "resonate", emoji: "❤️", label: "有共鳴" },
          { id: "pause", emoji: "🤔", label: "等我一下" },
        ],
    polls: [],
    ...(locale === "fr" ? {
      description: description || "Scannez le QR code pour poser vos questions.",
      dashboardTitle: dashboardTitle(title, " · Questions en direct"),
      question: {
        title: "Posez vos questions",
        placeholder: "Qu’aimeriez-vous éclaircir ou approfondir ?",
        maxPerDevice: 20,
        lenses: [
          { id: "clarify", label: "Éclaircir", description: "Mieux comprendre une idée ou une méthode" },
          { id: "chorus", label: "Moi aussi", description: "Voir qui partage cette question" },
          { id: "bridge", label: "Faire le lien", description: "Comparer deux pistes ou compromis" },
          { id: "keeper", label: "À retenir", description: "Conserver une condition, un risque ou une limite" },
        ],
      },
      moderation: {
        enabled: true, presentationDelaySeconds: 8, questionCooldownSeconds: 20,
        questionsPerTenMinutes: 5, slowModeSeconds: 90,
        flags: { enabled: true, maxPerDevice: 8, autoHoldMin: 3, autoHoldMax: 5, autoHoldParticipantRatio: 0.03 },
        codeOfConduct: {
          version: new Date(createdAt).toISOString().slice(0, 10),
          title: "Gardons une discussion constructive",
          summary: "Discutez des idées, des méthodes et des conclusions pour faire avancer l’échange.",
          rules: [
            "Pas d’attaques personnelles, de harcèlement, de menaces ni de divulgation d’informations privées.",
            "Pas de spam, d’usurpation d’identité ni de perturbation volontaire.",
            "La modération peut retenir ou masquer du contenu et limiter les questions pendant l’événement.",
          ],
        },
      },
      reactions: [
        { id: "applause", emoji: "👏", label: "Bravo" },
        { id: "insight", emoji: "💡", label: "Intéressant" },
        { id: "resonate", emoji: "❤️", label: "Je suis d’accord" },
        { id: "pause", emoji: "🤔", label: "Un instant" },
      ],
    } : {}),
  });
}

function dashboardTitle(title: string, suffix: string): string {
  return title.length + suffix.length <= 160 ? title + suffix : title;
}

function permanentDemoConfig(locale: HostedLocale, origin: string): PublicEventConfig {
  const english = locale === "en";
  return hostedEventConfig(
    EVENT_CONFIG.eventId,
    locale === "fr" ? "Démonstration Call-in" : english ? "Call-in permanent demo" : "Call-in 常駐 Demo",
    locale === "fr"
      ? "Scannez le QR code pour poser une question ou soutenir celles de la démo."
      : english
      ? "Scan the QR code to ask a question or support one in the demo."
      : "掃描 QR Code 即可提出問題或支持示範中的提問。",
    locale === "fr" ? `${origin}/fr/demo/slides/` : "https://mashbean.net/decks/isf-0427/",
    permanentDemoCreatedAt,
    locale,
  );
}

function parseDemoApi(url: URL): { locale: HostedLocale; path: string } | null {
  const localized = url.pathname.match(/^\/api\/demo\/(zh|en|fr)(\/.*)$/);
  if (localized) {
    return { locale: localized[1] === "fr" ? "fr" : localized[1] === "en" ? "en" : "zh-Hant-TW", path: localized[2]! };
  }
  const legacyPath = url.pathname.slice("/api/demo".length);
  if (!legacyPath.startsWith("/")) return null;
  return {
    locale: normalizeHostedLocale(url.searchParams.get("locale") || ""),
    path: legacyPath,
  };
}

function nextTaipeiMidnight(now: number): number {
  const taipeiOffsetMs = 8 * 60 * 60 * 1000;
  const dayMs = 24 * 60 * 60 * 1000;
  return (Math.floor((now + taipeiOffsetMs) / dayMs) + 1) * dayMs - taipeiOffsetMs;
}

function creatorRedirectTarget(pathname: string): string | null {
  if (/^\/new\/?$/.test(pathname)) return "/#create";
  if (/^\/en\/new\/?$/.test(pathname)) return "/en/#create";
  return null;
}

function parseHostedApi(pathname: string): { eventId: string; path: string } | null {
  const match = pathname.match(/^\/api\/events\/([a-f0-9]{32})(\/.*)$/);
  const eventId = match?.[1];
  const path = match?.[2];
  if (!eventId || !path || !hostedEventIdPattern.test(eventId)) return null;
  return { eventId, path };
}

function parseHostedPage(pathname: string): { eventId: string; assetPath: string } | null {
  const match = pathname.match(/^\/e\/([a-f0-9]{32})(?:\/(.*))?$/);
  const eventId = match?.[1];
  if (!eventId || !hostedEventIdPattern.test(eventId)) return null;
  const page = (match[2] || "").replace(/\/+$/, "");
  const assetPath = ({
    "": "/audience/",
    dashboard: "/dashboard/",
    present: "/present/",
    setup: "/setup/",
    moderate: "/moderate/",
  } as Record<string, string>)[page];
  return typeof assetPath === "string" ? { eventId, assetPath } : null;
}

function demoAssetPath(pathname: string): string | null {
  const match = pathname.match(/^\/(?:(?:en|fr)\/)?demo\/(audience|dashboard)\/?$/);
  if (!match) return null;
  return match[1] === "audience" ? "/audience/" : "/dashboard/";
}

function formText(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function normalizeHostedLocale(value: string): HostedLocale {
  const locale = value.toLowerCase();
  return locale.startsWith("fr") ? "fr" : locale.startsWith("en") ? "en" : "zh-Hant-TW";
}

async function assertHostedPdf(file: File): Promise<void> {
  if (file.size > maxHostedPdfBytes) throw new Error("PDF is too large (20 MB maximum)");
  if (file.size < 5) throw new Error("File is not a valid PDF");
  if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    throw new Error("File must be a PDF");
  }
  const header = await file.slice(0, 12).text();
  const trailer = await file.slice(-1024).text();
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(header) || !/%%EOF[\x00\t\n\f\r ]*$/.test(trailer)) {
    throw new Error("File is not a valid PDF");
  }
}

function assertHostedDeckUrl(value: string, request: Request): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("deck URL must be a complete web address");
  }
  const requestHost = new URL(request.url).hostname;
  const localRequest = requestHost === "localhost" || requestHost === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(localRequest && parsed.protocol === "http:")) {
    throw new Error("deck URL must use HTTPS");
  }
  if (parsed.username || parsed.password) throw new Error("deck URL cannot contain credentials");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get("authorization") ?? "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
}

function cookieToken(request: Request, name: string): string {
  const prefix = `${name}=`;
  for (const value of (request.headers.get("cookie") || "").split(";")) {
    const cookie = value.trim();
    if (cookie.startsWith(prefix)) return cookie.slice(prefix.length);
  }
  return "";
}

function moderatorAccessCookie(eventId: string, token: string, expiresAt: number): string {
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  return `call_in_moderator=${token}; Path=/api/events/${eventId}/moderator; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export async function isAuthorized(
  request: Request,
  expectedHash: string,
  expectedSecret?: string,
): Promise<boolean> {
  const token = bearerToken(request);
  if (token.length < 24 || token.length > 256) return false;
  const actual = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const expected = /^[0-9a-f]{64}$/i.test(expectedHash)
    ? hexToBytes(expectedHash)
    : expectedSecret && expectedSecret.length >= 24 && expectedSecret.length <= 256
      ? new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(expectedSecret)))
      : null;
  if (!expected) return false;
  return timingSafeEqual(new Uint8Array(actual), expected);
}

function isQuestionAction(value: unknown): value is "hide" | "restore" {
  return value === "hide" || value === "restore";
}

function isParticipantAction(value: unknown): value is "slow" | "review" | "mute" | "restore" {
  return value === "slow" || value === "review" || value === "mute" || value === "restore";
}

function isModerationReason(value: unknown): value is ModerationReason {
  return typeof value === "string" && ["harassment", "disruption", "off_topic", "privacy", "other"].includes(value);
}

function isFlagReason(value: unknown): value is FlagReason {
  return typeof value === "string" && ["harassment", "disruption", "off_topic", "privacy"].includes(value);
}

function isSessionMode(value: unknown): value is SessionMode {
  return typeof value === "string" && ["open", "slow", "approval", "paused", "closed"].includes(value);
}

function hexToBytes(value: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

// Only these domain errors are part of the HTTP contract. Never echo an
// unexpected runtime, storage or parser exception to clients or request logs.
const publicErrors = new Set([
  "invalid request", "invalid multipart request", "request too large", "invalid voter",
  "event not found", "eventId cannot change after deployment", "hosted event creation limit reached",
  "PDF upload limit reached for today", "PDF is too large (20 MB maximum)", "File must be a PDF",
  "File is not a valid PDF", "deck URL must be a complete web address", "deck URL must use HTTPS",
  "deck URL cannot contain credentials", "alias too short", "alias required", "code of conduct must be accepted",
  "invalid vote", "question too short", "invalid question lens", "questions are paused", "session is closed",
  "question access is limited", "question limit reached", "question rate limit reached", "question cooldown active",
  "invalid question", "question not found", "cannot upvote your own question", "flagging is disabled",
  "invalid flag reason", "cannot flag your own question", "flag limit reached", "invalid reaction",
  "reaction rate limit reached", "participant not found", "invalid session mode",
]);

function isPrivateApi(path: string): boolean {
  return path === "/api/events" || /\/(admin|moderator)\//.test(path);
}

function allowedOrigin(request: Request, env: Env, url: URL): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) return request.headers.get("Sec-Fetch-Site") !== "cross-site";
  if (origin === url.origin) return true;
  if (origin === "null" || isPrivateApi(url.pathname)) return false;
  return env.ALLOWED_ORIGINS.split(",").some((entry) => entry.trim() === origin);
}

function jsonError(error: string, status: number): Response {
  return noStore(Response.json({ error }, { status }));
}

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function withCors(response: Response, request: Request, env: Env): Response {
  const origin = request.headers.get("origin");
  const allowed = origin && allowedOrigin(request, env, new URL(request.url));
  const secured = noStore(response);
  const headers = new Headers(secured.headers);
  if (allowed && origin) headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set("Vary", "Origin");
  return new Response(secured.body, {
    status: secured.status,
    statusText: secured.statusText,
    headers,
  });
}
