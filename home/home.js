(() => {
  "use strict";

  /* ---- Constants & State ---- */
  const $ = (id) => document.getElementById(id);
  const STORAGE = {
    history: "voxtex_history_v1",
    phrases: "voxtex_phrases_v1",
    settings: "voxtex_settings_v1",
    welcomed: "voxtex_welcomed_v1",
    authSession: "vextex_auth_session_v1"
  };
  const LOGIN_URL = "../login/index.html";
  const TRANSCRIBE_ENDPOINT = "../transcription/record.php";
  const MAX_RECORD_MS = 3 * 60 * 1000;
  const AUDIO_BITRATE_BPS = 64000;

  const DEFAULT_FEEDBACK = {
    hapticEnabled: true,
    hapticIntensity: "normal",
    hapticEvents: {
      mic: true,
      transcript: true,
      ttsEnd: true,
      alert: true,
      quickPhrase: false
    },
    visualEnabled: true,
    visualStyle: "soft",
    wakeLockEnabled: true
  };

  const HAPTIC_PATTERNS = {
    micStart: {
      eventKey: "mic",
      pattern: [60],
      label: "Mikrofon aktif · Mulai mendengarkan"
    },
    micStop: {
      eventKey: "mic",
      pattern: [40, 50, 40],
      label: "Mikrofon berhenti"
    },
    transcript: {
      eventKey: "transcript",
      pattern: [50, 60, 115],
      label: "Transkrip baru masuk"
    },
    ttsEnd: {
      eventKey: "ttsEnd",
      pattern: [90],
      label: "Suara balasan selesai dibacakan"
    },
    alert: {
      eventKey: "alert",
      pattern: [80, 50, 80, 50, 80],
      label: "Peringatan atau kendala terdeteksi"
    },
    quickPhrase: {
      eventKey: "quickPhrase",
      pattern: [25],
      label: "Frasa cepat dipilih"
    },
    confirm: {
      eventKey: null,
      pattern: [45],
      label: "Umpan balik getaran aktif"
    }
  };

  const INTENSITY_SCALE = {
    soft: 0.62,
    normal: 1,
    strong: 1.45
  };

  const VISUAL_DEMO_SEQUENCE = [
    { key: "micStart", label: "Tes visual · Mikrofon aktif" },
    { key: "transcript", label: "Tes visual · Transkrip baru masuk" },
    { key: "ttsEnd", label: "Tes visual · Suara balasan selesai" },
    { key: "alert", label: "Tes visual · Peringatan kendala" }
  ];

  let listening = false;
  let currentSession = null;
  let voices = [];
  let sessionMessages = [];
  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let recordTimer = null;
  let feedbackSettings = cloneDefaultFeedback();
  let visualPulseTimer = null;
  let visualDemoIndex = 0;
  let wakeLockSentinel = null;

  /* ---- Feedback (Haptic, Visual Pulse & Wake Lock) ---- */
  function cloneDefaultFeedback() {
    return {
      hapticEnabled: DEFAULT_FEEDBACK.hapticEnabled,
      hapticIntensity: DEFAULT_FEEDBACK.hapticIntensity,
      hapticEvents: { ...DEFAULT_FEEDBACK.hapticEvents },
      visualEnabled: DEFAULT_FEEDBACK.visualEnabled,
      visualStyle: DEFAULT_FEEDBACK.visualStyle,
      wakeLockEnabled: DEFAULT_FEEDBACK.wakeLockEnabled
    };
  }

  function normalizeFeedbackSettings(raw) {
    const base = cloneDefaultFeedback();
    if (!raw || typeof raw !== "object") return base;

    if (typeof raw.hapticEnabled === "boolean") {
      base.hapticEnabled = raw.hapticEnabled;
    }
    if (raw.hapticIntensity === "soft" || raw.hapticIntensity === "normal" || raw.hapticIntensity === "strong") {
      base.hapticIntensity = raw.hapticIntensity;
    }
    if (raw.hapticEvents && typeof raw.hapticEvents === "object") {
      for (const key of Object.keys(base.hapticEvents)) {
        if (typeof raw.hapticEvents[key] === "boolean") {
          base.hapticEvents[key] = raw.hapticEvents[key];
        }
      }
    }
    if (typeof raw.visualEnabled === "boolean") {
      base.visualEnabled = raw.visualEnabled;
    }
    if (raw.visualStyle === "soft" || raw.visualStyle === "bold") {
      base.visualStyle = raw.visualStyle;
    }
    if (typeof raw.wakeLockEnabled === "boolean") {
      base.wakeLockEnabled = raw.wakeLockEnabled;
    }
    return base;
  }

  function detectHapticSupport() {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
    const platform = typeof navigator !== "undefined" ? navigator.platform || "" : "";
    const maxTouch = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0;
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && maxTouch > 1);
    const hasVibrate = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
    const isMobile =
      Boolean(navigator?.userAgentData?.mobile) || /Android|Mobile|Tablet/i.test(ua);

    let tier = "unsupported";
    let text = "Perangkat atau browser ini tidak mendukung Web Vibration API";

    if (hasVibrate && !isIOS) {
      if (isMobile) {
        tier = "supported";
        text = "Perangkat ini mendukung fitur umpan balik getaran";
      } else {
        tier = "partial";
        text = "API aktif · Memerlukan motor getar perangkat keras (seperti ponsel Android)";
      }
    }

    const badge = $("hapticSupportBadge");
    const label = $("hapticSupportText");
    if (badge) badge.dataset.support = tier;
    if (label) label.textContent = text;

    return { hasVibrate: hasVibrate && !isIOS, tier, text };
  }

  function scalePattern(pattern, intensity) {
    const mult = INTENSITY_SCALE[intensity] || 1;
    return pattern.map((ms, idx) => (idx % 2 === 0 ? Math.max(15, Math.round(ms * mult)) : ms));
  }

  function vibratePattern(key, { force = false } = {}) {
    const entry = HAPTIC_PATTERNS[key];
    if (!entry) return false;

    if (!force) {
      if (!feedbackSettings.hapticEnabled) return false;
      if (entry.eventKey && !feedbackSettings.hapticEvents[entry.eventKey]) return false;
    }

    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
      return false;
    }

    const scaled = scalePattern(entry.pattern, feedbackSettings.hapticIntensity);
    try {
      return Boolean(navigator.vibrate(scaled));
    } catch {
      return false;
    }
  }

  function clearVisualPulse() {
    if (visualPulseTimer) {
      clearTimeout(visualPulseTimer);
      visualPulseTimer = null;
    }
    const box = $("transcript");
    if (box) {
      box.removeAttribute("data-visual-pulse");
      box.removeAttribute("data-visual-style");
    }
    const group = $("visualSettingsGroup");
    if (group) {
      group.removeAttribute("data-visual-pulse");
      group.removeAttribute("data-visual-style");
    }
    const banner = $("visualPulseBanner");
    if (banner) {
      banner.classList.add("hidden");
      banner.removeAttribute("data-pulse-tone");
      banner.removeAttribute("data-visual-style");
    }
  }

  function triggerVisualPulse(key, customLabel, { force = false } = {}) {
    const entry = HAPTIC_PATTERNS[key] || { label: "Status diperbarui" };
    if (!force) {
      if (!feedbackSettings.visualEnabled) return false;
      if (key === "quickPhrase" && !feedbackSettings.hapticEvents.quickPhrase) return false;
    }

    if (visualPulseTimer) {
      clearTimeout(visualPulseTimer);
      visualPulseTimer = null;
    }

    const style = feedbackSettings.visualStyle === "bold" ? "bold" : "soft";
    const duration = style === "bold" ? 1350 : 950;
    const text = customLabel || entry.label;

    const box = $("transcript");
    if (box) {
      box.setAttribute("data-visual-pulse", key);
      box.setAttribute("data-visual-style", style);
    }

    const modalOpen = !$("settingsModal")?.classList.contains("hidden");
    const group = $("visualSettingsGroup");
    if (modalOpen && group) {
      group.setAttribute("data-visual-pulse", key);
      group.setAttribute("data-visual-style", style);
    }

    const banner = $("visualPulseBanner");
    const bannerText = $("visualPulseText");
    if (banner && bannerText) {
      banner.setAttribute("data-pulse-tone", key);
      banner.setAttribute("data-visual-style", style);
      bannerText.textContent = text;
      banner.classList.remove("hidden");
    }

    visualPulseTimer = setTimeout(() => {
      clearVisualPulse();
    }, duration);

    return true;
  }

  function triggerFeedback(key, customLabel) {
    const vibrated = vibratePattern(key);
    const pulsed = triggerVisualPulse(key, customLabel);
    return { vibrated, pulsed };
  }

  async function requestWakeLock() {
    if (!listening || !feedbackSettings.wakeLockEnabled) return false;
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== "function") return false;
    if (wakeLockSentinel && !wakeLockSentinel.released) return true;

    try {
      const sentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (wakeLockSentinel === sentinel) {
          wakeLockSentinel = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  async function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    const active = wakeLockSentinel;
    wakeLockSentinel = null;
    try {
      await active.release();
    } catch {
      // Ignore release error
    }
  }

  function syncWakeLock() {
    if (listening && feedbackSettings.wakeLockEnabled) {
      requestWakeLock();
    } else {
      releaseWakeLock();
    }
  }

  function setLiveHint(message) {
    const el = $("feedbackLiveHint");
    if (el) el.textContent = message;
  }

  function syncFeedbackUI() {
    const hapticOn = Boolean(feedbackSettings.hapticEnabled);
    const visualOn = Boolean(feedbackSettings.visualEnabled);
    const wakeOn = Boolean(feedbackSettings.wakeLockEnabled);

    const hapticBtn = $("hapticToggle");
    if (hapticBtn) {
      hapticBtn.setAttribute("aria-checked", hapticOn ? "true" : "false");
      $("hapticToggleState").textContent = hapticOn ? "Aktif" : "Nonaktif";
    }

    const hapticWrap = $("hapticControlsWrap");
    if (hapticWrap) {
      hapticWrap.classList.toggle("is-disabled", !hapticOn);
      hapticWrap.querySelectorAll("button").forEach((btn) => {
        btn.disabled = !hapticOn;
      });
    }

    document.querySelectorAll("[data-haptic-intensity]").forEach((btn) => {
      const active = btn.dataset.hapticIntensity === feedbackSettings.hapticIntensity;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    document.querySelectorAll("[data-haptic-event]").forEach((btn) => {
      const evtKey = btn.dataset.hapticEvent;
      const checked = Boolean(feedbackSettings.hapticEvents[evtKey]);
      btn.setAttribute("aria-checked", checked ? "true" : "false");
    });

    const visualBtn = $("visualToggle");
    if (visualBtn) {
      visualBtn.setAttribute("aria-checked", visualOn ? "true" : "false");
      $("visualToggleState").textContent = visualOn ? "Aktif" : "Nonaktif";
    }

    const visualWrap = $("visualControlsWrap");
    if (visualWrap) {
      visualWrap.classList.toggle("is-disabled", !visualOn);
      visualWrap.querySelectorAll("button").forEach((btn) => {
        btn.disabled = !visualOn;
      });
    }

    document.querySelectorAll("[data-visual-style]").forEach((btn) => {
      const active = btn.dataset.visualStyle === feedbackSettings.visualStyle;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const wakeBtn = $("wakeLockToggle");
    if (wakeBtn) {
      wakeBtn.setAttribute("aria-checked", wakeOn ? "true" : "false");
      $("wakeLockToggleState").textContent = wakeOn ? "Aktif" : "Nonaktif";
    }
  }

  /* ---- Storage & Transcript Helpers ---- */
  const defaults = [
    "Halo",
    "Tolong bicara pelan-pelan",
    "Bisa diulang?",
    "Saya tuli, mohon tuliskan jika perlu",
    "Terima kasih",
    "Berapa harganya?",
    "Di mana toilet?"
  ];

  const safeRead = (key, fallback) => {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  };

  const safeWrite = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      showNotice("Penyimpanan perangkat penuh. Hapus sebagian riwayat.");
      triggerFeedback("alert", "Penyimpanan perangkat penuh");
    }
  };

  function showNotice(message) {
    $("speechNotice").textContent = message;
    $("speechNotice").classList.remove("hidden");
  }

  function hideNotice() {
    $("speechNotice").classList.add("hidden");
  }

  function stamp() {
    return new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  }

  function addMessage(text, who, save = true) {
    if (!text.trim()) return;
    $("emptyState")?.remove();
    const el = document.createElement("div");
    el.className = "message " + (who === "Saya" ? "mine" : "theirs");
    const label = document.createElement("small");
    label.textContent = who + " · " + stamp();
    const p = document.createElement("p");
    p.textContent = text;
    el.append(label, p);
    $("transcript").append(el);
    $("transcript").scrollTop = $("transcript").scrollHeight;
    if (save) {
      const item = { who, text, time: new Date().toISOString() };
      sessionMessages.push(item);
      if (currentSession) currentSession.messages = sessionMessages;
    }
  }

  function setListening(on) {
    listening = on;
    $("listenBtn").textContent = on ? "■ Berhenti Mendengarkan" : "🎙 Mulai Mendengarkan";
    $("listenBtn").classList.toggle("stop", on);
    $("liveDot").classList.toggle("live", on);
    $("liveStatus").textContent = on ? "Sedang mendengarkan" : "Belum aktif";
    syncWakeLock();
  }

  function createSession() {
    if (!currentSession) {
      currentSession = {
        id: Date.now(),
        title: "Percakapan " + new Date().toLocaleString("id-ID"),
        created: new Date().toISOString(),
        messages: []
      };
    }
  }

  function saveSession() {
    if (!sessionMessages.length) return;
    createSession();
    currentSession.messages = sessionMessages.slice();
    const list = safeRead(STORAGE.history, []);
    list.unshift(currentSession);
    safeWrite(STORAGE.history, list.slice(0, 50));
    renderHistory();
    currentSession = null;
    sessionMessages = [];
  }

  /* ---- Audio Recording & Transcription ---- */
  function stopRecognition() {
    if (recordTimer) {
      clearTimeout(recordTimer);
      recordTimer = null;
    }
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder.stop();
    } else {
      const wasListening = listening;
      if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
      mediaRecorder = null;
      setListening(false);
      if (wasListening) {
        triggerFeedback("micStop", "Mikrofon berhenti");
      }
    }
  }

  async function startRecognition() {
    hideNotice();
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showNotice("Browser belum mendukung perekaman audio. Gunakan Chrome terbaru.");
      triggerFeedback("alert", "Browser belum mendukung perekaman audio");
      return;
    }
    if (!window.isSecureContext) {
      showNotice("Mikrofon memerlukan HTTPS atau localhost.");
      triggerFeedback("alert", "Mikrofon memerlukan koneksi aman (HTTPS)");
      return;
    }
    if (listening) {
      stopRecognition();
      return;
    }
    createSession();
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunks = [];
      const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "";
      const recorderOptions = { audioBitsPerSecond: AUDIO_BITRATE_BPS };
      if (type) recorderOptions.mimeType = type;
      try {
        mediaRecorder = new MediaRecorder(mediaStream, recorderOptions);
      } catch {
        mediaRecorder = type
          ? new MediaRecorder(mediaStream, { mimeType: type })
          : new MediaRecorder(mediaStream);
      }
      mediaRecorder.ondataavailable = (e) => {
        if (e.data?.size) audioChunks.push(e.data);
      };
      mediaRecorder.onstop = async () => {
        if (recordTimer) {
          clearTimeout(recordTimer);
          recordTimer = null;
        }
        setListening(false);
        triggerFeedback("micStop", "Mikrofon berhenti · Memproses audio");
        showNotice("Audio sedang diproses AI...");
        const blob = new Blob(audioChunks, { type: mediaRecorder?.mimeType || "audio/webm" });
        mediaStream?.getTracks().forEach((t) => t.stop());
        mediaStream = null;
        mediaRecorder = null;
        if (!blob.size) {
          showNotice("Rekaman kosong. Coba lagi.");
          triggerFeedback("alert", "Rekaman kosong · Silakan coba lagi");
          return;
        }
        try {
          const form = new FormData();
          form.append("audio", blob, "voxtex.webm");
          const res = await fetch(TRANSCRIBE_ENDPOINT, { method: "POST", body: form });
          const data = await res.json();
          if (!res.ok || !data.success) throw new Error(data.error || "Deepgram gagal.");
          const segments = data.segments || [];
          let hasNewTranscript = false;
          if (segments.length) {
            let speaker = null;
            let words = [];
            const flush = () => {
              if (words.length) {
                addMessage(
                  words.join(" "),
                  speaker === null ? "Pembicara belum dikenali" : "Pembicara " + (Number(speaker) + 1)
                );
                hasNewTranscript = true;
              }
            };
            for (const item of segments) {
              const next = item.speaker ?? null;
              if (words.length && next !== speaker) {
                flush();
                words = [];
              }
              speaker = next;
              if (item.text) words.push(item.text);
            }
            flush();
          } else if (data.transcript) {
            addMessage(data.transcript, "Pembicara belum dikenali");
            hasNewTranscript = true;
          } else {
            showNotice("Tidak ada ucapan yang terdeteksi.");
            triggerFeedback("alert", "Tidak ada ucapan yang terdeteksi");
          }
          if (hasNewTranscript) {
            triggerFeedback("transcript", "Transkrip baru masuk");
          }
          saveSession();
          const arch = data.diarize_info?.arch ?? "tidak tersedia";
          const confidence = (data.segments || [])
            .map((x) => x.speaker_confidence)
            .filter((x) => typeof x === "number");
          const avg = confidence.length
            ? (confidence.reduce((a, b) => a + b, 0) / confidence.length).toFixed(3)
            : "tidak tersedia";
          showNotice(
            "Kata: " +
              (data.speaker_count ?? 0) +
              " pembicara " +
              JSON.stringify(data.speaker_ids ?? []) +
              " | Segmen: " +
              (data.utterance_count ?? 0) +
              " | ID segmen: " +
              JSON.stringify(data.utterance_speakers ?? []) +
              " | Arsitektur: " +
              arch +
              " | Confidence: " +
              avg
          );
        } catch (e) {
          showNotice("Gagal memproses audio: " + e.message);
          triggerFeedback("alert", "Gagal memproses audio");
        }
        audioChunks = [];
      };
      mediaRecorder.start();
      setListening(true);
      triggerFeedback("micStart", "Mikrofon aktif · Mulai mendengarkan");
      recordTimer = setTimeout(() => {
        if (mediaRecorder && mediaRecorder.state === "recording") {
          showNotice("Batas rekaman 3 menit tercapai. Memproses audio...");
          stopRecognition();
        }
      }, MAX_RECORD_MS);
    } catch (e) {
      mediaStream?.getTracks().forEach((t) => t.stop());
      mediaStream = null;
      mediaRecorder = null;
      setListening(false);
      showNotice("Tidak dapat mengakses mikrofon: " + e.message);
      triggerFeedback("alert", "Tidak dapat mengakses mikrofon");
    }
  }

  /* ---- Text-to-Speech ---- */
  function loadVoices() {
    voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    const select = $("voiceSelect");
    const old = select.value;
    select.innerHTML = '<option value="">Suara default perangkat</option>';
    voices.forEach((v, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = v.name + " (" + v.lang + ")";
      select.append(o);
    });
    select.value = old;
  }

  function speak(text, { fromQuickPhrase = false } = {}) {
    text = (text || "").trim();
    if (!text) return;
    if (listening) {
      stopRecognition();
    }
    if (fromQuickPhrase) {
      triggerFeedback("quickPhrase", "Frasa cepat dipilih");
    }
    if (!("speechSynthesis" in window)) {
      showNotice("Fitur suara tidak didukung browser ini.");
      triggerFeedback("alert", "Fitur suara tidak didukung browser ini");
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "id-ID";
    utter.rate = Number($("rate").value);
    const idx = $("voiceSelect").value;
    if (idx !== "" && voices[Number(idx)]) utter.voice = voices[Number(idx)];
    utter.onstart = () => {};
    utter.onend = () => {
      triggerFeedback("ttsEnd", "Suara balasan selesai dibacakan");
    };
    utter.onerror = (ev) => {
      if (ev?.error !== "canceled" && ev?.error !== "interrupted") {
        triggerFeedback("alert", "Gagal membacakan suara balasan");
      }
    };
    window.speechSynthesis.speak(utter);
    addMessage(text, "Saya");
    $("replyInput").value = "";
  }

  /* ---- Quick Phrases & History ---- */
  function renderPhrases() {
    const custom = safeRead(STORAGE.phrases, []).filter(
      (item) => typeof item === "string" && item.trim()
    );
    const seen = new Set();
    const all = [];
    for (const phrase of [...custom.slice().reverse(), ...defaults]) {
      const clean = phrase.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      all.push(clean);
    }
    $("phraseChips").innerHTML = "";
    all.forEach((text) => {
      const b = document.createElement("button");
      b.className = "phrase";
      b.textContent = text;
      b.addEventListener("click", () => speak(text, { fromQuickPhrase: true }));
      $("phraseChips").append(b);
    });
  }

  function renderHistory() {
    const list = safeRead(STORAGE.history, []);
    const root = $("historyList");
    root.innerHTML = "";
    if (!list.length) {
      root.innerHTML = '<p class="sub">Belum ada sesi tersimpan.</p>';
      return;
    }
    list.slice(0, 5).forEach((s) => {
      const row = document.createElement("div");
      row.className = "history-item";
      const info = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = s.title || "Percakapan";
      const meta = document.createElement("small");
      meta.textContent =
        new Date(s.created).toLocaleString("id-ID") + " · " + (s.messages || []).length + " pesan";
      info.append(title, meta);
      const actions = document.createElement("div");
      actions.className = "history-actions";
      const view = document.createElement("button");
      view.textContent = "Lihat";
      view.addEventListener("click", () => {
        $("transcript").innerHTML = "";
        (s.messages || []).forEach((m) => addMessage(m.text, m.who, false));
      });
      const del = document.createElement("button");
      del.textContent = "Hapus";
      del.className = "history-del";
      del.setAttribute("aria-label", "Hapus sesi ini");
      del.addEventListener("click", () => {
        const next = safeRead(STORAGE.history, []).filter((x) => x.id !== s.id);
        safeWrite(STORAGE.history, next);
        if (currentSession && currentSession.id === s.id) {
          currentSession = null;
          sessionMessages = [];
        }
        renderHistory();
      });
      actions.append(view, del);
      row.append(info, actions);
      root.append(row);
    });
  }

  /* ---- Auth, Theme & Settings Modal ---- */
  function getAuthSession() {
    const session = safeRead(STORAGE.authSession, null);
    return session && typeof session.email === "string" && session.email.trim() ? session : null;
  }

  function ensureAuthenticated() {
    const session = getAuthSession();
    if (!session) {
      document.documentElement.style.visibility = "hidden";
      window.location.replace(LOGIN_URL);
      return null;
    }
    return session;
  }

  function syncAccountUI(session) {
    const active = session || getAuthSession();
    const name = (active && active.name && active.name.trim()) || "Pengguna VEXTEX";
    const email = (active && active.email && active.email.trim()) || "-";
    $("accountName").textContent = name;
    $("accountEmail").textContent = email;
    $("accountAvatar").textContent = (name[0] || "V").toUpperCase();
  }

  function applyTheme(theme) {
    const valid = theme === "dark" || theme === "high" ? theme : "light";
    $("themeSelect").value = valid;
    document.body.classList.toggle("dark", valid === "dark");
    document.body.classList.toggle("high", valid === "high");
    document.querySelectorAll(".theme-option").forEach((btn) => {
      const isSelected = btn.dataset.themeOption === valid;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
    });
  }

  function openSettingsModal() {
    syncAccountUI();
    detectHapticSupport();
    syncFeedbackUI();
    $("settingsModal").classList.remove("hidden");
    $("settingsBtn").setAttribute("aria-expanded", "true");
    document.body.style.overflow = "hidden";
    $("closeSettings").focus();
  }

  function closeSettingsModal() {
    if ($("settingsModal").classList.contains("hidden")) return;
    $("settingsModal").classList.add("hidden");
    $("settingsBtn").setAttribute("aria-expanded", "false");
    document.body.style.overflow = "";
    $("settingsBtn").focus();
  }

  function logoutUser() {
    releaseWakeLock();
    try {
      localStorage.removeItem(STORAGE.authSession);
    } catch {
      // Ignore storage error
    }
    document.documentElement.style.visibility = "hidden";
    window.location.replace(LOGIN_URL);
  }

  function applySettings() {
    const s = safeRead(STORAGE.settings, {});
    applyTheme(s.theme || "light");
    if (s.font) {
      $("fontSize").value = s.font;
      document.documentElement.style.setProperty("--font", s.font + "px");
      $("fontValue").textContent = s.font + " px";
    }
    if (s.rate) {
      $("rate").value = s.rate;
      $("rateValue").textContent = s.rate + "×";
    }
    feedbackSettings = normalizeFeedbackSettings(s.feedback);
    detectHapticSupport();
    syncFeedbackUI();
    syncWakeLock();
  }

  function saveSettings() {
    safeWrite(STORAGE.settings, {
      theme: $("themeSelect").value,
      font: $("fontSize").value,
      rate: $("rate").value,
      feedback: feedbackSettings
    });
  }

  function bindFeedbackControls() {
    $("hapticToggle")?.addEventListener("click", () => {
      feedbackSettings.hapticEnabled = !feedbackSettings.hapticEnabled;
      saveSettings();
      syncFeedbackUI();
      if (feedbackSettings.hapticEnabled) {
        vibratePattern("confirm", { force: true });
        setLiveHint("Umpan balik getaran diaktifkan.");
      } else {
        try {
          navigator.vibrate?.(0);
        } catch {
          // Ignore cancel error
        }
        setLiveHint("Umpan balik getaran dinonaktifkan.");
      }
    });

    document.querySelectorAll("[data-haptic-intensity]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.hapticIntensity;
        if (val !== "soft" && val !== "normal" && val !== "strong") return;
        feedbackSettings.hapticIntensity = val;
        saveSettings();
        syncFeedbackUI();
        vibratePattern("transcript", { force: true });
        const names = { soft: "Halus", normal: "Normal", strong: "Kuat" };
        setLiveHint("Kekuatan getaran diatur ke " + names[val] + ".");
      });
    });

    $("testHapticBtn")?.addEventListener("click", () => {
      const cap = detectHapticSupport();
      const ok = vibratePattern("transcript", { force: true });
      const names = { soft: "Halus", normal: "Normal", strong: "Kuat" };
      const level = names[feedbackSettings.hapticIntensity] || "Normal";
      if (ok && cap.tier === "supported") {
        setLiveHint("Menguji pola getaran (" + level + ")...");
      } else if (ok) {
        setLiveHint("Sinyal getar (" + level + ") dikirim — memerlukan motor getar perangkat.");
      } else {
        setLiveHint("Getaran tidak didukung di browser ini. Coba tombol Tes Visual.");
      }
    });

    document.querySelectorAll("[data-try-haptic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.tryHaptic;
        const entry = HAPTIC_PATTERNS[key];
        if (!entry) return;
        const ok = vibratePattern(key, { force: true });
        if (feedbackSettings.visualEnabled) {
          triggerVisualPulse(key, "Pratinjau · " + entry.label, { force: true });
        }
        setLiveHint(
          ok
            ? "Mencoba pola: " + entry.label + "."
            : "Pratinjau: " + entry.label + " (perangkat tidak mendukung getar)."
        );
      });
    });

    document.querySelectorAll("[data-haptic-event]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const evtKey = btn.dataset.hapticEvent;
        if (!(evtKey in feedbackSettings.hapticEvents)) return;
        const next = !feedbackSettings.hapticEvents[evtKey];
        feedbackSettings.hapticEvents[evtKey] = next;
        saveSettings();
        syncFeedbackUI();
        if (next) {
          vibratePattern("confirm", { force: true });
        }
        setLiveHint("Pengaturan momen getaran diperbarui.");
      });
    });

    $("visualToggle")?.addEventListener("click", () => {
      feedbackSettings.visualEnabled = !feedbackSettings.visualEnabled;
      saveSettings();
      syncFeedbackUI();
      if (feedbackSettings.visualEnabled) {
        triggerVisualPulse("transcript", "Kedipan visual status diaktifkan", { force: true });
        setLiveHint("Kedipan visual status diaktifkan.");
      } else {
        clearVisualPulse();
        setLiveHint("Kedipan visual status dinonaktifkan.");
      }
    });

    document.querySelectorAll("[data-visual-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.visualStyle;
        if (val !== "soft" && val !== "bold") return;
        feedbackSettings.visualStyle = val;
        saveSettings();
        syncFeedbackUI();
        const label = val === "bold" ? "Jelas" : "Halus";
        triggerVisualPulse("transcript", "Gaya visual: " + label, { force: true });
        setLiveHint("Gaya penanda visual diatur ke " + label + ".");
      });
    });

    $("testVisualBtn")?.addEventListener("click", () => {
      const sample = VISUAL_DEMO_SEQUENCE[visualDemoIndex % VISUAL_DEMO_SEQUENCE.length];
      visualDemoIndex += 1;
      triggerVisualPulse(sample.key, sample.label, { force: true });
      setLiveHint("Menampilkan contoh kedipan visual status...");
    });

    $("wakeLockToggle")?.addEventListener("click", () => {
      feedbackSettings.wakeLockEnabled = !feedbackSettings.wakeLockEnabled;
      saveSettings();
      syncFeedbackUI();
      syncWakeLock();
      setLiveHint(
        feedbackSettings.wakeLockEnabled
          ? "Layar akan dijaga tetap menyala saat mendengarkan."
          : "Fitur jaga layar tetap menyala dinonaktifkan."
      );
    });

    $("resetFeedbackBtn")?.addEventListener("click", () => {
      feedbackSettings = cloneDefaultFeedback();
      saveSettings();
      syncFeedbackUI();
      syncWakeLock();
      vibratePattern("confirm", { force: true });
      triggerVisualPulse("transcript", "Pengaturan dikembalikan ke bawaan", { force: true });
      setLiveHint("Pengaturan umpan balik dikembalikan ke bawaan.");
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        syncWakeLock();
      }
    });
  }

  /* ---- Initialization ---- */
  function init() {
    const activeSession = ensureAuthenticated();
    if (!activeSession) return;
    syncAccountUI(activeSession);

    window.addEventListener("pageshow", () => {
      ensureAuthenticated();
    });

    $("listenBtn").addEventListener("click", startRecognition);
    $("speakBtn").addEventListener("click", () => speak($("replyInput").value));
    $("replyInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        speak($("replyInput").value);
      }
    });
    $("quickGrid").addEventListener("click", (e) => {
      const b = e.target.closest("[data-phrase]");
      if (b) speak(b.dataset.phrase, { fromQuickPhrase: true });
    });
    $("addPhrase").addEventListener("click", () => {
      const v = $("newPhrase").value.trim();
      if (!v) return;
      const a = safeRead(STORAGE.phrases, []).filter((item) => item !== v);
      a.push(v);
      safeWrite(STORAGE.phrases, a);
      $("newPhrase").value = "";
      renderPhrases();
    });

    $("settingsBtn").addEventListener("click", openSettingsModal);
    $("closeSettings").addEventListener("click", closeSettingsModal);
    $("settingsModal").addEventListener("click", (e) => {
      if (e.target === $("settingsModal")) closeSettingsModal();
    });
    document.querySelectorAll(".theme-option").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyTheme(btn.dataset.themeOption);
        saveSettings();
      });
    });
    bindFeedbackControls();
    $("logoutBtn").addEventListener("click", logoutUser);

    document.addEventListener("keydown", (e) => {
      if ($("settingsModal").classList.contains("hidden")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeSettingsModal();
        return;
      }
      if (e.key === "Tab") {
        const focusables = Array.from(
          $("settingsModal").querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !$("settingsModal").contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last || !$("settingsModal").contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    });

    $("themeSelect").addEventListener("change", () => {
      applyTheme($("themeSelect").value);
      saveSettings();
    });
    $("fontSize").addEventListener("input", () => {
      const n = $("fontSize").value;
      document.documentElement.style.setProperty("--font", n + "px");
      $("fontValue").textContent = n + " px";
      saveSettings();
    });
    $("rate").addEventListener("input", () => {
      $("rateValue").textContent = $("rate").value + "×";
      saveSettings();
    });
    $("clearHistory").addEventListener("click", () => {
      if (confirm("Hapus seluruh riwayat percakapan di perangkat ini?")) {
        safeWrite(STORAGE.history, []);
        renderHistory();
      }
    });
    $("helpBtn").addEventListener("click", () => $("helpModal").classList.remove("hidden"));
    $("closeHelp").addEventListener("click", () => $("helpModal").classList.add("hidden"));
    $("acceptWelcome").addEventListener("click", () => {
      localStorage.setItem(STORAGE.welcomed, "1");
      $("welcomeModal").classList.add("hidden");
    });
    $("skipWelcome").addEventListener("click", () => $("welcomeModal").classList.add("hidden"));

    window.addEventListener("beforeunload", () => {
      if (listening) stopRecognition();
      releaseWakeLock();
    });
    if (window.speechSynthesis) {
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }

    applySettings();
    renderPhrases();
    renderHistory();

    if (!localStorage.getItem(STORAGE.welcomed)) {
      $("welcomeModal").classList.remove("hidden");
    }
    if (!navigator.onLine) {
      $("connectionStatus").textContent = "Offline · Caption tidak tersedia";
      showNotice(
        "Kamu sedang offline. Riwayat dan frasa cepat tetap bisa digunakan, tetapi caption suara membutuhkan internet."
      );
    }
    window.addEventListener("offline", () => {
      $("connectionStatus").textContent = "Offline · Caption tidak tersedia";
      showNotice("Koneksi terputus. Caption online membutuhkan internet.");
      triggerFeedback("alert", "Koneksi internet terputus");
    });
    window.addEventListener("online", () => {
      $("connectionStatus").textContent = "Online · Caption membutuhkan internet";
      hideNotice();
    });

    window.VoxTexFeedback = {
      getSettings: () => ({
        ...feedbackSettings,
        hapticEvents: { ...feedbackSettings.hapticEvents }
      }),
      detectHapticSupport,
      scalePattern,
      triggerFeedback,
      vibratePattern,
      triggerVisualPulse,
      clearVisualPulse
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
