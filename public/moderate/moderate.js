import { accessTokenKey, consumeAccessToken, eventApi, eventContext, parseAccessToken, storeAccessToken } from "../event-context.js";
import { reconcileRows, setText, watchLive } from "../live.js";
import { createLocale, localizeConfig } from "../i18n.js";

const tokenKey = accessTokenKey("moderator");
let token = consumeAccessToken("moderator");
const apiBase = eventContext.apiBase;
const config = await fetch(eventApi("/config"), { signal: AbortSignal.timeout(12000) })
  .then((response) => response.ok ? response.json() : null)
  .then((data) => data && localizeConfig(data))
  .catch(() => null);
const locale = createLocale(config || { locale: document.documentElement.lang });
const t = locale.text;
locale.apply();
if (config) document.querySelector(".moderator-intro h1").textContent = config.title;
document.title = t("Call-in moderation", "Call-in 主持工具");
const themeToggle = document.querySelector("[data-theme-toggle]");
if (themeToggle) {
  themeToggle.dataset.lightLabel = t("Switch to light theme", "切換為亮色模式", "Activer le thème clair");
  themeToggle.dataset.darkLabel = t("Switch to dark theme", "切換為暗色模式", "Activer le thème sombre");
  themeToggle.setAttribute("aria-label", document.documentElement.dataset.theme === "dark" ? themeToggle.dataset.lightLabel : themeToggle.dataset.darkLabel);
}
const lensLabels = Object.fromEntries((config?.question.lenses || []).map((lens) => [lens.id, lens.label]));
const loginPanel = document.querySelector("[data-login-panel]");
const loginForm = document.querySelector("[data-login-form]");
const loginMessage = document.querySelector("[data-login-message]");
const app = document.querySelector("[data-moderator-app]");
const statusEl = document.querySelector("[data-moderator-status]");
const questionsRoot = document.querySelector("[data-moderator-questions]");
const modeGrid = document.querySelector("[data-mode-grid]");
let state = null;
const refreshButton = document.querySelector("[data-refresh]");
const filter = document.querySelector("[data-visibility]");
const filterLabels = {
  all: t("All", "全部", "Toutes"),
  pending: t("Waiting", "等待中", "En attente"),
  public: t("Public", "已公開", "Publiées"),
  author_only: t("Hidden", "僅提問者可見", "Masquées"),
};
filter.setAttribute("aria-label", t("Filter questions", "篩選問題", "Filtrer les questions"));
filter.addEventListener("change", renderQueue);
const signOut = document.querySelector("[data-sign-out]");
const modeHelp = document.querySelector("[data-mode-help]");
const banner = document.querySelector("[data-action-message]");
const empty = document.querySelector("[data-moderator-empty]");
const rows = new Map();
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
let watching = false;
let refreshTimer;
let loading = false;
let pendingRefresh = false;
let revision = 0;
let connection = "online";
signOut.textContent = t("Sign out", "登出", "Se déconnecter");
signOut.addEventListener("click", async () => {
  signOut.disabled = true;
  try {
    if (eventContext.hosted) {
      const result = await fetch(eventApi("/moderator/logout"), { method: "POST", signal: AbortSignal.timeout(10000) });
      if (!result.ok && result.status !== 404) throw new Error("logout failed");
    }
    storeAccessToken(tokenKey, "");
    token = "";
    app.hidden = true;
    location.reload();
  } catch {
    statusEl.textContent = t("Sign-out failed. Try again.", "登出失敗", "Déconnexion impossible. Réessayez.");
    signOut.disabled = false;
  }
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = loginForm.querySelector("button");
  if (submit.disabled) return;
  const nextToken = parseAccessToken(String(new FormData(loginForm).get("token") || ""));
  if (!nextToken) {
    loginMessage.textContent = t("Paste the full private moderation link or token", "請貼上完整的主持私密連結或存取碼");
    return;
  }
  token = nextToken;
  submit.disabled = true;
  loginMessage.textContent = t("Checking", "驗證中");
  try {
    await loadState();
    storeAccessToken(tokenKey, token);
    loginForm.reset();
    loginMessage.textContent = "";
  } catch (error) {
    if (error.status === 404) {
      token = "";
      storeAccessToken(tokenKey, "");
      loginMessage.textContent = t("The moderator token was not accepted", "主持存取碼不正確");
    } else {
      loginMessage.textContent = connectionError();
    }
  } finally {
    submit.disabled = false;
  }
});

refreshButton.addEventListener("click", () => refresh());

modeGrid.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-mode]");
  if (!button || button.classList.contains("active")) return;
  await runAction(button, "/api/moderator/session", { mode: button.dataset.mode });
});

questionsRoot.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const card = button.closest("[data-question-id]");
  const reason = card.querySelector("select").value;
  const action = button.dataset.action;
  if (action === "hide" || action === "restore-question") {
    await runAction(button, "/api/moderator/question", {
      questionId: card.dataset.questionId,
      action: action === "hide" ? "hide" : "restore",
      reason,
    });
    return;
  }
  await runAction(button, "/api/moderator/participant", {
    voterId: rows.get(card.dataset.questionId).voterId,
    action,
    reason,
  });
});

async function runAction(button, path, body) {
  const group = button.closest("[data-mode-grid], [data-question-id]");
  if (group.hasAttribute("aria-busy")) return;
  const controls = group.querySelectorAll("button, select");
  group.setAttribute("aria-busy", "true");
  controls.forEach((control) => { control.disabled = true; });
  banner.classList.remove("error");
  banner.textContent = t("Updating", "更新中");
  const label = button.textContent;
  try {
    const next = await request(path, { method: "POST", body: JSON.stringify(body) });
    revision++;
    render(next);
    banner.textContent = label + t(" · Saved", " · 已儲存", " · Enregistré");
  } catch {
    banner.classList.add("error");
    banner.textContent = t("Update failed. Refresh and retry.", "更新失敗，請重試", "Échec de la modification. Actualisez et réessayez.");
    scheduleRefresh();
  } finally {
    group.removeAttribute("aria-busy");
    controls.forEach((control) => { control.disabled = false; });
    const target = !group.isConnected ? filter : button.hidden ? group.querySelector("button:not([hidden])") : button;
    if (document.activeElement === document.body) target?.focus({ preventScroll: true });
  }
}

async function loadState() {
  const requestId = revision;
  const next = await request("/api/moderator/state");
  if (requestId !== revision) return;
  loginPanel.hidden = true;
  app.hidden = false;
  render(next);
  if (!watching) {
    watching = true;
    watchLive({
      onStatus: showStatus,
      onMessage({ type }) {
        if (type === "snapshot" || type === "moderation-activity") scheduleRefresh();
      },
      onFallback: scheduleRefresh,
    });
  }
}

function showStatus(status) {
  connection = status;
  setText(statusEl, status === "online" ? t("Moderator connected", "主持控制台已連線")
    : status === "offline" ? t("Offline", "離線", "Hors ligne") : t("Reconnecting", "重新連線中"));
}

function connectionError() {
  return t("Check your connection and try again.", "請檢查網路連線並重試。", "Vérifiez votre connexion et réessayez.");
}

async function refresh() {
  if (loading) {
    pendingRefresh = true;
    return;
  }
  loading = true;
  refreshButton.disabled = true;
  try {
    await loadState();
    showStatus(connection);
  } catch (error) {
    if (error.status === 404) {
      location.reload();
      return;
    }
    statusEl.textContent = connectionError();
  } finally {
    refreshButton.disabled = false;
    loading = false;
    if (pendingRefresh) scheduleRefresh();
    pendingRefresh = false;
  }
}

function scheduleRefresh() {
  if (refreshTimer || document.hidden) return;
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    void refresh();
  }, 180);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state) scheduleRefresh();
});

async function request(path, options = {}) {
  const requestPath = path.startsWith("/api/") ? `${apiBase}${path.slice(4)}` : path;
  const response = await fetch(requestPath, {
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || t("Request failed", "要求失敗"));
    error.status = response.status;
    throw error;
  }
  return data;
}

function render(next) {
  if (state && next.updatedAt < state.updatedAt) return;
  state = next;
  modeGrid.querySelectorAll("[data-mode]").forEach((button) => {
    const active = button.dataset.mode === state.session.mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const help = {
    open: "Le public peut poser des questions.",
    approval: "Chaque question attend votre validation avant d’être publiée.",
    slow: "Le public doit patienter plus longtemps entre deux envois.",
    paused: "Les nouvelles questions sont en pause. Les questions déjà publiées restent visibles.",
    closed: "Les nouvelles questions sont closes. Les questions publiées restent visibles.",
  };
  modeHelp.hidden = !locale.fr;
  if (locale.fr) setText(modeHelp, help[state.session.mode]);
  renderQueue();
}

function renderQueue() {
  const counts = { all: state.questions.length, pending: 0, public: 0, author_only: 0 };
  for (const question of state.questions) counts[question.visibility]++;
  for (const option of filter.options) {
    setText(option, `${filterLabels[option.value]} (${counts[option.value]})`);
  }
  const questions = filter.value === "all" ? state.questions : state.questions.filter((q) => q.visibility === filter.value);
  empty.hidden = questions.length > 0;
  if (!questions.length) setText(empty, filter.value === "all" ? t("No questions yet", "目前還沒有問題")
    : t("No questions match this filter", "目前沒有符合條件的問題", "Aucune question dans cette catégorie."));
  reconcileRows(questionsRoot, rows, questions, createCard, updateCard);
}

function createCard(question) {
  const element = document.createElement("article");
  element.dataset.questionId = question.id;
  const add = (parent, tag, className = "", text = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  };
  const head = add(element, "div", "moderator-card-head");
  const status = add(head, "b");
  add(head, "time", "", time.format(new Date(question.createdAt)));
  const flags = add(element, "div", "flag-summary");
  const reports = add(flags, "b");
  const threshold = add(flags, "span");
  const reasons = add(flags, "small");
  add(element, "p", "", question.text).dir = "auto";
  const meta = add(element, "div", "moderator-meta");
  add(meta, "span", "", question.nickname).dir = "auto";
  if (question.lens) add(meta, "span", "", lensLabels[question.lens] || question.lens);
  const label = add(element, "label", "", t("Reason", "理由"));
  const reason = add(label, "select");
  for (const [value, text] of [
    ["disruption", t("Flooding or deliberate disruption", "洗版或蓄意干擾")],
    ["harassment", t("Harassment or personal attack", "騷擾或人身攻擊")],
    ["off_topic", t("Seriously off topic", "嚴重離題")],
    ["privacy", t("Private information", "私人資訊")],
    ["other", t("Other", "其他")],
  ]) add(reason, "option", "", text).value = value;
  reason.value = defaultReason(question);
  const controls = add(element, "div", "moderator-actions");
  const action = (name, text, className) => {
    const button = add(controls, "button", className, text);
    button.type = "button";
    button.dataset.action = name;
    return button;
  };
  const publish = action("restore-question", "", "primary");
  const hide = action("hide", "", "danger");
  action("slow", t("Slow 10 min", "慢速 10 分鐘"));
  action("review", t("Review future", "後續提問需審核"));
  action("mute", t("Mute questions", "暫停此人的提問"));
  action("restore", t("Restore participant", "恢復參與者"));
  return { element, voterId: question.voterId, status, flags, reports, threshold, reasons, publish, hide };
}

function updateCard(row, question) {
  const pending = question.visibility === "pending";
  const visible = question.visibility === "public";
  const held = question.visibility === "author_only" && question.flagCount > 0;
  if (row.visibility !== question.visibility) {
    row.visibility = question.visibility;
    row.element.className = "moderator-card visibility-" + question.visibility;
    setText(row.status, pending ? t("WAITING", "等待中") : visible ? t("PUBLIC", "已公開") : t("AUTHOR ONLY", "僅提問者可見"));
    row.publish.hidden = visible;
    setText(row.publish, pending ? t("Publish question", "發布問題", "Publier la question") : t("Restore question", "恢復問題"));
  }
  row.hide.hidden = !pending && !visible && !held;
  setText(row.hide, held ? t("Confirm hidden", "確認隱藏") : t("Hide", "隱藏"));
  row.flags.hidden = !question.flagCount;
  if (question.flagCount) {
    setText(row.reports, question.flagCount + " " + t("reports", "次檢舉"));
    setText(row.threshold, question.flagWeight + " / " + question.flagThreshold + " " + t("weighted threshold", "加權門檻"));
    setText(row.reasons, Object.entries(question.flagReasons).map(([reason, count]) => count + " " + flagReasonLabel(reason)).join(" · "));
  }
}

function defaultReason(question) {
  const ranked = Object.entries(question.flagReasons || {}).sort((left, right) => right[1] - left[1]);
  return ranked[0]?.[0] || question.moderationReason || "disruption";
}

function flagReasonLabel(reason) {
  return ({
    harassment: t("harassment", "騷擾"),
    disruption: t("disruption", "干擾"),
    off_topic: t("off-topic", "離題"),
    privacy: t("privacy", "隱私"),
  })[reason] || reason;
}

async function bootstrap() {
  if (!token && !eventContext.hosted) return;
  const submit = loginForm.querySelector("button");
  submit.disabled = true;
  try {
    if (token) {
      try {
        await loadState();
        storeAccessToken(tokenKey, token);
        return;
      } catch (error) {
        if (error.status !== 404) throw error;
        token = "";
        storeAccessToken(tokenKey, "");
        loginMessage.textContent = t("The moderator token was not accepted", "主持存取碼不正確");
      }
    }
    // The creator may also have an event-scoped HttpOnly cookie.
    if (eventContext.hosted) await loadState();
  } catch (error) {
    if (error.status !== 404) loginMessage.textContent = connectionError();
  } finally {
    submit.disabled = false;
  }
}

void bootstrap();
