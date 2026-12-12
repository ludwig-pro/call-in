const hostedMatch = location.pathname.match(/^\/e\/([a-f0-9]{32})(?:\/|$)/);
const demoMatch = location.pathname.match(/^\/(en\/|fr\/)?demo(?:\/|$)/);
const demoEnglish = demoMatch?.[1] === "en/";
const demoLocale = demoMatch?.[1] === "fr/" ? "fr" : demoMatch?.[1] === "en/" ? "en" : "zh";
const demoBase = demoMatch ? `/${demoLocale === "zh" ? "" : `${demoLocale}/`}demo` : "";

export const eventContext = {
  hosted: Boolean(hostedMatch),
  demo: Boolean(demoMatch),
  demoEnglish,
  eventId: hostedMatch?.[1] || (demoMatch ? "permanent-demo" : null),
  eventBase: hostedMatch ? `/e/${hostedMatch[1]}` : demoBase,
  apiBase: hostedMatch
    ? `/api/events/${hostedMatch[1]}`
    : demoMatch
      ? `/api/demo/${demoLocale}`
      : "/api",
};

export function eventPage(path = "/") {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (eventContext.demo && normalized === "/") return `${demoBase}/audience/`;
  return `${eventContext.eventBase}${normalized}`;
}

export function eventApi(path = "/") {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${eventContext.apiBase}${normalized}`;
}

export function accessTokenKey(role) {
  return `live-deck:${eventContext.eventId || "self-hosted"}:${role}-token`;
}

function validToken(value) {
  return value && value.length >= 24 && value.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(value) ? value : "";
}

// Accept a pasted private link only for this exact event and role.
export function parseAccessToken(value) {
  const trimmed = value.trim();
  if (!trimmed.includes("://") && !trimmed.includes("#access=")) return validToken(trimmed);
  try {
    const parsed = new URL(trimmed, location.origin);
    if (parsed.origin !== location.origin || parsed.pathname !== location.pathname || parsed.username || parsed.password) return "";
    return validToken(new URLSearchParams(parsed.hash.slice(1)).get("access"));
  } catch {
    return "";
  }
}

export function consumeAccessToken(role) {
  const key = accessTokenKey(role);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const access = fragment.get("access");
  if (access !== null) {
    // Drop the private fragment even if the browser blocks storage.
    history.replaceState(null, "", `${location.pathname}${location.search}`);
    return validToken(access);
  }
  try {
    return validToken(sessionStorage.getItem(key));
  } catch {
    return "";
  }
}

export function storeAccessToken(key, access) {
  try {
    if (access) sessionStorage.setItem(key, access);
    else sessionStorage.removeItem(key);
  } catch {
    // Access for this page still works in memory.
  }
}
