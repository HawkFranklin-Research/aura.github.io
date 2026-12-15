# AURA Link (`aura.hawkfranklin.eu`)

Static web interface for **AURA AI Hotspot** — WhatsApp Web–style QR pairing over an encrypted, direct peer-to-peer WebRTC DataChannel to your Android phone's on-device LLM.

## Architecture

```
Computer Browser (GitHub Pages: aura.hawkfranklin.eu)
        │
        │  1. Short-lived pairing & SDP/ICE handshake (Cloudflare Worker)
        ▼
  Signaling Service (wss://aura-link-signaling.vatsal1804.workers.dev)
        │
        ▼
   AURA on Android (Scans QR → User taps Approve)

  ──── after the channel opens (Signaling closes) ────

Computer Browser  ◄══ Encrypted WebRTC DataChannel (Direct LAN / Hotspot) ══►  Android Phone (LiteRT-LM)
```

- **Zero build step:** Pure HTML, CSS, and ES Modules (including a zero-dependency SVG QR encoder in `js/qr.js`).
- **PWA-ready:** `manifest.webmanifest` + `sw.js` cache the app shell for instant loading.
- **Interactive Preview:** Open `?demo=1` for simulated chat only. Live pairing requires the hosted HTTPS origin and an updated AURA Debug build. The Worker accepts the production browser origin and native clients without an Origin header. A cached shell cannot create new offline sessions.

## GitHub Pages & DNS Setup

1. Push this repository to GitHub (e.g., `HawkFranklin-Research/aura.github.io` or a repo configured for GitHub Pages).
2. Enable **GitHub Pages** → GitHub Actions.
3. `CNAME` is already configured for `aura.hawkfranklin.eu`.
4. Add a `CNAME` DNS record at your domain registrar / Cloudflare:
   - **Name:** `aura`
   - **Target:** `hawkfranklin-research.github.io`
5. Enable **Enforce HTTPS** in GitHub Pages settings.

## Local Preview

```bash
python3 -m http.server 8080
# Open http://localhost:8080 (or http://localhost:8080/?demo=1)
```

## Protocol Contract (`js/protocol.js`)

- **QR URI:** `aura-link://pair?v=1&s=<sessionId>&k=<pairSecret>`
- **DataChannel label:** `aura-chat-v1` (ordered, DTLS-encrypted)
- **Signaling messages:** `create_session`, `session_ready`, `phone_scanned`, `phone_approved`, `phone_rejected`, `sdp_offer`, `sdp_answer`, `ice_candidate`
- **DataChannel messages:** `hello`, `chat`, `delta`, `done`, `cancel`, `reset`, `reset_ack`, `error`
