# AURA Link (`aura.hawkfranklin.eu`)

Static web interface for **AURA AI Hotspot** — WhatsApp Web–style QR pairing over an encrypted, direct peer-to-peer WebRTC DataChannel to your Android phone's on-device LLM.

## Architecture (Plan B)

```
Computer Browser (GitHub Pages: aura.hawkfranklin.eu)
        │
        │  1. Short-lived pairing & SDP/ICE handshake (Cloudflare Worker)
        ▼
  Signaling Service (wss://signal.aura.hawkfranklin.eu)
        │
        ▼
   AURA on Android (Scans QR → User taps Approve)

  ──── After approval (Signaling closes) ────

Computer Browser  ◄══ Encrypted WebRTC DataChannel (Direct LAN / Hotspot) ══►  Android Phone (LiteRT-LM)
```

- **Zero build step:** Pure HTML, CSS, and ES Modules (including a zero-dependency SVG QR encoder in `js/qr.js`).
- **PWA-ready:** `manifest.webmanifest` + `sw.js` cache the app shell for instant loading.
- **Interactive Preview:** Open `?demo=1` or click **Preview chat UI (Demo)** to test the full chat interface locally before deploying the Cloudflare Worker and Android WebRTC peer.

## GitHub Pages & DNS Setup

1. Push this repository to GitHub (e.g., `HawkFranklin-Research/aura.github.io` or a repo configured for GitHub Pages).
2. Enable **GitHub Pages** → Deploy from branch `main` / `/ (root)`.
3. `CNAME` is already configured for `aura.hawkfranklin.eu`.
4. Add a `CNAME` DNS record at your domain registrar / Cloudflare:
   - **Name:** `aura`
   - **Target:** `<your-github-org-or-user>.github.io`
5. Enable **Enforce HTTPS** in GitHub Pages settings.

## Local Preview

```bash
python3 -m http.server 8080
# Open http://localhost:8080 (or http://localhost:8080/?demo=1)
```

## Protocol Contract (`js/protocol.js`)

- **QR URI:** `aura-link://pair?v=1&s=<sessionId>&k=<pairSecret>[&sig=<customSignalUrl>]`
- **DataChannel label:** `aura-chat-v1` (ordered, DTLS-encrypted)
- **Signaling messages:** `create_session`, `session_ready`, `phone_scanned`, `phone_approved`, `phone_rejected`, `sdp_offer`, `sdp_answer`, `ice_candidate`
- **DataChannel messages:** `hello`, `chat`, `delta`, `done`, `cancel`, `reset`, `reset_ack`, `error`
