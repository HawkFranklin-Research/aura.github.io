// AURA Link WebRTC Pairing & Chat Protocol v1
// Shared contract between aura.hawkfranklin.eu (Web), Cloudflare Worker (Signaling), and AURA (Android).

export const PROTOCOL_VERSION = 1;
export const DEFAULT_SIGNAL_URL = "wss://aura-link-signaling.vatsal1804.workers.dev";
export const DATA_CHANNEL_LABEL = "aura-chat-v1";
export const PAIRING_TTL_SECONDS = 120;

/**
 * Signaling messages (WebSocket between Browser <-> Worker <-> Android):
 *
 * Browser -> Worker:
 *   { type: "create_session", version: 1, clientName: "Chrome · Linux", pairCode: "ABC123", sessionId: "..." }
 *   { type: "sdp_offer", sessionId, sdp }
 *   { type: "ice_candidate", sessionId, candidate }
 *
 * Worker -> Browser:
 *   { type: "session_ready", sessionId, pairCode, expiresIn }
 *   { type: "phone_scanned", deviceName: "Pixel 7" }
 *   { type: "phone_approved", deviceName: "Pixel 7", modelId: "aura-gemma-4-e2b-it", modelName: "Gemma 4 E2B" }
 *   { type: "phone_rejected", reason?: string }
 *   { type: "sdp_answer", sdp }
 *   { type: "ice_candidate", candidate }
 *   { type: "error", code, message }
 */

/**
 * WebRTC DataChannel messages (Encrypted P2P between Browser <-> Android):
 *
 * Phone -> Browser:
 *   { type: "hello", version: 1, deviceName: "Pixel 7", modelId: "...", modelName: "...", batteryPct?: 84 }
 *   { type: "delta", requestId: "...", content: "..." }
 *   { type: "done", requestId: "...", finishReason: "stop" | "length" | "cancelled", stats?: { ttftMs, totalMs, tokens } }
 *   { type: "error", requestId?: "...", code: "busy" | "context_limit" | "internal", message: "..." }
 *   { type: "reset_ack" }
 *   { type: "pong", ts }
 *
 * Browser -> Phone:
 *   { type: "chat", requestId: "...", input: "..." }
 *   { type: "cancel", requestId: "..." }
 *   { type: "reset" }
 *   { type: "ping", ts }
 */

export function randomHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, "0")).join("");
}

// Human-friendly 6-char pairing code (avoids ambiguous 0/O/1/I/L)
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generatePairCode(length = 6) {
  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[arr[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function formatPairCode(code) {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

export function buildPairingUri({ sessionId, pairSecret, signalUrl }) {
  const params = new URLSearchParams({
    v: String(PROTOCOL_VERSION),
    s: sessionId,
    k: pairSecret
  });
  if (signalUrl && signalUrl !== DEFAULT_SIGNAL_URL) {
    params.set("sig", signalUrl);
  }
  return `aura-link://pair?${params.toString()}`;
}

export function detectClientName() {
  const ua = navigator.userAgent;
  let browser = "Browser";
  if (ua.includes("Edg/")) browser = "Edge";
  else if (ua.includes("Chrome/")) browser = "Chrome";
  else if (ua.includes("Firefox/")) browser = "Firefox";
  else if (ua.includes("Safari/")) browser = "Safari";

  let os = "Computer";
  if (ua.includes("Linux")) os = "Linux";
  else if (ua.includes("Mac OS")) os = "macOS";
  else if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("CrOS")) os = "ChromeOS";

  return `${browser} · ${os}`;
}
