export function wireFullscreen(button) {
  if (!button) return;
  if (!document.fullscreenEnabled || !document.documentElement.requestFullscreen) {
    button.hidden = true;
    return;
  }
  const enterLabel = button.textContent;
  const lang = document.documentElement.lang;
  const exitLabel = lang.startsWith("fr") ? "Quitter le plein écran" : lang.startsWith("zh") ? "退出全螢幕" : "Exit fullscreen";
  function sync() {
    button.textContent = document.fullscreenElement ? exitLabel : enterLabel;
    button.setAttribute("aria-pressed", String(Boolean(document.fullscreenElement)));
  }
  document.addEventListener("fullscreenchange", sync);
  button.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      sync();
      button.textContent = lang.startsWith("fr") ? "Plein écran indisponible" : lang.startsWith("zh") ? "無法使用全螢幕" : "Fullscreen unavailable";
      window.setTimeout(sync, 2400);
    }
  });
  sync();
}
