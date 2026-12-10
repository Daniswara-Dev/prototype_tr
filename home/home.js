(() => {
  "use strict";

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

  let recognition = null;
  let listening = false;
  let currentSession = null;
  let voices = [];
  let sessionMessages = [];
  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let recordTimer = null;
  const MAX_RECORD_MS = 3 * 60 * 1000;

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
    const item = { who, text, time: new Date().toISOString() };
    sessionMessages.push(item);
    if (save && currentSession) currentSession.messages = sessionMessages;
  }

  function setListening(on) {
    listening = on;
    $("listenBtn").textContent = on ? "■ Berhenti Mendengarkan" : "🎙 Mulai Mendengarkan";
    $("listenBtn").classList.toggle("stop", on);
    $("liveDot").classList.toggle("live", on);
    $("liveStatus").textContent = on ? "Sedang mendengarkan" : "Belum aktif";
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

  function stopRecognition() {
    if (recordTimer) {
      clearTimeout(recordTimer);
      recordTimer = null;
    }
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder.stop();
    } else {
      if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
      mediaRecorder = null;
      setListening(false);
    }
  }

  async function startRecognition() {
    hideNotice();
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showNotice("Browser belum mendukung perekaman audio. Gunakan Chrome terbaru.");
      return;
    }
    if (!window.isSecureContext) {
      showNotice("Mikrofon memerlukan HTTPS atau localhost.");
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
      mediaRecorder = type
        ? new MediaRecorder(mediaStream, { mimeType: type })
        : new MediaRecorder(mediaStream);
      mediaRecorder.ondataavailable = (e) => {
        if (e.data?.size) audioChunks.push(e.data);
      };
      mediaRecorder.onstop = async () => {
        if (recordTimer) {
          clearTimeout(recordTimer);
          recordTimer = null;
        }
        setListening(false);
        showNotice("Audio sedang diproses AI...");
        const blob = new Blob(audioChunks, { type: mediaRecorder?.mimeType || "audio/webm" });
        mediaStream?.getTracks().forEach((t) => t.stop());
        mediaStream = null;
        mediaRecorder = null;
        if (!blob.size) {
          showNotice("Rekaman kosong. Coba lagi.");
          return;
        }
        try {
          const form = new FormData();
          form.append("audio", blob, "voxtex.webm");
          const res = await fetch(TRANSCRIBE_ENDPOINT, { method: "POST", body: form });
          const data = await res.json();
          if (!res.ok || !data.success) throw new Error(data.error || "Deepgram gagal.");
          const segments = data.segments || [];
          if (segments.length) {
            let speaker = null;
            let words = [];
            const flush = () => {
              if (words.length) {
                addMessage(
                  words.join(" "),
                  speaker === null ? "Pembicara belum dikenali" : "Pembicara " + (Number(speaker) + 1)
                );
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
          } else {
            showNotice("Tidak ada ucapan yang terdeteksi.");
          }
          saveSession();
          const arch = data.diarize_info?.arch ?? "tidak tersedia";
          const confidence = data.segments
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
        }
        audioChunks = [];
      };
      mediaRecorder.start();
      setListening(true);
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
    }
  }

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

  function speak(text) {
    text = (text || "").trim();
    if (!text) return;
    if (!("speechSynthesis" in window)) {
      showNotice("Fitur suara tidak didukung browser ini.");
      return;
    }
    const wasListening = listening;
    if (wasListening) {
      try {
        recognition?.stop();
      } catch {
        // Ignore stop error
      }
      setListening(false);
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "id-ID";
    utter.rate = Number($("rate").value);
    const idx = $("voiceSelect").value;
    if (idx !== "" && voices[Number(idx)]) utter.voice = voices[Number(idx)];
    utter.onstart = () => {};
    utter.onend = () => {
      if (wasListening && recognition) {
        try {
          recognition.start();
          setListening(true);
        } catch {
          // Ignore restart error
        }
      }
    };
    window.speechSynthesis.speak(utter);
    addMessage(text, "Saya");
    $("replyInput").value = "";
  }

  function renderPhrases() {
    const custom = safeRead(STORAGE.phrases, []);
    const all = [...defaults, ...custom];
    $("phraseChips").innerHTML = "";
    all.slice(0, 7).forEach((text) => {
      const b = document.createElement("button");
      b.className = "phrase";
      b.textContent = text;
      b.addEventListener("click", () => speak(text));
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
  }

  function saveSettings() {
    safeWrite(STORAGE.settings, {
      theme: $("themeSelect").value,
      font: $("fontSize").value,
      rate: $("rate").value
    });
  }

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
      if (b) speak(b.dataset.phrase);
    });
    $("addPhrase").addEventListener("click", () => {
      const v = $("newPhrase").value.trim();
      if (!v) return;
      const a = safeRead(STORAGE.phrases, []);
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
    });
    window.addEventListener("online", () => {
      $("connectionStatus").textContent = "Online · Caption membutuhkan internet";
      hideNotice();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
