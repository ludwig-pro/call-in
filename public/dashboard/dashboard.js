import { eventApi, eventContext, eventPage } from "../event-context.js";
import { createLocale, localizeConfig } from "../i18n.js";
import { reconcileRows, setText, watchLive } from "../live.js";

document.documentElement.classList.toggle("embedded-dashboard", window.self !== window.top);
document.querySelectorAll("[data-qr-image]").forEach((image) => {
  image.src = eventApi("/qr.svg");
});
document.querySelectorAll("[data-audience-url]").forEach((link) => {
  link.href = eventPage("/");
});
document.querySelector("[data-dashboard-expand]").href = eventPage("/dashboard/");

const questionsRoot = document.querySelector("#dashboard-questions");
const cardTemplate = document.querySelector("#wall-question");
const empty = document.querySelector("[data-wall-empty]");
const retry = document.querySelector("[data-wall-retry]");
const statusEl = document.querySelector("[data-status]");
const modeEl = document.querySelector("[data-session-mode]");
const countEl = document.querySelector("[data-question-count]");
const reactionStage = document.querySelector("[data-reaction-stage]");
const rows = new Map();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const config = await fetch(eventApi("/config"), { signal: AbortSignal.timeout(12000) })
  .then((response) => response.ok ? response.json() : null)
  .then((data) => data && localizeConfig(data))
  .catch(() => null);
const locale = createLocale(config || { locale: document.documentElement.lang });
const t = locale.text;
locale.apply();
const time = new Intl.DateTimeFormat(locale.fr ? "fr-FR" : locale.zhHant ? "zh-TW" : "en", {
  hour: "2-digit", minute: "2-digit", hour12: false,
});
const lensLabels = Object.fromEntries((config?.question.lenses || []).map((lens) => [lens.id, lens.label]));
let snapshot;
let frame;
let version = 0;
retry.textContent = t("Try again", "重試", "Réessayer");
retry.addEventListener("click", () => config ? loadSnapshot() : location.reload());

if (config) {
  applyConfig(config);
  if (locale.fr && config.question.title === "Posez vos questions") {
    const embedded = window.self !== window.top;
    document.querySelector('[data-config="question.title"]').parentElement.hidden = embedded;
    if (eventContext.demo || config.dashboardTitle === config.title + " · Questions en direct") {
      document.querySelector('[data-config="dashboardTitle"]').textContent = embedded ? "Questions du public" : config.title;
    }
  }
  watchLive({
    onStatus(status) {
      statusEl.classList.toggle("online", status === "online");
      statusEl.lastChild.textContent = status === "online" ? t("Live", "即時連線")
        : status === "offline" ? t("Offline", "離線", "Hors ligne") : t("Reconnecting", "重新連線中");
    },
    onMessage({ type, data }) {
      if (type === "reaction") return showReaction(data);
      if (type === "snapshot") snapshot = data;
      else if (type === "upvote") {
        const item = snapshot?.questions.find((entry) => entry.id === data.questionId);
        if (!item || !Number.isSafeInteger(data.upvotes) || data.upvotes < 0) return;
        item.upvotes = data.upvotes;
      } else return;
      scheduleRender();
    },
    onFallback: loadSnapshot,
  });
} else {
  showFailure();
}

function showFailure() {
  retry.hidden = false;
  statusEl.lastChild.textContent = t("Unable to load questions", "無法載入問題", "Questions indisponibles");
}

async function loadSnapshot() {
  const request = version;
  retry.disabled = true;
  try {
    const response = await fetch(eventApi("/state"), { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("unavailable");
    const data = await response.json();
    if (request !== version) return;
    if (!Array.isArray(data.questions)) throw new Error("unavailable");
    snapshot = data;
    statusEl.lastChild.textContent = t("Reconnecting", "重新連線中");
    scheduleRender();
  } catch {
    if (request === version) showFailure();
  } finally {
    retry.disabled = false;
  }
}

function scheduleRender() {
  version++;
  if (!frame) frame = requestAnimationFrame(render);
}

function render() {
  frame = null;
  retry.hidden = true;
  const mode = snapshot.session?.mode || "open";
  if (modeEl.dataset.mode !== mode) {
    modeEl.textContent = locale.fr
      ? ({ open: "OUVERT", slow: "RALENTI", approval: "SUR APPROBATION", paused: "EN PAUSE", closed: "FERMÉ" })[mode] || mode
      : locale.zhHant
        ? ({ open: "開放", slow: "慢速", approval: "需審核", paused: "暫停", closed: "關閉" })[mode] || mode
        : mode.toUpperCase();
    modeEl.dataset.mode = mode;
  }
  const questions = snapshot.questions;
  const count = questions.length;
  setText(countEl, t(`${count} questions`, `${count} 個問題`, `${count} question${count > 1 ? "s" : ""}`));
  empty.hidden = count > 0;
  if (!count) setText(empty, t("Waiting for the first question", "等待第一個問題"));
  const ranked = [...questions].sort((a, b) => b.upvotes - a.upvotes || b.createdAt - a.createdAt);
  const newestId = questions[0]?.id;
  reconcileRows(questionsRoot, rows, ranked, createCard, (row, item, index) => {
    const rank = item.id === newestId ? t("NEW", "最新") : String(index + 1).padStart(2, "0");
    setText(row.rank, rank);
    if (row.upvotes !== item.upvotes) {
      const n = item.upvotes;
      setText(row.supports, t("Me too", "我也想問", `${n} soutien${n > 1 ? "s" : ""}`) + (locale.fr ? "" : " " + n));
      if (row.upvotes !== undefined && !reduceMotion.matches) {
        row.supports.animate?.([{ transform: "scale(1.12)" }, { transform: "scale(1)" }], { duration: 180, easing: "ease-out" });
      }
      row.upvotes = n;
    }
  });
}

function createCard(item) {
  const element = cardTemplate.content.firstElementChild.cloneNode(true);
  element.querySelector("p").textContent = item.text;
  element.querySelector("small").textContent = item.nickname;
  const date = new Date(Number(item.createdAt));
  element.querySelector("time").textContent = Number.isFinite(date.getTime()) ? time.format(date) : t("just now", "剛剛");
  if (item.lens) {
    element.querySelector(".question-tags").hidden = false;
    element.querySelector(".question-lens").textContent = lensLabels[item.lens] || item.lens;
  }
  return { element, rank: element.querySelector("b"), supports: element.querySelector("[data-supports]") };
}

function showReaction(reaction) {
  if (document.hidden || reactionStage.childElementCount >= 12) return;
  const emoji = config.reactions.find((item) => item.id === reaction?.kind)?.emoji;
  if (!emoji) return;
  const burst = document.createElement("div");
  burst.className = "reaction-popup";
  burst.textContent = emoji;
  burst.style.setProperty("--reaction-x", `${12 + Math.random() * 72}%`);
  burst.style.setProperty("--reaction-drift", `${-30 + Math.random() * 60}px`);
  burst.style.setProperty("--reaction-rotate", `${-16 + Math.random() * 32}deg`);
  reactionStage.append(burst);
  setTimeout(() => burst.remove(), reduceMotion.matches ? 1000 : 2600);
}

window.addEventListener("keydown", (event) => {
  if (window.parent === window || eventContext.demo || !qrModal?.hidden || event.defaultPrevented ||
      event.target.closest?.("button, a, input, select, textarea")) return;
  if (["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
    event.preventDefault();
    window.parent.postMessage({ type: "live-deck-key", key: event.key }, "*");
  }
});

function applyConfig(nextConfig) {
  document.title = `${nextConfig.dashboardTitle} · Call-in`;
  const values = {
    eyebrow: nextConfig.eyebrow,
    dashboardTitle: nextConfig.dashboardTitle,
    "question.title": nextConfig.question.title,
  };
  document.querySelectorAll("[data-config]").forEach((element) => {
    const value = values[element.dataset.config];
    if (typeof value === "string") {
      element.textContent = value;
      if (element.dataset.config === "eyebrow") {
        element.hidden = ["call-in", nextConfig.dashboardTitle.toLowerCase()].includes(value.trim().toLowerCase());
      }
    }
  });
  // These are the historical defaults; the editable event config cannot identify them reliably.
  const historicalTheme = {
    background: "#081225",
    panel: "#101d3d",
    accent: "#35dcff",
    highlight: "#ff4f9a",
    positive: "#b9f24a",
  };
  const properties = {
    background: ["--wall-background", "--wall-foreground"],
    panel: ["--wall-panel", "--wall-panel-foreground"],
    accent: ["--wall-accent", "--wall-accent-foreground"],
    highlight: ["--wall-highlight", "--wall-highlight-foreground"],
    positive: ["--wall-positive"],
  };
  for (const [key, [background, foreground]] of Object.entries(properties)) {
    const color = nextConfig.theme[key];
    if (color.toLowerCase() === historicalTheme[key]) continue;
    document.documentElement.style.setProperty(background, color);
    if (foreground) document.documentElement.style.setProperty(foreground, readableText(color));
  }
}

function readableText(color) {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? "#000000" : "#ffffff";
}

const qrModal = document.querySelector("[data-qr-modal]");
const qrOpenButton = document.querySelector("[data-qr-open]");
if (qrModal && qrOpenButton) {
  const qrCloseButton = qrModal.querySelector("[data-qr-close]");
  const modalBackground = [...document.body.children].filter(
    (element) => element !== qrModal && element.tagName !== "SCRIPT",
  );
  let previousFocus = null;

  function closeQrModal() {
    if (qrModal.hidden) return;
    qrModal.hidden = true;
    qrOpenButton.setAttribute("aria-expanded", "false");
    modalBackground.forEach((element) => {
      element.inert = false;
    });
    previousFocus?.focus();
  }

  const audienceUrl = `${location.origin}${eventPage("/")}`;
  const qrUrl = qrModal.querySelector("[data-qr-url]");
  qrUrl.textContent = audienceUrl.replace(/^https?:\/\//, "");
  qrUrl.href = eventPage("/");
  const copy = qrModal.querySelector("[data-qr-copy]");
  const copyLabel = t("Copy public link", "複製公開連結", "Copier le lien public");
  let reset;
  copy.textContent = copyLabel;
  copy.addEventListener("click", async () => {
    window.clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(audienceUrl);
      copy.textContent = t("Link copied", "已複製", "Lien copié");
    } catch {
      copy.textContent = t("Copy the link above", "請複製上方連結", "Copiez le lien ci-dessus");
      qrUrl.focus();
    }
    reset = window.setTimeout(() => { copy.textContent = copyLabel; }, 2200);
  });
  qrOpenButton.addEventListener("click", () => {
    previousFocus = document.activeElement;
    modalBackground.forEach((element) => {
      element.inert = true;
    });
    qrModal.hidden = false;
    qrOpenButton.setAttribute("aria-expanded", "true");
    qrCloseButton?.focus();
  });
  qrCloseButton?.addEventListener("click", closeQrModal);
  qrModal.addEventListener("click", (event) => {
    if (event.target === qrModal) closeQrModal();
  });
  document.addEventListener("keydown", (event) => {
    if (qrModal.hidden) return;
    if (event.key === "Escape") {
      closeQrModal();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...qrModal.querySelectorAll("a[href], button:not([disabled])")];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
}
