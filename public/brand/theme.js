(() => {
  const key = "call-in-theme";
  const root = document.documentElement;
  const system = matchMedia("(prefers-color-scheme: dark)");
  let preference;
  try {
    preference = localStorage.getItem(key);
  } catch {
    // Storage can be unavailable inside embedded dashboards.
  }

  function render() {
    const dark = preference === "dark" || (preference !== "light" && system.matches);
    root.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0e0e0e" : "#f6f5f0");
    for (const button of document.querySelectorAll("[data-theme-toggle]")) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "20");
      svg.setAttribute("height", "20");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("aria-hidden", "true");
      const icon = document.createElementNS(svg.namespaceURI, "path");
      icon.setAttribute("d", dark
        ? "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2.2 2.2m11.6 11.6L20 20M4 20l2.2-2.2M17.8 6.2 20 4"
        : "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z");
      svg.append(icon);
      button.replaceChildren(svg);
      button.setAttribute("aria-label", dark ? button.dataset.lightLabel : button.dataset.darkLabel);
    }
  }

  render();
  document.addEventListener("DOMContentLoaded", render);
  system.addEventListener("change", render);
  window.addEventListener("storage", (event) => {
    if (event.key !== key && event.key !== null) return;
    preference = event.newValue;
    render();
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest?.("[data-theme-toggle]")) return;
    preference = root.dataset.theme === "dark" ? "light" : "dark";
    render();
    try {
      localStorage.setItem(key, preference);
    } catch {}
  });
})();
