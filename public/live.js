import { eventApi } from "./event-context.js";

// A connection starts with a complete snapshot, then carries absolute vote
// counts. HTTP is a fallback for slow handshakes or networks that block WS.
export function watchLive({ onStatus, onMessage, onFallback, onReconnect }) {
  const url = new URL(eventApi("/live"), location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("updates", "compact");
  let socket;
  let retry;
  let fallback;
  let timeout;
  let probe;
  let lastMessage;
  let failures = 0;
  let opened = false;
  let active = true;
  let ready = false;

  // A phone can change Wi-Fi networks without reporting a closed socket.
  // Only probe quiet, foreground rooms. Cloudflare answers without waking the room.
  function checkConnection() {
    window.clearTimeout(probe);
    if (!active || !ready || document.hidden) return;
    const remaining = 45000 - (Date.now() - lastMessage);
    if (remaining > 0) {
      probe = window.setTimeout(checkConnection, remaining);
      return;
    }
    try {
      socket.send("ping");
      probe = window.setTimeout(disconnect, 10000);
    } catch {
      disconnect();
    }
  }

  function poll() {
    if (!active || ready || !onFallback) return;
    if (!document.hidden && navigator.onLine !== false) onFallback();
    fallback = window.setTimeout(poll, 12000);
  }

  function disconnected() {
    ready = false;
    window.clearTimeout(timeout);
    window.clearTimeout(probe);
    if (!active) return;
    if (navigator.onLine === false) {
      onStatus("offline");
      return;
    }
    onStatus("reconnecting");
    // Stagger reconnects when a room full of phones regains Wi-Fi together.
    const delay = Math.min(20000, 800 * 2 ** Math.min(failures++, 5));
    retry = window.setTimeout(connect, delay * (.8 + Math.random() * .4));
    if (!fallback && onFallback) fallback = window.setTimeout(poll, 1000);
  }

  function disconnect() {
    window.clearTimeout(retry);
    window.clearTimeout(fallback);
    fallback = null;
    const previous = socket;
    socket = null;
    previous?.close();
    disconnected();
  }

  function connect() {
    if (!active || socket) return;
    if (navigator.onLine === false) return onStatus("offline");
    if (document.hidden && failures) return;
    window.clearTimeout(retry);
    if (!fallback && onFallback) fallback = window.setTimeout(poll, 1000);
    let current;
    try {
      current = new WebSocket(url.href);
    } catch {
      disconnected();
      return;
    }
    socket = current;
    timeout = window.setTimeout(disconnect, 12000);
    current.addEventListener("open", () => {
      if (current !== socket) return;
      if (opened) onReconnect?.();
      opened = true;
    });
    current.addEventListener("message", (event) => {
      if (current !== socket) return;
      lastMessage = Date.now();
      if (event.data === "pong") {
        checkConnection();
        return;
      }
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message?.type === "snapshot") {
        if (!Array.isArray(message.data?.questions)) return;
        if (!ready) {
          window.clearTimeout(timeout);
          window.clearTimeout(fallback);
          fallback = null;
          ready = true;
          failures = 0;
          checkConnection();
          onStatus("online");
        }
      } else if (!ready || !message?.data) {
        return;
      }
      onMessage(message);
    });
    current.addEventListener("error", () => current.close());
    current.addEventListener("close", (event) => {
      if (current !== socket) return;
      socket = null;
      if (event.code === 4004) {
        active = false;
        disconnect();
        location.reload();
        return;
      }
      disconnected();
    });
  }

  window.addEventListener("pagehide", () => {
    active = false;
    disconnect();
  });
  window.addEventListener("pageshow", () => {
    active = true;
    connect();
  });
  window.addEventListener("offline", disconnect);
  window.addEventListener("online", connect);
  document.addEventListener("visibilitychange", () => {
    checkConnection();
    if (!document.hidden) connect();
  });
  connect();
}

// Reconcile by question ID. Unchanged rows (including focus, open selects and
// text selection) survive live updates, even when a new row arrives first.
export function reconcileRows(root, rows, items, create, update) {
  const ids = new Set(items.map((item) => item.id));
  for (const [id, row] of rows) {
    if (!ids.has(id)) {
      row.element.remove();
      rows.delete(id);
    }
  }
  let cursor = root.firstElementChild;
  items.forEach((item, index) => {
    let row = rows.get(item.id);
    if (!row) {
      row = create(item);
      rows.set(item.id, row);
    }
    update(row, item, index);
    if (row.element !== cursor) {
      if (root.moveBefore && row.element.parentNode === root) root.moveBefore(row.element, cursor);
      else root.insertBefore(row.element, cursor);
    }
    cursor = row.element.nextElementSibling;
  });
}

export function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}
