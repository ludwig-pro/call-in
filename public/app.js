import { eventApi, eventContext } from "./event-context.js";
import { reconcileRows, setText, watchLive } from "./live.js";

const form = document.querySelector("#question-form");
const nickname = document.querySelector("#nickname");
const question = document.querySelector("#question");
const submitButton = form.querySelector("button[type=submit]");
const submitLabel = form.querySelector("[data-submit-label]");
const counter = form.querySelector("[data-count]");
const sessionNote = document.querySelector("[data-session-note]");
const sessionHelp = document.querySelector("#session-help");
const message = document.querySelector("[data-message]");
const formView = document.querySelector("[data-form-view]");
const listView = document.querySelector("[data-list-view]");
const questionsRoot = document.querySelector("[data-questions]");
const cardTemplate = document.querySelector("#question-card");
const empty = document.querySelector("[data-empty]");
const sort = document.querySelector("[data-sort]");
const counts = document.querySelectorAll("[data-list-count]");
const listError = document.querySelector("[data-list-error]");
const retryButton = document.querySelector("[data-retry]");
const loadRetry = document.querySelector("[data-load-retry]");
const connection = document.querySelector("[data-connection]");
const listLink = document.querySelector("[data-show-list]");
const formLink = document.querySelector("[data-show-form]");
const wideLayout = window.matchMedia("(min-width: 800px)");
const eventTitle = document.querySelector("[data-event-title]");
const eventHeading = eventTitle.parentElement;
const rows = new Map();
const busyVotes = new Set();
if (eventContext.demo) {
  const home = document.querySelector(".audience-home");
  home.href = eventContext.eventBase + "/";
  home.querySelector("[data-home-label]").textContent = "Revenir à la démo de Call-in BordeauxJS";
}

let config;
let voterId;
let voterKey;
let personal;
let snapshot;
let snapshotVersion = 0;
let personalRequest = 0;
let loadingPersonal = false;
let snapshotError = false;
let personalError = false;
let sending = false;
let pendingId;
let lastSent = 0;
let cooldownTimer;
let view = location.hash === "#questions" ? "list" : "form";

for (const [field, error] of [
  [nickname, "Indiquez votre pseudo."],
  [question, "Votre question doit contenir au moins quatre caractères."],
]) {
  field.addEventListener("invalid", () => field.setCustomValidity(error));
  field.addEventListener("input", () => {
    field.setCustomValidity("");
    if (message.classList.contains("error") && config) setNotice("");
  });
}

question.addEventListener("input", updateCounter);
question.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault();
    if (!submitButton.disabled) form.requestSubmit();
  }
});

function updateCounter() {
  const remaining = question.maxLength - question.value.length;
  setText(counter, `${question.value.length} / ${question.maxLength}`);
  counter.classList.toggle("near-limit", remaining <= 20);
  setText(document.querySelector("#question-help"), remaining > 20
    ? "De 4 à 280 caractères."
    : remaining === 0 ? "Limite atteinte." : `${remaining} caractère${remaining > 1 ? "s" : ""} restant${remaining > 1 ? "s" : ""}.`);
}

for (const [link, target] of [[listLink, "list"], [formLink, "form"]]) {
  link.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (config) setNotice("");
    navigate(target);
  });
}
wideLayout.addEventListener("change", renderViews);
window.addEventListener("popstate", () => showView(location.hash === "#questions" ? "list" : "form"));
sort.addEventListener("change", renderQuestions);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitButton.disabled || sending || !voterId) return;
  if (!nickname.value.trim()) nickname.setCustomValidity("Indiquez votre pseudo.");
  const text = question.value.trim().replace(/\s+/g, " ");
  if (text.length < 4) question.setCustomValidity("Votre question doit contenir au moins quatre caractères.");
  if (!form.reportValidity()) return;
  sending = true;
  setNotice("");
  renderForm();
  const version = snapshotVersion;
  try {
    const { submission, snapshot: publicState } = await post("/question", { text, nickname: nickname.value.trim(), voterId });
    nickname.value = submission.nickname;
    nickname.readOnly = true;
    question.value = "";
    lastSent = Date.now();
    updateCounter();
    personal?.own.add(submission.id);
    pendingId = submission.visibility === "public" ? null : submission.id;
    setNotice(pendingId
      ? "Votre question a bien été envoyée. Elle apparaîtra dans la liste une fois publiée."
      : "Votre question a bien été envoyée.");
    if (version === snapshotVersion && Array.isArray(publicState?.questions)) applySnapshot(publicState);
    navigate("list");
    notifyOtherTabs();
    void refreshPersonal();
  } catch (error) {
    setNotice(questionError(error), true);
    resync();
  } finally {
    sending = false;
    renderForm();
  }
});

questionsRoot.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-question-id]");
  if (button && button.getAttribute("aria-disabled") !== "true") void toggleVote(button.dataset.questionId);
});
retryButton.addEventListener("click", resync);
loadRetry.addEventListener("click", loadEvent);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && voterId) resync();
});
window.addEventListener("storage", (event) => {
  if (voterKey && event.key === voterKey + ":updated") resync();
});

if (window.ResizeObserver) new window.ResizeObserver(fitEventTitle).observe(eventHeading);
void document.fonts?.ready.then(fitEventTitle);
renderViews();
updateCounter();
await loadEvent();

async function loadEvent() {
  loadRetry.hidden = true;
  setNotice("");
  try {
    const response = await fetch(eventApi("/config"), { cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("config unavailable");
    const next = await response.json();
    voterKey = next.eventId + ":live-deck-voter";
    voterId = navigator.locks
      ? await navigator.locks.request(voterKey + ":identity", initializeVoter).catch(initializeVoter)
      : initializeVoter();
    config = next;
    document.title = config.title + " · Questions du public";
    eventTitle.textContent = config.title;
    eventHeading.title = config.title;
    fitEventTitle();
    renderForm();
    void refreshPersonal();
    watchLive({
      onStatus(status) {
        connection.dataset.status = status;
        setText(connection, {
          online: "En direct", offline: "Hors ligne", reconnecting: "Reconnexion…",
        }[status] || "Connexion…");
        renderForm();
        if (snapshot) renderQuestions();
      },
      onMessage({ type, data }) {
        if (type === "snapshot") applySnapshot(data);
        if (type === "upvote") updateCount(data);
      },
      onFallback: refreshSnapshot,
      onReconnect: refreshPersonal,
    });
  } catch {
    setNotice("Impossible de charger l’événement. Vérifiez votre connexion et réessayez.", true);
    loadRetry.hidden = false;
  }
}

function initializeVoter() {
  const fresh = crypto.randomUUID();
  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      const store = window[name];
      const existing = store.getItem(voterKey);
      if (/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(existing)) return existing;
      store.setItem(voterKey, fresh);
      return fresh;
    } catch {
      // Private browsing can block one or both stores.
    }
  }
  setText(document.querySelector("#nickname-help"), "Stockage désactivé. Votre pseudo et vos soutiens ne seront pas mémorisés après actualisation.");
  return fresh;
}

function navigate(target) {
  if (view !== target) {
    history.pushState(null, "", location.pathname + location.search + (target === "list" ? "#questions" : "#poser"));
  }
  showView(target);
}

function showView(target) {
  view = target;
  renderViews();
  const title = document.querySelector(target === "list" ? "#list-title" : "#form-title");
  title.focus({ preventScroll: true });
  if (!wideLayout.matches || title.getBoundingClientRect().top < 0) {
    document.querySelector(".page").scrollIntoView?.({ block: "start" });
  }
}

function renderViews() {
  const showingList = view === "list";
  formView.hidden = !wideLayout.matches && showingList;
  listView.hidden = !wideLayout.matches && !showingList;
  listLink.removeAttribute("aria-current");
  formLink.removeAttribute("aria-current");
  (showingList ? listLink : formLink).setAttribute("aria-current", "true");
  renderQuestions();
}

function setNotice(text, error = false) {
  message.classList.toggle("error", error);
  setText(message, text);
  if (!text) pendingId = null;
}

function fitEventTitle() {
  eventHeading.style.removeProperty("font-size");
  const width = eventHeading.clientWidth;
  const titleWidth = eventTitle.getBoundingClientRect().width;
  if (!width || titleWidth <= width) return;
  const preferred = parseFloat(window.getComputedStyle(eventHeading).fontSize);
  const minimum = parseFloat(window.getComputedStyle(document.documentElement).fontSize) * .75;
  eventHeading.style.fontSize = Math.max(minimum, preferred * (width - 1) / titleWidth) + "px";
}

function renderForm() {
  window.clearTimeout(cooldownTimer);
  const mode = snapshot?.session?.mode || "open";
  const offline = navigator.onLine === false;
  const muted = personal?.participant?.questionState === "muted";
  const blocked = offline || muted || mode === "paused" || mode === "closed";
  const notes = {
    paused: "Les questions sont en pause. Vous pouvez préparer votre texte.",
    closed: "Les questions sont closes pour cet événement.",
    approval: "La modération vérifiera votre question avant sa publication.",
    slow: "Les envois sont espacés pour laisser la parole à tous.",
  };
  setText(sessionNote, offline ? "Hors ligne. Votre texte reste ici jusqu’à votre retour."
    : muted ? "Vous ne pouvez pas envoyer de question pour cet événement." : notes[mode] || "");
  const moderation = config?.moderation;
  const seconds = moderation?.enabled ? (mode === "slow"
    ? Math.max(moderation.slowModeSeconds, moderation.questionCooldownSeconds)
    : moderation.questionCooldownSeconds) : 0;
  const wait = Math.ceil((lastSent + seconds * 1000 - Date.now()) / 1000);
  const waiting = !blocked && wait > 0;
  if (waiting) cooldownTimer = window.setTimeout(renderForm, 1000);
  setText(sessionHelp, waiting ? `Prochain envoi possible dans ${wait} s.` : "");
  submitButton.disabled = !config || blocked || sending || waiting;
  submitButton.setAttribute("aria-busy", String(sending));
  setText(submitLabel, sending ? "Envoi en cours…" : "Envoyer");
  question.readOnly = sending;
  nickname.readOnly = sending || Boolean(personal?.participant) || Boolean(lastSent);
}

function renderQuestions() {
  const items = snapshot?.questions || [];
  for (const count of counts) {
    count.hidden = !snapshot;
    setText(count, String(items.length));
  }
  listError.hidden = !personalError && !snapshotError;
  setText(listError, snapshotError ? "Impossible de charger les questions. Réessayez dans un instant."
    : personalError ? "Impossible de vérifier vos soutiens. Réessayez dans un instant." : "");
  retryButton.hidden = listError.hidden;
  empty.hidden = items.length > 0 || snapshotError;
  setText(empty, snapshot ? "Aucune question publiée pour le moment. Posez la première !" : "Chargement des questions…");
  sort.disabled = items.length < 2;
  const ordered = sort.value === "popular"
    ? [...items].sort((a, b) => b.upvotes - a.upvotes || b.createdAt - a.createdAt)
    : items;
  const focused = document.activeElement;
  reconcileRows(questionsRoot, rows, ordered, createCard, renderCard);
  if (!listView.hidden && focused?.dataset?.questionId && document.activeElement !== focused) {
    (focused.isConnected ? focused : document.querySelector("#list-title")).focus({ preventScroll: true });
  }
}

function createCard(item) {
  const element = cardTemplate.content.firstElementChild.cloneNode(true);
  const vote = element.querySelector(".vote");
  vote.dataset.questionId = item.id;
  return { element, vote, label: vote.querySelector("span"), text: element.querySelector("p"), author: element.querySelector("small") };
}

function renderCard(row, item) {
  const { vote } = row;
  const own = Boolean(personal?.own.has(item.id));
  const supported = Boolean(personal?.supported.has(item.id));
  const busy = busyVotes.has(item.id);
  const disabled = !personal || busy || own || navigator.onLine === false;
  if (row.upvotes === item.upvotes && row.own === own && row.supported === supported &&
      row.busy === busy && row.disabled === disabled && row.nickname === item.nickname && row.body === item.text) return;
  Object.assign(row, { upvotes: item.upvotes, own, supported, busy, disabled, nickname: item.nickname, body: item.text });
  setText(row.text, item.text);
  setText(row.author, item.nickname);
  vote.setAttribute("aria-pressed", String(supported));
  vote.setAttribute("aria-disabled", String(disabled));
  vote.setAttribute("aria-busy", String(busy));
  vote.classList.toggle("own", own);
  setText(row.label, `${own ? "Votre question" : supported ? "Soutenu" : "Soutenir"} · ${item.upvotes}`);
  const action = own ? "Vous ne pouvez pas soutenir votre propre question."
    : `${supported ? "Retirer votre soutien à la question" : "Question"} de ${item.nickname} — ${item.text}`;
  vote.setAttribute("aria-label", `${row.label.textContent} soutien${item.upvotes > 1 ? "s" : ""}. ${action}`);
}

function resync() {
  void refreshPersonal();
  void refreshSnapshot();
}

async function refreshPersonal() {
  if (!voterId) return;
  const request = ++personalRequest;
  loadingPersonal = true;
  try {
    const data = await post("/me", { voterId });
    if (request !== personalRequest) return;
    if (!Array.isArray(data.questions) || !Array.isArray(data.upvotedQuestionIds)) throw new Error("invalid participant");
    personal = {
      participant: data.participant,
      own: new Set(data.questions.map((item) => item.id)),
      supported: new Set(data.upvotedQuestionIds),
    };
    personalError = false;
    if (data.participant) nickname.value = data.participant.alias;
  } catch {
    if (request !== personalRequest) return;
    personal = null;
    personalError = true;
  } finally {
    if (request === personalRequest) loadingPersonal = false;
  }
  renderForm();
  renderQuestions();
}

async function refreshSnapshot() {
  const version = snapshotVersion;
  try {
    const response = await fetch(eventApi("/state"), { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("snapshot unavailable");
    const data = await response.json();
    if (!Array.isArray(data.questions)) throw new Error("invalid snapshot");
    if (version === snapshotVersion) applySnapshot(data);
  } catch {
    if (version !== snapshotVersion) return;
    snapshotError = true;
    renderQuestions();
  }
}

function applySnapshot(data) {
  const restored = snapshot && data.questions.some((item) => !rows.has(item.id) && item.upvotes > 0);
  snapshot = data;
  snapshotVersion++;
  snapshotError = false;
  if (pendingId && data.questions.some((item) => item.id === pendingId)) {
    pendingId = null;
    setNotice("Votre question est publiée.");
  }
  renderForm();
  renderQuestions();
  if (restored && !loadingPersonal) void refreshPersonal();
}

function updateCount({ questionId, upvotes }) {
  const item = snapshot?.questions.find((entry) => entry.id === questionId);
  if (!item || !Number.isSafeInteger(upvotes) || upvotes < 0 || upvotes === item.upvotes) return;
  item.upvotes = upvotes;
  snapshotVersion++;
  if (sort.value === "popular") renderQuestions();
  else renderCard(rows.get(item.id), item);
}

async function toggleVote(questionId) {
  const item = snapshot?.questions.find((entry) => entry.id === questionId);
  if (!item || !personal || busyVotes.has(questionId) || personal.own.has(questionId)) return;
  const desired = !personal.supported.has(questionId);
  busyVotes.add(questionId);
  if (message.classList.contains("error")) setNotice("");
  renderCard(rows.get(questionId), item);
  const execute = async () => {
    const version = snapshotVersion;
    // The setter is idempotent even if a second tab requests the same state.
    const result = await post("/upvote", { questionId, voterId, supported: desired, compact: true });
    const legacy = Array.isArray(result.questions);
    if (!legacy && (result.questionId !== questionId || result.supported !== desired)) throw new Error("unconfirmed vote");
    if (personal) {
      if (desired) personal.supported.add(questionId);
      else personal.supported.delete(questionId);
    }
    if (version === snapshotVersion) {
      if (legacy) applySnapshot(result);
      else updateCount(result);
    }
    // Supersede a /me request started before the vote was confirmed.
    if (loadingPersonal || !personal) void refreshPersonal();
    notifyOtherTabs();
  };
  try {
    if (navigator.locks) await navigator.locks.request(voterKey + ":vote:" + questionId, execute);
    else await execute();
  } catch (error) {
    setNotice(voteError(error), true);
    await Promise.all([refreshPersonal(), refreshSnapshot()]);
  } finally {
    busyVotes.delete(questionId);
    const current = snapshot?.questions.find((entry) => entry.id === questionId);
    if (current) renderCard(rows.get(questionId), current);
  }
}

function notifyOtherTabs() {
  try {
    localStorage.setItem(voterKey + ":updated", crypto.randomUUID());
  } catch {
    // The live connection and foreground refresh also reconcile the state.
  }
}

async function post(path, data) {
  const response = await fetch(eventApi(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "request failed");
  return result;
}
function questionError(error) {
  const text = String(error?.message || error);
  if (text.includes("question limit")) return "Vous avez atteint le nombre maximal de questions pour cet événement.";
  if (text.includes("cooldown") || text.includes("rate limit")) return "Patientez un peu avant d’envoyer une autre question.";
  if (text.includes("paused")) return "Les questions sont temporairement en pause.";
  if (text.includes("closed")) return "Cet événement est terminé.";
  if (text.includes("access is limited")) return "Vous ne pouvez pas envoyer de question pour cet événement.";
  if (text.includes("alias")) return "Indiquez votre pseudo.";
  if (text.includes("question too short")) return "Votre question doit contenir au moins quatre caractères.";
  return "L’envoi a échoué. Réessayez dans un instant.";
}

function voteError(error) {
  const text = String(error?.message || error);
  if (text.includes("own question")) return "Vous ne pouvez pas soutenir votre propre question.";
  if (text.includes("question not found")) return "Cette question n’est plus disponible.";
  return "Votre soutien n’a pas pu être confirmé. Vérifiez la liste avant de réessayer.";
}
