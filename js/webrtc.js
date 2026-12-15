import {
  DATA_CHANNEL_LABEL,
  DEFAULT_SIGNAL_URL,
  PROTOCOL_VERSION,
  buildPairingUri,
  detectClientName,
  generatePairCode,
  randomHex
} from "./protocol.js";

/**
 * Manages the WebSocket signaling handshake and the encrypted WebRTC DataChannel
 * directly to the Android phone.
 */
export class AuraWebRtcClient extends EventTarget {
  constructor({ signalUrl = DEFAULT_SIGNAL_URL, directOnly = true } = {}) {
    super();
    this.signalUrl = signalUrl;
    this.directOnly = directOnly;

    this.ws = null;
    this.pc = null;
    this.dc = null;
    this.sessionId = null;
    this.pairSecret = null;
    this.pairCode = null;
    this.deviceName = null;
    this.modelId = null;
    this.modelName = null;
    this.pendingIce = [];
    this.demoMode = false;
    this.demoTimer = null;
  }

  emit(name, detail = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  startPairing() {
    this.close();
    this.demoMode = false;
    this.sessionId = randomHex(12);
    this.pairSecret = randomHex(16);
    this.pairCode = generatePairCode(6);

    this._connectSignaling();
  }

  _connectSignaling() {
    this.emit("status", { state: "signaling", text: "Connecting to pairing service…" });

    try {
      this.ws = new WebSocket(this.signalUrl);
    } catch (err) {
      this.emit("signal_error", { message: err.message || "Invalid signaling URL." });
      return;
    }

    const socket = this.ws;
    this.connectTimer = setTimeout(() => {
      if (this.ws === socket) this.emit("signal_error", { message: "Pairing timed out. Check your internet connection and retry." });
    }, 12000);
    this.ws.onopen = () => {
      this._sendSignal({
        type: "create_session",
        version: PROTOCOL_VERSION,
        sessionId: this.sessionId,
        pairSecret: this.pairSecret,
        pairCode: this.pairCode,
        clientName: detectClientName()
      });

    };

    this.ws.onmessage = async event => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      try {
        await this._handleSignalMessage(msg);
      } catch {
        if (socket === this.ws) this.emit("signal_error", {message: "Connection failed. Refresh the pairing code and try again."});
      }
    };

    this.ws.onerror = () => {
      this.emit("signal_error", {
        message: "We couldn’t reach the pairing service. Check your internet connection or try again later."
      });
    };

    this.ws.onclose = () => {
      // Once WebRTC DataChannel is open, closing signaling is expected and harmless.
      if (!this.dc || this.dc.readyState !== "open") {
        this.emit("signal_error", {message: "The pairing session closed. Retry for a new code."});
      }
    };
  }

  _sendSignal(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  async _handleSignalMessage(msg) {
    switch (msg.type) {
      case "session_ready":
        if (msg.sessionId !== this.sessionId || msg.pairCode !== this.pairCode) return;
        clearTimeout(this.connectTimer);
        this.emit("pairing_ready", {
          sessionId: this.sessionId,
          pairCode: this.pairCode,
          pairingUri: buildPairingUri(this)
        });
        this.emit("status", { state: "waiting", text: "Waiting for phone to scan…" });
        break;

      case "phone_scanned":
        this.deviceName = msg.deviceName || "Android phone";
        this.emit("status", {
          state: "approving",
          text: `${this.deviceName} scanned — tap Approve on your phone`
        });
        break;

      case "phone_aborted":
        this.deviceName = null;
        this.emit("status", {
          state: "waiting",
          text: "Previous scan cancelled — ready to scan again"
        });
        break;

      case "phone_rejected":
        this.emit("status", {
          state: "rejected",
          text: msg.reason || "Connection declined on phone. Generating a fresh code…"
        });
        setTimeout(() => {
          if (!this.dc || this.dc.readyState !== "open") this.startPairing();
        }, 1500);
        break;

      case "phone_approved":
        this.deviceName = msg.deviceName || this.deviceName || "Android phone";
        this.modelId = msg.modelId || "";
        this.modelName = msg.modelName || msg.modelId || "Local Model";
        this.emit("status", {
          state: "negotiating",
          text: `Approved by ${this.deviceName} — establishing direct encrypted link…`
        });
        await this._createPeerOffer();
        break;

      case "sdp_answer":
        if (this.pc && msg.sdp) {
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          for (const candidate of this.pendingIce) {
            await this.pc.addIceCandidate(candidate).catch(() => {});
          }
          this.pendingIce = [];
        }
        break;

      case "ice_candidate":
        if (msg.candidate) {
          const ice = new RTCIceCandidate(msg.candidate);
          if (this.pc && this.pc.remoteDescription) {
            await this.pc.addIceCandidate(ice).catch(() => {});
          } else {
            this.pendingIce.push(ice);
          }
        }
        break;

      case "error":
        this.emit("signal_error", { message: msg.message || "Signaling error." });
        break;
    }
  }

  async _createPeerOffer() {
    // Direct P2P only: STUN helps discover reflexive LAN/WAN addresses without relaying traffic.
    // No TURN servers are configured when directOnly is enabled.
    const iceServers = this.directOnly
      ? [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }]
      : [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];

    this.pc = new RTCPeerConnection({ iceServers });

    this.pc.onicecandidate = event => {
      if (event.candidate) {
        this._sendSignal({
          type: "ice_candidate",
          sessionId: this.sessionId,
          candidate: event.candidate.toJSON()
        });
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc?.iceConnectionState || "closed";
      this.emit("ice_state", { state });
      if (state === "disconnected" || state === "failed" || state === "closed") {
        if (this.dc?.readyState !== "open") {
          this.emit("disconnected", { reason: `Peer connection ${state}` });
        }
      }
    };

    this.dc = this.pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
    this._bindDataChannel(this.dc);

    const peer = this.pc;
    const offer = await peer.createOffer();
    if (peer !== this.pc) return;
    await peer.setLocalDescription(offer);
    if (peer !== this.pc) return;

    this._sendSignal({
      type: "sdp_offer",
      sessionId: this.sessionId,
      sdp: this.pc.localDescription.toJSON()
    });
  }

  _bindDataChannel(channel) {
    channel.onopen = () => {
      // Signaling WebSocket is no longer needed once direct P2P channel is open
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.close(1000, "p2p_established");
      }
      this.emit("connected", {
        deviceName: this.deviceName || "Android phone",
        modelId: this.modelId,
        modelName: this.modelName || "Local Model",
        transport: "Direct P2P"
      });
    };

    channel.onmessage = event => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === "hello") {
        this.deviceName = msg.deviceName || this.deviceName;
        this.modelId = msg.modelId || this.modelId;
        this.modelName = msg.modelName || this.modelName;
        this.emit("hello", msg);
      } else {
        this.emit("message", msg);
      }
    };

    channel.onclose = () => {
      this.emit("disconnected", { reason: "Phone stopped sharing or disconnected." });
    };

    channel.onerror = () => {
      this.emit("disconnected", { reason: "Encrypted channel interrupted." });
    };
  }

  sendChat(requestId, input) {
    if (this.demoMode) {
      this._runDemoStream(requestId, input);
      return;
    }
    this._sendChannel({ type: "chat", requestId, input });
  }

  cancelChat(requestId) {
    if (this.demoMode) {
      if (this.demoTimer) {
        clearInterval(this.demoTimer);
        this.demoTimer = null;
      }
      this.emit("message", { type: "done", requestId, finishReason: "cancelled" });
      return;
    }
    this._sendChannel({ type: "cancel", requestId });
  }

  resetChat() {
    if (this.demoMode) {
      this.emit("message", { type: "reset_ack" });
      return;
    }
    this._sendChannel({ type: "reset" });
  }

  _sendChannel(payload) {
    if (!this.dc || this.dc.readyState !== "open") {
      throw new Error("Not connected to phone.");
    }
    this.dc.send(JSON.stringify(payload));
  }

  // Interactive demo mode so users/developers can test the full UX without a live signaling server
  startDemo() {
    this.close();
    this.demoMode = true;
    this.sessionId = "demo-" + randomHex(4);
    this.deviceName = "Pixel 7 (Preview)";
    this.modelId = "aura-gemma-4-e2b-it";
    this.modelName = "Gemma 4 E2B";
    this.emit("ice_state", { state: "connected (demo)" });
    this.emit("connected", {
      deviceName: this.deviceName,
      modelId: this.modelId,
      modelName: this.modelName,
      transport: "Demo Preview"
    });
  }

  _runDemoStream(requestId, input) {
    const started = performance.now();
    const reply =
      `This is a **live UI preview** of AURA Link.\n\n` +
      `You asked:\n> ${input.slice(0, 160)}\n\n` +
      `When paired with your Android phone over **AURA AI Hotspot**, your prompt travels directly over an encrypted WebRTC DataChannel to LiteRT-LM on your phone:\n\n` +
      `- **Zero cloud inference** — tokens are generated locally on your phone\n` +
      `- **Direct LAN / Hotspot path** — low latency, works even with your phone screen locked\n` +
      `- **No terminal or Python required** — scan the QR code once and start chatting\n\n` +
      "```json\n" +
      `{\n  "transport": "WebRTC DataChannel (DTLS)",\n  "model": "${this.modelId}",\n  "relay": false\n}\n` +
      "```";

    const tokens = reply.match(/\S+\s*|\n/g) || [reply];
    let idx = 0;
    let ttftMs = null;

    this.demoTimer = setInterval(() => {
      if (idx >= tokens.length) {
        clearInterval(this.demoTimer);
        this.demoTimer = null;
        this.emit("message", {
          type: "done",
          requestId,
          finishReason: "stop",
          stats: {
            ttftMs: Math.round(ttftMs ?? 120),
            totalMs: Math.round(performance.now() - started),
            tokens: tokens.length
          }
        });
        return;
      }
      if (ttftMs === null) ttftMs = performance.now() - started;
      this.emit("message", {
        type: "delta",
        requestId,
        content: tokens[idx++]
      });
    }, 32);
  }

  close() {
    clearTimeout(this.connectTimer);
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    this.demoMode = false;
    if (this.dc) {
      this.dc.onopen = this.dc.onmessage = this.dc.onclose = this.dc.onerror = null;
      try { this.dc.close(); } catch {}
      this.dc = null;
    }
    if (this.pc) {
      this.pc.onicecandidate = this.pc.oniceconnectionstatechange = null;
      try { this.pc.close(); } catch {}
      this.pc = null;
    }
    if (this.ws) {
      this.ws.onopen = this.ws.onmessage = this.ws.onclose = this.ws.onerror = null;
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.pendingIce = [];
  }
}
