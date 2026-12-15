import { renderQrSvg } from "./qr.js";
import {
  DEFAULT_SIGNAL_URL,
  PAIRING_TTL_SECONDS,
  formatPairCode,
  randomHex
} from "./protocol.js";
import { AuraWebRtcClient } from "./webrtc.js";

const $ = id => document.getElementById(id);

// Persisted preferences (signaling URL + direct-only toggle)
const STORAGE_KEY = "aura_link_settings_v1";
function loadSettings() {
  const params = new URLSearchParams(window.location.search);
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {}
  return {
    signalUrl: params.get("signal") || saved.signalUrl || DEFAULT_SIGNAL_URL,
    directOnly: saved.directOnly !== undefined ? Boolean(saved.directOnly) : true
  };
}

function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {}
}

let settings = loadSettings();
const client = new AuraWebRtcClient(settings);

let activeRequestId = null;
let activeAssistantEl = null;
let activeRawText = "";
let activeStatsEl = null;
let streamStartTime = 0;
let firstTokenTime = 0;
let tokenChunks = 0;
let needsReset = false;
let showingCode = false;
let currentCode = "";
let qrCountdown = PAIRING_TTL_SECONDS;
let qrTimerId = null;

// --- Safe lightweight Markdown renderer (no external deps, XSS-safe) ---
function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
}

function renderMarkdown(raw, streaming = false) {
  const parts = raw.split(/```/);
  let html = "";

  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      // Fenced code block
      const nl = parts[i].indexOf("\n");
      const lang = nl === -1 ? "" : parts[i].slice(0, nl).trim();
      const code = nl === -1 ? parts[i] : parts[i].slice(nl + 1);
      html += `<div class="code-block"><div class="code-block-head"><span>${escapeHtml(lang || "code")}</span><button type="button" class="btn-link btn-sm copy-code-btn">Copy</button></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
    } else {
      const blocks = parts[i].split(/\n{2,}/);
      for (const block of blocks) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        const lines = trimmed.split("\n");
        if (lines.every(l => /^[-*]\s+/.test(l))) {
          html += "<ul>" + lines.map(l => `<li>${renderInline(l.replace(/^[-*]\s+/, ""))}</li>`).join("") + "</ul>";
        } else if (lines.every(l => /^>\s?/.test(l))) {
          html += `<blockquote style="margin:6px 0;padding:4px 12px;border-left:3px solid var(--mint);color:var(--muted)">${lines.map(l => renderInline(l.replace(/^>\s?/, ""))).join("<br>")}</blockquote>`;
        } else {
          html += `<p>${lines.map(renderInline).join("<br>")}</p>`;
        }
      }
    }
  }

  if (streaming) {
    html += `<span class="cursor" aria-hidden="true"></span>`;
  }
  return html || (streaming ? `<span class="cursor" aria-hidden="true"></span>` : "");
}

// --- View transitions ---
function showPairView() {
  $("view-pair").hidden = false;
  $("view-chat").hidden = true;
  $("connection-pill").hidden = true;
  $("btn-new-chat").hidden = true;
  $("btn-disconnect").hidden = true;
  $("site-footer").hidden = false;
}

function showChatView({ deviceName, modelName, transport }) {
  stopQrTimer();
  $("view-pair").hidden = true;
  $("view-chat").hidden = false;
  $("connection-pill").hidden = false;
  $("btn-new-chat").hidden = false;
  $("btn-disconnect").hidden = false;
  $("site-footer").hidden = true;

  $("conn-label").textContent = deviceName || "Connected";
  $("conn-model").textContent = modelName || "Local Model";
  $("conn-transport").textContent = transport || "Direct P2P";
  $("info-device-name").textContent = deviceName || "Android phone";
  $("empty-sub").textContent = `Powered by ${modelName || "your phone"} on ${deviceName || "Android"}. Replies stream directly to this tab.`;
  $("prompt-input").focus();
}

function setNotice(text) {
  const el = $("chat-notice");
  if (!text) {
    el.hidden = true;
    el.textContent = "";
  } else {
    el.hidden = false;
    el.textContent = text;
  }
}

function setComposerBusy(busy) {
  $("btn-send").hidden = busy;
  $("btn-stop").hidden = !busy;
  $("btn-new-chat").disabled = busy;
  $("btn-send").disabled = busy || needsReset;
  $("conn-dot").classList.toggle("busy", busy);
}

// --- QR Countdown ---
function startQrTimer() {
  stopQrTimer();
  qrCountdown = PAIRING_TTL_SECONDS;
  updateQrTimerLabel();
  qrTimerId = setInterval(() => {
    qrCountdown--;
    if (qrCountdown <= 0) {
      client.startPairing();
      return;
    }
    updateQrTimerLabel();
  }, 1000);
}

function stopQrTimer() {
  if (qrTimerId) {
    clearInterval(qrTimerId);
    qrTimerId = null;
  }
}

function updateQrTimerLabel() {
  const m = Math.floor(qrCountdown / 60);
  const s = String(qrCountdown % 60).padStart(2, "0");
  $("qr-timer").textContent = `Refreshes in ${m}:${s}`;
}

// --- Chat message DOM helpers ---
function appendMessage(role, initialText = "") {
  $("empty-state").hidden = true;

  const article = document.createElement("article");
  article.className = `msg ${role}`;

  const header = document.createElement("div");
  header.className = "msg-header";

  const roleEl = document.createElement("span");
  roleEl.className = "msg-role";
  roleEl.textContent = role === "user" ? "You" : "AURA";

  const statsEl = document.createElement("span");
  statsEl.className = "msg-stats";

  header.append(roleEl, statsEl);

  const bodyEl = document.createElement("div");
  bodyEl.className = "msg-body";
  if (role === "user") {
    bodyEl.textContent = initialText;
  } else {
    bodyEl.innerHTML = renderMarkdown(initialText, true);
  }

  article.append(header, bodyEl);
  $("messages").append(article);
  scrollToBottom();
  return { bodyEl, statsEl };
}

function scrollToBottom(force = true) {
  const nearBottom = document.documentElement.scrollHeight - window.innerHeight - window.scrollY < 220;
  if (force || nearBottom) {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
  }
}

// Copy button delegation for code blocks
$("messages").addEventListener("click", async event => {
  const btn = event.target.closest(".copy-code-btn");
  if (!btn) return;
  const code = btn.closest(".code-block")?.querySelector("code")?.textContent || "";
  try {
    await navigator.clipboard.writeText(code);
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = "Copy"; }, 1400);
  } catch {}
});

// --- Client event wiring ---
client.addEventListener("pairing_ready", ({ detail }) => {
  $("offline-banner").hidden = true;
  $("qr-container").innerHTML = renderQrSvg(detail.pairingUri);
  currentCode = detail.pairCode;
  $("manual-code").textContent = formatPairCode(detail.pairCode);
  $("info-session-id").textContent = detail.sessionId;
  startQrTimer();
});

client.addEventListener("status", ({ detail }) => {
  $("pair-status-text").textContent = detail.text;
  $("pair-dot").classList.toggle("warn", detail.state === "rejected");
});

client.addEventListener("signal_error", ({ detail }) => {
  $("pair-status-text").textContent = "Signaling offline";
  $("pair-dot").classList.add("warn");
  $("offline-reason").textContent = detail.message;
  $("offline-banner").hidden = false;
});

client.addEventListener("ice_state", ({ detail }) => {
  $("info-ice-state").textContent = detail.state;
});

client.addEventListener("connected", ({ detail }) => {
  setNotice("");
  showChatView(detail);
});

client.addEventListener("hello", ({ detail }) => {
  if (detail.deviceName) $("conn-label").textContent = detail.deviceName;
  if (detail.modelName || detail.modelId) {
    $("conn-model").textContent = detail.modelName || detail.modelId;
  }
});

client.addEventListener("disconnected", ({ detail }) => {
  activeRequestId = null;
  activeAssistantEl = null;
  setComposerBusy(false);
  showPairView();
  $("pair-status-text").textContent = detail.reason || "Disconnected";
  $("pair-dot").classList.add("warn");
});

client.addEventListener("message", ({ detail }) => {
  if (detail.type === "delta" && detail.requestId === activeRequestId && activeAssistantEl) {
    if (!firstTokenTime) firstTokenTime = performance.now();
    tokenChunks++;
    activeRawText += detail.content || "";
    activeAssistantEl.innerHTML = renderMarkdown(activeRawText, true);
    scrollToBottom(false);
    return;
  }

  if (detail.type === "done" && detail.requestId === activeRequestId) {
    if (activeAssistantEl) {
      activeAssistantEl.innerHTML = renderMarkdown(activeRawText, false);
    }
    if (activeStatsEl) {
      const totalMs = detail.stats?.totalMs ?? Math.round(performance.now() - streamStartTime);
      const ttftMs = detail.stats?.ttftMs ?? (firstTokenTime ? Math.round(firstTokenTime - streamStartTime) : null);
      const parts = [];
      if (ttftMs !== null) parts.push(`TTFT ${(ttftMs / 1000).toFixed(2)}s`);
      parts.push(`${(totalMs / 1000).toFixed(1)}s`);
      activeStatsEl.textContent = parts.join(" · ");
    }
    if (detail.finishReason === "length") {
      needsReset = true;
      setNotice("Context limit reached. Start a new chat to continue.");
    } else if (detail.finishReason === "cancelled") {
      setNotice("Generation stopped.");
    }
    activeRequestId = null;
    activeAssistantEl = null;
    activeStatsEl = null;
    setComposerBusy(false);
    return;
  }

  if (detail.type === "error") {
    if (activeAssistantEl) {
      activeAssistantEl.innerHTML = renderMarkdown(activeRawText || "_Generation interrupted._", false);
    }
    setNotice(detail.message || "Phone reported an error.");
    if (detail.code === "context_limit") needsReset = true;
    activeRequestId = null;
    activeAssistantEl = null;
    setComposerBusy(false);
    return;
  }

  if (detail.type === "reset_ack") {
    needsReset = false;
    $("messages").replaceChildren();
    $("empty-state").hidden = false;
    setNotice("");
    setComposerBusy(false);
    $("prompt-input").focus();
  }
});

// --- UI Event Handlers ---
$("btn-toggle-code").addEventListener("click", () => {
  showingCode = !showingCode;
  $("qr-container").hidden = showingCode;
  $("code-fallback").hidden = !showingCode;
  $("btn-toggle-code").textContent = showingCode
    ? "Back to QR code"
    : "Or connect with a 6-character code";
});

$("btn-copy-code").addEventListener("click", async () => {
  if (!currentCode) return;
  try {
    await navigator.clipboard.writeText(currentCode);
    $("btn-copy-code").textContent = "Copied!";
    setTimeout(() => { $("btn-copy-code").textContent = "Copy code"; }, 1400);
  } catch {}
});

$("btn-refresh-qr").addEventListener("click", () => client.startPairing());
$("btn-retry-signal").addEventListener("click", () => client.startPairing());
$("btn-demo").addEventListener("click", () => client.startDemo());

$("btn-disconnect").addEventListener("click", () => {
  client.close();
  $("messages").replaceChildren();
  $("empty-state").hidden = false;
  needsReset = false;
  showPairView();
  client.startPairing();
});

$("btn-new-chat").addEventListener("click", () => {
  if (activeRequestId) return;
  try {
    client.resetChat();
  } catch (err) {
    setNotice(err.message);
  }
});

$("btn-stop").addEventListener("click", () => {
  if (activeRequestId) {
    try {
      client.cancelChat(activeRequestId);
    } catch {}
  }
});

$("prompt-chips").addEventListener("click", event => {
  const chip = event.target.closest(".chip");
  if (!chip) return;
  $("prompt-input").value = chip.dataset.prompt || "";
  $("compose-form").requestSubmit();
});

// Auto-grow textarea
const promptInput = $("prompt-input");
promptInput.addEventListener("input", () => {
  promptInput.style.height = "auto";
  promptInput.style.height = Math.min(promptInput.scrollHeight, window.innerHeight * 0.32) + "px";
});

promptInput.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("compose-form").requestSubmit();
  }
});

$("compose-form").addEventListener("submit", event => {
  event.preventDefault();
  const text = promptInput.value.trim();
  if (!text || activeRequestId || needsReset) return;

  promptInput.value = "";
  promptInput.style.height = "auto";
  setNotice("");

  appendMessage("user", text);
  const { bodyEl, statsEl } = appendMessage("assistant", "");

  activeRequestId = randomHex(8);
  activeAssistantEl = bodyEl;
  activeStatsEl = statsEl;
  activeRawText = "";
  streamStartTime = performance.now();
  firstTokenTime = 0;
  tokenChunks = 0;
  setComposerBusy(true);

  try {
    client.sendChat(activeRequestId, text);
  } catch (err) {
    setNotice(err.message);
    activeRequestId = null;
    activeAssistantEl = null;
    setComposerBusy(false);
  }
});

// Settings modal
$("btn-info").addEventListener("click", () => {
  $("input-signal-url").value = settings.signalUrl;
  $("input-direct-only").checked = settings.directOnly;
  $("settings-dialog").showModal();
});

$("btn-save-settings").addEventListener("click", () => {
  const url = $("input-signal-url").value.trim() || DEFAULT_SIGNAL_URL;
  const directOnly = $("input-direct-only").checked;
  settings = { signalUrl: url, directOnly };
  saveSettings(settings);
  client.signalUrl = url;
  client.directOnly = directOnly;
  $("settings-dialog").close();
  if (!$("view-pair").hidden) {
    client.startPairing();
  }
});

// Register PWA service worker for fast loading & offline shell caching
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

// Boot
if (new URLSearchParams(window.location.search).get("demo") === "1") {
  client.startDemo();
} else {
  client.startPairing();
}
