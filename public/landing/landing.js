const demoShell = document.querySelector("[data-demo-shell]");
const creatorPanel = document.querySelector("[data-create-panel]");
const creatorTitle = creatorPanel?.querySelector('input[name="title"]');
let opener;

document.querySelectorAll("[data-copy-text]").forEach((button) => {
  button.addEventListener("click", async () => {
    const copyValue = button.closest("[data-copy-scope]")?.querySelector("[data-copy-value]")?.textContent?.trim();
    if (!copyValue) return;
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(copyValue);
      button.textContent = button.dataset.copied || "Copied";
    } catch {
      button.textContent = button.dataset.failed || "Select the prompt to copy";
    }
    setTimeout(() => { button.textContent = original; }, 1800);
  });
});

document.querySelectorAll("[data-open-creator]").forEach((button) => {
  button.addEventListener("click", () => openCreator(true, button));
});

document.querySelectorAll('a[href="#create"]:not([data-create-another])').forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openCreator(true, link);
  });
});

document.querySelectorAll("[data-close-creator]").forEach((button) => {
  button.addEventListener("click", () => {
    creatorPanel.hidden = true;
    demoShell.hidden = false;
    history.pushState(null, "", "#try");
    const target = opener || demoShell.querySelector("[data-open-creator]");
    target?.focus({ preventScroll: true });
    (target || demoShell).scrollIntoView({ block: "center" });
  });
});

window.addEventListener("hashchange", () => {
  if (location.hash === "#create") openCreator(false);
});

if (location.hash === "#create") requestAnimationFrame(() => openCreator(false));

function openCreator(updateHash, trigger) {
  if (!demoShell || !creatorPanel) return;
  if (trigger) opener = trigger;
  demoShell.hidden = true;
  creatorPanel.hidden = false;
  if (updateHash && location.hash !== "#create") history.pushState(null, "", "#create");
  creatorTitle?.focus({ preventScroll: true });
  creatorPanel.scrollIntoView({ block: "start" });
}
