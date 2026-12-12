import { creationHeaders } from "./creation-check.js";
import { wireEventDeletion } from "../delete-event.js";

const form = document.querySelector("[data-create-form]");
const createPanel = document.querySelector("[data-create-panel]");
const message = document.querySelector("[data-create-message]");
const receipt = document.querySelector("[data-receipt]");
const deletedEvent = document.querySelector("[data-deleted-event]");
const fileInput = form.querySelector('input[name="deckFile"]');
const urlInput = form.querySelector('input[name="deckUrl"]');
const fileLabel = document.querySelector("[data-file-label]");
const fileLabelDefault = fileLabel.textContent;
const dropZone = document.querySelector("[data-drop-zone]");
const submit = form.querySelector("button[type=submit]");
const close = document.querySelector("[data-close-creator]");
const title = form.querySelector("input[name=title]");
const tabs = Array.from(form.querySelectorAll("[data-source-tab]"));
const french = document.documentElement.lang.startsWith("fr");
const english = document.documentElement.lang.startsWith("en");
const t = (en, zh, fr) => french ? fr : english ? en : zh;
let receiptLinks = {};
let createdEvent;
const copyDefault = new Map();
const copyTimers = new Map();
const startTitle = document.querySelector(".start-card h3");
const startDescription = document.querySelector(".start-card p");
const startTitleDefault = startTitle.textContent;
const startDescriptionDefault = startDescription.textContent;
const initialSourceMode = document.querySelector('[data-source-tab][aria-selected="true"]')?.dataset.sourceTab || "upload";
let sourceMode = initialSourceMode;

tabs.forEach((tab, index) => {
  const panel = form.querySelector(`[data-source-panel="${tab.dataset.sourceTab}"]`);
  tab.id ||= `tab-${tab.dataset.sourceTab}`;
  panel.id ||= `source-${tab.dataset.sourceTab}`;
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", tab.id);
  tab.setAttribute("aria-controls", panel.id);
  tab.addEventListener("click", () => setSourceMode(tab.dataset.sourceTab));
  tab.addEventListener("keydown", (event) => {
    let next;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
    else return;
    event.preventDefault();
    tabs[next].click();
    tabs[next].focus();
  });
});

form.addEventListener("input", clearError);
fileInput.addEventListener("change", () => updateFileLabel(fileInput.files?.[0]));
for (const eventName of ["dragenter", "dragover"]) {
  dropZone.addEventListener(eventName, (event) => { event.preventDefault(); dropZone.classList.add("is-dragging"); });
}
for (const eventName of ["dragleave", "drop"]) {
  dropZone.addEventListener(eventName, (event) => { event.preventDefault(); dropZone.classList.remove("is-dragging"); });
}
dropZone.addEventListener("drop", (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (!file || fileInput.disabled) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  fileInput.files = transfer.files;
  updateFileLabel(file);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled || !receipt.hidden) return;
  clearError();
  const data = new FormData(form);
  if (!title.value.trim()) {
    title.focus();
    return showError(t("Add an event title.", "請填寫活動名稱。", "Ajoutez un titre à l’événement."));
  }
  data.set("title", title.value.trim());
  const file = fileInput.files?.[0];
  if (sourceMode === "upload") {
    data.delete("deckUrl");
    if (!file) return showError(t("Choose a PDF to upload.", "請選擇要上傳的 PDF。", "Choisissez un PDF à importer."));
    if (file.size === 0) return showError(t("The PDF is empty.", "PDF 是空的。", "Le fichier PDF est vide."));
    if (file.size > 20 * 1024 * 1024) return showError(t("The PDF must be 20MB or smaller.", "PDF 不能超過 20MB。", "Le PDF ne doit pas dépasser 20 Mo."));
    if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") return showError(t("Choose a PDF file.", "請選擇 PDF 檔案。", "Choisissez un fichier PDF."));
  } else if (sourceMode === "url") {
    data.delete("deckFile");
    const deckUrl = normalizeDeckUrl(String(data.get("deckUrl") || ""));
    if (!deckUrl) return showError(t("Paste your deck URL.", "請貼上簡報網址。", "Collez l’adresse de votre présentation."));
    data.set("deckUrl", deckUrl);
  } else {
    data.delete("deckFile");
    data.delete("deckUrl");
  }
  setCreating(true);
  message.textContent = t(sourceMode === "upload" ? "Uploading your PDF and creating the event…" : "Creating your event…", sourceMode === "upload" ? "正在上傳 PDF 並建立叩應…" : "正在建立叩應…", sourceMode === "upload" ? "Import du PDF et création de l’événement…" : "Création de l’événement…");
  try {
    const progress = message.textContent;
    const headers = await creationHeaders(form, () => {
      message.textContent = t("Verifying…", "正在驗證…", "Vérification anti-robot en cours…");
    });
    message.textContent = progress;
    const response = await fetch("/api/events", { method: "POST", headers, body: data, signal: AbortSignal.timeout(120000) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || t("The event was not created", "叩應沒有建立成功", "L’événement n’a pas été créé"));
    showReceipt(result);
  } catch (error) {
    showError(humanError(error));
  } finally {
    setCreating(false);
  }
});

document.querySelectorAll("[data-copy]").forEach((button) => {
  copyDefault.set(button, button.textContent);
  button.setAttribute("aria-live", "polite");
  button.addEventListener("click", async () => {
    const value = receiptLinks[button.dataset.copy];
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (value !== receiptLinks[button.dataset.copy]) return;
      clearTimeout(copyTimers.get(button));
      button.textContent = t("Copied", "已複製", "Lien copié");
      button.classList.add("copied");
      copyTimers.set(button, setTimeout(() => resetCopy(button), 1600));
    } catch {
      if (value !== receiptLinks[button.dataset.copy]) return;
      resetCopy(button);
      button.textContent = t("Copy the link above", "請長按上方連結複製", "Copiez le lien ci-dessus");
    }
  });
});

document.querySelectorAll('[data-create-another], [data-open-creator], a[href="#create"]').forEach((link) => {
  link.addEventListener("click", (event) => {
    if (receipt.hidden && (!deletedEvent || deletedEvent.hidden)) return;
    event.preventDefault();
    form.reset();
    clearReceipt();
    updateFileLabel(null);
    message.textContent = "";
    setSourceMode(initialSourceMode);
    if (deletedEvent) deletedEvent.hidden = true;
    createPanel.hidden = false;
    if (location.hash !== "#create") history.pushState(null, "", "#create");
    createPanel.scrollIntoView({ block: "start" });
    title.focus({ preventScroll: true });
  });
});

const deletePanel = receipt.querySelector("[data-event-delete]");
if (deletePanel) {
  wireEventDeletion(deletePanel, () => ({
    title: createdEvent.title,
    apiBase: `/api/events/${createdEvent.eventId}`,
    token: new URLSearchParams(new URL(receiptLinks.setup).hash.slice(1)).get("access"),
  }), () => {
    clearReceipt();
    deletedEvent.hidden = false;
    deletedEvent.querySelector("h2").focus();
  });
}

function resetCopy(button) {
  clearTimeout(copyTimers.get(button));
  copyTimers.delete(button);
  button.classList.remove("copied");
  button.textContent = copyDefault.get(button);
}

function clearReceipt() {
  receipt.hidden = true;
  receiptLinks = {};
  createdEvent = null;
  receipt.querySelectorAll("a[target]").forEach((link) => link.removeAttribute("href"));
  receipt.querySelector("[data-audience-qr]").removeAttribute("src");
  for (const button of copyDefault.keys()) resetCopy(button);
}

function setCreating(busy) {
  // Keep the Turnstile widget interactive while the submitted fields are locked.
  submit.disabled = busy;
  if (close) close.disabled = busy;
  tabs.forEach((tab) => { tab.disabled = busy; });
  title.readOnly = busy;
  form.querySelector("textarea").readOnly = busy;
  fileInput.disabled = busy || sourceMode !== "upload";
  urlInput.disabled = busy || sourceMode !== "url";
}

function setSourceMode(mode) {
  clearError();
  sourceMode = mode === "url" || mode === "none" ? mode : "upload";
  tabs.forEach((tab) => {
    const selected = tab.dataset.sourceTab === sourceMode;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll("[data-source-panel]").forEach((panel) => { panel.hidden = panel.dataset.sourcePanel !== sourceMode; });
  fileInput.disabled = sourceMode !== "upload";
  urlInput.disabled = sourceMode !== "url";
}

function updateFileLabel(file) {
  clearError();
  fileLabel.textContent = file ? `${file.name} · ${formatBytes(file.size)}` : fileLabelDefault;
}

function showReceipt(result) {
  createdEvent = { eventId: result.eventId, title: result.title };
  receiptLinks.audience = result.audienceUrl;
  receiptLinks.setup = result.setupUrl;
  receiptLinks.moderator = result.moderatorUrl;
  document.querySelector("[data-receipt-title]").textContent = t(`${result.title} is ready`, `${result.title} 已建立`, `${result.title} est prêt`);
  setLink("[data-presenter-link]", result.presenterUrl);
  setLink("[data-audience-link]", result.audienceUrl, shortUrl(result.audienceUrl));
  setLink("[data-setup-link]", result.setupUrl);
  setLink("[data-moderator-link]", result.moderatorUrl);
  document.querySelector("[data-audience-qr]").src = `/api/events/${result.eventId}/qr.svg`;
  startTitle.textContent = result.deckMode === "none" ? t("Follow live questions", "查看即時問題", "Suivre les questions en direct") : startTitleDefault;
  startDescription.textContent = result.deckMode === "none" ? t("Open the live dashboard for this event.", "開啟這場活動的即時看板。", "Ouvrez le tableau de bord de l’événement.") : startDescriptionDefault;
  const expiryDate = new Date(result.expiresAt);
  document.querySelector("[data-expiry]").textContent = french
    ? `Cet événement${result.deckMode === "upload" ? " et le PDF importé seront supprimés" : " sera supprimé"} automatiquement le ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short" }).format(expiryDate)}.`
    : english
    ? `This event${result.deckMode === "upload" ? " and its uploaded deck" : ""} will be deleted automatically on ${new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short" }).format(expiryDate)}.`
    : `這場叩應${result.deckMode === "upload" ? "與上傳的簡報" : ""}會在 ${new Intl.DateTimeFormat("zh-TW", { dateStyle: "long", timeStyle: "short" }).format(expiryDate)} 自動刪除。`;
  createPanel.hidden = true;
  receipt.hidden = false;
  const heading = receipt.querySelector("[data-receipt-title]");
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  receipt.scrollIntoView({ block: "start" });
}

function setLink(selector, href, label) { const link = document.querySelector(selector); link.href = href; if (label) link.textContent = label; }
function clearError() {
  if (message.classList.contains("error")) message.textContent = "";
  message.classList.remove("error");
}
function showError(value) {
  message.classList.add("error");
  message.textContent = value;
}
function normalizeDeckUrl(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  let parsed;
  try { parsed = new URL(trimmed); } catch { return trimmed; }
  const slides = parsed.pathname.match(/^\/presentation\/d\/(e\/)?([A-Za-z0-9_-]+)(?:\/|$)/);
  if (parsed.origin === "https://docs.google.com" && !parsed.username && !parsed.password && slides) return `https://docs.google.com/presentation/d/${slides[1] || ""}${slides[2]}/${slides[1] ? "pubembed" : "embed"}?start=false&loop=false&delayms=3000`;
  return parsed.toString();
}
function shortUrl(value) { return value.replace(/^https?:\/\//, "").replace(/\/$/, ""); }
function formatBytes(value) { return value < 1024 * 1024 ? `${Math.ceil(value / 1024)} ${french ? "Ko" : "KB"}` : `${(value / 1024 / 1024).toFixed(1)} ${french ? "Mo" : "MB"}`; }
function humanError(error) {
  const text = String(error?.message || error);
  if (text.includes("verification")) return t("Verification failed. Please try again.", "驗證失敗，請再試一次。", "La vérification anti-robot a échoué. Réessayez dans un instant.");
  if (text.includes("20 MB") || text.includes("too large")) return t("The PDF must be 20MB or smaller.", "PDF 不能超過 20MB。", "Le PDF ne doit pas dépasser 20 Mo.");
  if (text.includes("valid PDF") || text.includes("must be a PDF")) return t("That file is not a valid PDF.", "這個檔案不是有效的 PDF。", "Ce fichier n’est pas un PDF valide.");
  if (text.includes("HTTPS")) return t("The deck URL must use https://", "簡報網址需要使用 https://", "L’adresse doit commencer par https://");
  if (text.includes("complete web address")) return t("Paste a complete URL, such as https://…", "請貼上完整的簡報網址，例如 https://…", "Collez une adresse complète, par exemple https://…");
  if (text.includes("creation limit") || text.includes("upload limit")) return t("Call-in is busy right now. Try again later.", "目前建立叩應的人比較多，請稍後再試。", "Le service est occupé. Réessayez plus tard.");
  if (text.includes("title")) return t("Add an event title.", "請填寫活動名稱。", "Ajoutez un titre à l’événement.");
  return t("The event was not created. Check the deck and try again.", "叩應沒有建立成功，請檢查簡報後再試一次。", "L’événement n’a pas été créé. Vérifiez la présentation et réessayez.");
}

setSourceMode(initialSourceMode);
