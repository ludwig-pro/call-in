import { wireFullscreen } from "../fullscreen.js";
import { eventApi, eventContext, eventPage } from "../event-context.js";
import { createLocale, localizeConfig } from "../i18n.js";

const config = await loadConfig();
document.body.removeAttribute("aria-busy");
const deckUrl = validDeckUrl(config.deckUrl) ? config.deckUrl : "";
const deckFrame = document.querySelector("[data-deck-frame]");
const productHome = document.querySelector("[data-product-home]");
const openDeck = document.querySelector("[data-open-deck]");
const status = document.querySelector("[data-present-status]");
const toggle = document.querySelector("[data-dashboard-toggle]");
const dashboardToggleLabel = document.querySelector("[data-dashboard-toggle-label]");
const toolbarToggle = document.querySelector("[data-toolbar-toggle]");
const toolbarPeek = document.querySelector("[data-toolbar-peek]");
const toolbarPeekLabel = document.querySelector("[data-toolbar-peek-label]");
const embedNote = document.querySelector("[data-embed-note]");
const dashboardPane = document.querySelector(".dashboard-pane");
const french = config.locale?.toLowerCase().startsWith("fr");
const english = config.locale?.toLowerCase().startsWith("en");
const labels = french
  ? { presenter: "Présentation", home: "Accueil Call-in", loading: "Chargement de la présentation…", loaded: "Chargement de la présentation demandé", pdfPage: (page, pages) => `PDF ${page} / ${pages}`, open: "Ouvrir la présentation", audience: "Public", moderate: "Modération", hideDashboard: "Masquer les questions", showDashboard: "Afficher les questions", fullscreen: "Plein écran", hideToolbar: "Masquer la barre d’outils", showToolbar: "Afficher la barre d’outils", toolbar: "Outils" }
  : english
  ? { presenter: "Presenter", home: "Call-in product home", loading: "Loading slides…", loaded: "Slide load requested", pdfPage: (page, pages) => `PDF ${page} / ${pages}`, open: "Open deck", audience: "Audience", moderate: "Moderate", hideDashboard: "Hide responses", showDashboard: "Show responses", fullscreen: "Fullscreen", hideToolbar: "Hide toolbar", showToolbar: "Show presenter toolbar", toolbar: "Toolbar" }
  : { presenter: "講者頁", home: "Call-in 產品主頁", loading: "正在載入簡報…", loaded: "已送出簡報載入要求", pdfPage: (page, pages) => `PDF ${page} / ${pages}`, open: "另開簡報", audience: "觀眾頁", moderate: "主持", hideDashboard: "隱藏互動", showDashboard: "顯示互動", fullscreen: "全螢幕", hideToolbar: "收起工具列", showToolbar: "顯示講者工具列", toolbar: "工具列" };

const hostedPdf = isHostedPdf(deckUrl);
const noDeck = !deckUrl;
document.body.classList.toggle("no-deck", noDeck);
if (hostedPdf) {
  embedNote.hidden = true;
}
if (noDeck) {
  embedNote.hidden = true;
  openDeck.hidden = true;
  toggle.hidden = true;
}

document.querySelector("[data-audience-link]").href = eventPage("/");
document.querySelector("[data-moderator-link]").href = eventPage("/moderate/");
document.querySelector("[data-dashboard-frame]").src = eventPage("/dashboard/");

document.documentElement.lang = french ? "fr" : english ? "en" : "zh-Hant-TW";
document.title = `${config.title} · ${labels.presenter}`;
productHome.href = french ? "/fr/" : english ? "/en/" : "/";
productHome.querySelector("[data-home-label]").textContent = labels.home;
document.querySelector("[data-event-title]").textContent = config.title;
document.querySelector("[data-event-title]").title = config.title;
status.textContent = noDeck ? (french ? "Questions en direct" : english ? "Live questions" : "即時問題") : labels.loading;
openDeck.textContent = labels.open;
document.querySelector("[data-audience-link]").textContent = labels.audience;
document.querySelector("[data-moderator-link]").textContent = labels.moderate;
dashboardToggleLabel.textContent = labels.hideDashboard;
toggle.title = labels.hideDashboard;
document.querySelector("[data-fullscreen]").textContent = labels.fullscreen;
toolbarToggle.textContent = labels.hideToolbar;
toolbarPeek.setAttribute("aria-label", labels.showToolbar);
toolbarPeek.title = labels.showToolbar;
toolbarPeekLabel.textContent = labels.toolbar;
if (french) {
  document.querySelector(".present-toolbar nav").setAttribute("aria-label", "Outils de présentation");
  document.querySelector(".deck-pane").setAttribute("aria-label", "Présentation");
  deckFrame.title = "Présentation";
  dashboardPane.setAttribute("aria-label", "Questions en direct");
  document.querySelector("[data-dashboard-frame]").title = "Tableau de bord des questions";
  embedNote.textContent = "Si la présentation reste vide, son site interdit peut-être l’intégration. Utilisez « Ouvrir la présentation » ci-dessus.";
}
if (!noDeck) {
  const deck = new URL(deckUrl, location.origin);
  openDeck.href = deck.href;
  if (hostedPdf) {
    deckFrame.sandbox.add("allow-popups", "allow-popups-to-escape-sandbox");
    deckFrame.src = `/present/pdf-viewer?file=${encodeURIComponent(deckUrl)}&lang=${french ? "fr" : english ? "en" : "zh"}`;
  } else {
    openDeck.textContent = `${labels.open} · ${deck.host}`;
    if (deck.origin === "https://docs.google.com" && /^\/presentation\/d\/(?:e\/)?[A-Za-z0-9_-]+\/(?:embed|pubembed)$/.test(deck.pathname)) {
      deckFrame.src = new URL(deck.pathname, deck.origin).href;
    } else {
      deckFrame.hidden = true;
      // Keep the reading wall available while the speaker opens an external deck.
      document.body.classList.add("external-deck");
      toggle.hidden = true;
      status.textContent = french ? "Présentation externe" : english ? "External presentation" : "外部簡報";
    }
  }
}
syncToolbarPeekPosition();
new ResizeObserver(syncToolbarPeekPosition).observe(dashboardPane);
deckFrame.addEventListener("load", () => {
  if (deckFrame.hasAttribute("src")) status.textContent = labels.loaded;
});
window.addEventListener("message", (event) => {
  if (!hostedPdf || event.origin !== "null" || event.source !== deckFrame.contentWindow) return;
  if (event.data?.type === "call-in:pdf-page") {
    status.textContent = labels.pdfPage(event.data.page, event.data.pages);
  }
});

toggle.addEventListener("click", () => {
  const collapsed = document.body.classList.toggle("dashboard-collapsed");
  dashboardPane.inert = collapsed;
  const nextLabel = collapsed ? labels.showDashboard : labels.hideDashboard;
  dashboardToggleLabel.textContent = nextLabel;
  toggle.title = nextLabel;
  toggle.setAttribute("aria-expanded", String(!collapsed));
});

toolbarToggle.addEventListener("click", () => setToolbarCollapsed(true, true));
toolbarPeek.addEventListener("click", () => setToolbarCollapsed(false, true));

function setToolbarCollapsed(collapsed, moveFocus = false) {
  document.body.classList.toggle("toolbar-collapsed", collapsed);
  document.querySelector(".present-toolbar").inert = collapsed;
  toolbarToggle.setAttribute("aria-expanded", String(!collapsed));
  try { sessionStorage.setItem("call-in-toolbar-collapsed", String(collapsed)); } catch {}
  if (moveFocus) (collapsed ? toolbarPeek : toolbarToggle).focus();
}

wireFullscreen(document.querySelector("[data-fullscreen]"));

async function loadConfig() {
  const notice = document.querySelector("[data-present-error]");
  const retry = notice.querySelector("button");
  const { text } = createLocale({ locale: document.documentElement.lang });
  while (true) {
    try {
      const response = await fetch(eventApi("/config"), { cache: "no-store", signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error("config unavailable");
      return localizeConfig(await response.json());
    } catch {
      notice.querySelector("p").textContent = text("Unable to load this presentation.", "簡報載入失敗。", "Impossible de charger cette présentation.");
      retry.textContent = text("Try again", "重試", "Réessayer");
      notice.hidden = false;
      document.body.setAttribute("aria-busy", "false");
      retry.focus();
      await new Promise((resolve) => retry.addEventListener("click", resolve, { once: true }));
      notice.hidden = true;
      document.body.setAttribute("aria-busy", "true");
    }
  }
}

function validDeckUrl(value) {
  if (!value) return false;
  try {
    const parsed = new URL(value, location.origin);
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function isHostedPdf(value) {
  try {
    const parsed = new URL(value, location.origin);
    return eventContext.hosted && parsed.origin === location.origin && parsed.pathname === `${eventContext.apiBase}/deck.pdf`;
  } catch {
    return false;
  }
}

function syncToolbarPeekPosition() {
  document.documentElement.style.setProperty("--dashboard-pane-width", `${dashboardPane.getBoundingClientRect().width}px`);
}

let startCollapsed = false;
try { startCollapsed = sessionStorage.getItem("call-in-toolbar-collapsed") === "true"; } catch {}
setToolbarCollapsed(startCollapsed);
