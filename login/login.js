(() => {
  "use strict";

  const AUTH_SESSION_KEY = "vextex_auth_session_v1";
  const AUTH_USERS_KEY = "vextex_auth_users_v1";

  const DEFAULT_AUTH_CONFIG = {
    endpoints: {
      login: "",
      register: "",
      forgotPassword: "",
      oauth: {
        google: "",
        github: "",
        microsoft: ""
      }
    },
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    credentials: "same-origin",
    redirectOnSuccess: "../home/index.html",
    localAuthFallback: true,
    testAccounts: [
      {
        name: "Tester VEXTEX",
        email: "tester@vextex.id",
        password: "vextex123"
      }
    ]
  };

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const OAUTH_LABELS = {
    google: "Google",
    github: "GitHub",
    microsoft: "Microsoft"
  };

  let currentMode = "login";
  let isAnimating = false;
  let lastFocusedElement = null;

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function deepMerge(base, override) {
    const output = isPlainObject(base) ? { ...base } : {};
    if (!isPlainObject(override)) {
      return output;
    }

    for (const key of Object.keys(override)) {
      const val = override[key];
      if (val === undefined) {
        continue;
      }
      if (isPlainObject(val) && isPlainObject(output[key])) {
        output[key] = deepMerge(output[key], val);
      } else if (isPlainObject(val)) {
        output[key] = deepMerge({}, val);
      } else {
        output[key] = val;
      }
    }
    return output;
  }

  function getConfig() {
    const userConfig = isPlainObject(window.VEXTEX_AUTH_CONFIG) ? window.VEXTEX_AUTH_CONFIG : {};
    return deepMerge(DEFAULT_AUTH_CONFIG, userConfig);
  }

  function setConfig(partial) {
    if (!isPlainObject(partial)) {
      return getConfig();
    }
    const existing = isPlainObject(window.VEXTEX_AUTH_CONFIG) ? window.VEXTEX_AUTH_CONFIG : {};
    window.VEXTEX_AUTH_CONFIG = deepMerge(existing, partial);
    return getConfig();
  }

  function getSession() {
    try {
      const raw = window.localStorage.getItem(AUTH_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.email === "string" && parsed.email.trim()) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  function saveSession(user, source) {
    const email = String(user?.email || "").trim().toLowerCase();
    if (!email) return null;
    const fallbackName = email.split("@")[0] || "Pengguna";
    const name = String(user?.name || "").trim() || fallbackName;
    const session = {
      name,
      email,
      source: source || "local",
      loggedInAt: new Date().toISOString()
    };
    try {
      window.localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
    } catch {
      // Ignore storage quota errors
    }
    return session;
  }

  function clearSession() {
    try {
      window.localStorage.removeItem(AUTH_SESSION_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  function readLocalUsers() {
    try {
      const raw = window.localStorage.getItem(AUTH_USERS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeLocalUsers(users) {
    try {
      window.localStorage.setItem(AUTH_USERS_KEY, JSON.stringify(users));
      return true;
    } catch {
      return false;
    }
  }

  async function hashPassword(password, email) {
    const input = `vextex:${String(email || "").trim().toLowerCase()}:${String(password || "")}`;
    if (window.crypto && window.crypto.subtle && typeof TextEncoder === "function") {
      try {
        const bytes = new TextEncoder().encode(input);
        const digest = await window.crypto.subtle.digest("SHA-256", bytes);
        return (
          "sha256:" +
          Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("")
        );
      } catch {
        // Fallback below
      }
    }
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
    }
    return `fnv:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
  }

  function redirectIfAuthenticated() {
    const session = getSession();
    if (!session) return false;
    const config = getConfig();
    const target =
      (typeof config.redirectOnSuccess === "string" && config.redirectOnSuccess.trim()) ||
      "../home/index.html";
    if (target) {
      window.location.replace(target);
      return true;
    }
    return false;
  }

  function parseTimeTokenToMs(token) {
    const trimmed = String(token || "").trim().toLowerCase();
    if (!trimmed) return 0;
    if (trimmed.endsWith("ms")) {
      const num = parseFloat(trimmed.slice(0, -2));
      return Number.isFinite(num) && num > 0 ? num : 0;
    }
    if (trimmed.endsWith("s")) {
      const num = parseFloat(trimmed.slice(0, -1));
      return Number.isFinite(num) && num > 0 ? num * 1000 : 0;
    }
    const num = parseFloat(trimmed);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }

  function parseList(value) {
    return String(value || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function getTransitionTimingInfo(el) {
    if (!el) {
      return { maxMs: 0, leftMs: 0 };
    }
    const cs = window.getComputedStyle(el);
    const props = parseList(cs.transitionProperty);
    if (!props.length || (props.length === 1 && props[0] === "none")) {
      return { maxMs: 0, leftMs: 0 };
    }
    const durations = parseList(cs.transitionDuration).map(parseTimeTokenToMs);
    const delays = parseList(cs.transitionDelay).map(parseTimeTokenToMs);

    let maxMs = 0;
    let leftMs = 0;

    props.forEach((prop, index) => {
      if (prop === "none") return;
      const dur = durations.length ? durations[index % durations.length] : 0;
      const del = delays.length ? delays[index % delays.length] : 0;
      const total = dur + del;
      if (total > maxMs) {
        maxMs = total;
      }
      if (prop === "left" || prop === "all") {
        if (total > leftMs) {
          leftMs = total;
        }
      }
    });

    return { maxMs, leftMs };
  }

  function getAnimationTimingInfo(el) {
    if (!el) {
      return { maxMs: 0, gxMs: 0 };
    }
    const cs = window.getComputedStyle(el);
    const names = parseList(cs.animationName);
    if (!names.length || (names.length === 1 && names[0] === "none")) {
      return { maxMs: 0, gxMs: 0 };
    }
    const durations = parseList(cs.animationDuration).map(parseTimeTokenToMs);
    const delays = parseList(cs.animationDelay).map(parseTimeTokenToMs);

    let maxMs = 0;
    let gxMs = 0;

    names.forEach((name, index) => {
      if (name === "none") return;
      const dur = durations.length ? durations[index % durations.length] : 0;
      const del = delays.length ? delays[index % delays.length] : 0;
      const total = dur + del;
      if (total > maxMs) {
        maxMs = total;
      }
      if (name === "is-gx" && total > gxMs) {
        gxMs = total;
      }
    });

    return { maxMs, gxMs };
  }

  function setFeedback(el, state, message) {
    if (!el) return;
    el.setAttribute("data-state", state || "idle");
    el.textContent = message || "";
  }

  function setSubmitting(form, submitBtn, submitting) {
    if (form) {
      form.dataset.submitting = submitting ? "true" : "false";
    }
    if (submitBtn) {
      submitBtn.disabled = submitting;
      submitBtn.setAttribute("aria-busy", submitting ? "true" : "false");
    }
  }

  function getElements() {
    const mainEl = document.getElementById("auth-main") || document.querySelector(".main");
    const aContainer = document.getElementById("a-container") || document.querySelector(".a-container");
    const bContainer = document.getElementById("b-container") || document.querySelector(".b-container");
    const switchEl = document.getElementById("switch-cnt") || document.querySelector(".switch");
    const switchCircles = Array.from(document.querySelectorAll(".switch__circle"));
    const switchC1 = document.getElementById("switch-c1");
    const switchC2 = document.getElementById("switch-c2");
    const switchBtns = Array.from(document.querySelectorAll(".switch-btn"));
    const modal = document.getElementById("forgot-modal");

    return {
      mainEl,
      aContainer,
      bContainer,
      switchEl,
      switchCircles,
      switchC1,
      switchC2,
      switchBtns,
      modal
    };
  }

  function setContainerHidden(containerEl, hidden) {
    if (!containerEl) return;
    if (
      hidden &&
      document.activeElement &&
      containerEl.contains(document.activeElement) &&
      typeof document.activeElement.blur === "function"
    ) {
      document.activeElement.blur();
    }
    containerEl.setAttribute("aria-hidden", hidden ? "true" : "false");
    const controls = containerEl.querySelectorAll("input, button, a, select, textarea");
    controls.forEach((control) => {
      control.tabIndex = hidden ? -1 : 0;
    });
  }

  function syncAccessibility() {
    const { aContainer, bContainer, switchC1, switchC2 } = getElements();
    const isLogin = currentMode === "login";
    setContainerHidden(aContainer, !isLogin);
    setContainerHidden(bContainer, isLogin);
    setContainerHidden(switchC1, !isLogin);
    setContainerHidden(switchC2, isLogin);
  }

  function switchMode() {
    if (isAnimating) {
      return;
    }

    const {
      mainEl,
      aContainer,
      bContainer,
      switchEl,
      switchCircles,
      switchC1,
      switchC2,
      switchBtns,
      modal
    } = getElements();

    if (!mainEl || !aContainer || !bContainer || !switchEl) {
      return;
    }

    const hadSwitchFocus = Boolean(
      document.activeElement &&
      document.activeElement.classList &&
      document.activeElement.classList.contains("switch-btn")
    );

    isAnimating = true;
    switchBtns.forEach((btn) => {
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
    });

    const controller = new AbortController();
    const isDesktop = window.matchMedia("(min-width: 768px)").matches;
    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    mainEl.classList.add("is-switching");
    void mainEl.offsetWidth;

    const nextMode = currentMode === "login" ? "register" : "login";
    currentMode = nextMode;
    const isRegister = nextMode === "register";

    if (isDesktop && !prefersReduced) {
      switchEl.classList.add("is-gx");
    } else {
      switchEl.classList.remove("is-gx");
    }

    switchEl.classList.toggle("is-txr", isRegister);
    switchCircles.forEach((circle) => {
      circle.classList.toggle("is-txr", isRegister);
    });

    aContainer.classList.toggle("is-txl", isRegister);
    bContainer.classList.toggle("is-txl", isRegister);
    bContainer.classList.toggle("is-z200", isRegister);

    if (switchC1) {
      switchC1.classList.toggle("is-hidden", isRegister);
    }
    if (switchC2) {
      switchC2.classList.toggle("is-hidden", !isRegister);
    }

    syncAccessibility();

    const inspectedElements = [
      mainEl,
      switchEl,
      ...switchCircles,
      aContainer,
      bContainer,
      switchC1,
      switchC2
    ].filter(Boolean);

    let maxDurationMs = 0;
    inspectedElements.forEach((el) => {
      const tInfo = getTransitionTimingInfo(el);
      const aInfo = getAnimationTimingInfo(el);
      maxDurationMs = Math.max(maxDurationMs, tInfo.maxMs, aInfo.maxMs);
    });

    const fallbackMs = Math.ceil(maxDurationMs) + 80;
    let fallbackTimer = 0;

    function finishSwitch() {
      if (!isAnimating) {
        return;
      }
      controller.abort();
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = 0;
      }

      mainEl.classList.remove("is-switching");
      switchEl.classList.remove("is-gx");
      isAnimating = false;

      switchBtns.forEach((btn) => {
        btn.disabled = false;
        btn.setAttribute("aria-disabled", "false");
      });

      syncAccessibility();

      if (hadSwitchFocus && (!modal || modal.hidden)) {
        const targetContainer = currentMode === "register" ? switchC2 : switchC1;
        const targetBtn = targetContainer ? targetContainer.querySelector(".switch-btn") : null;
        if (targetBtn && typeof targetBtn.focus === "function") {
          targetBtn.focus({ preventScroll: true });
        }
      }
    }

    const switchTransition = getTransitionTimingInfo(switchEl);
    const switchAnimation = getAnimationTimingInfo(switchEl);
    const hasLeftTransition = switchTransition.leftMs > 1;
    const hasGxAnimation = switchAnimation.gxMs > 1;

    if (isDesktop && !prefersReduced && (hasLeftTransition || hasGxAnimation)) {
      let leftDone = !hasLeftTransition;
      let gxDone = !hasGxAnimation;

      const checkDesktopDone = () => {
        if (leftDone && gxDone) {
          finishSwitch();
        }
      };

      if (hasLeftTransition) {
        const onSwitchTransition = (event) => {
          if (event.target === event.currentTarget && event.propertyName === "left") {
            leftDone = true;
            checkDesktopDone();
          }
        };
        switchEl.addEventListener("transitionend", onSwitchTransition, { signal: controller.signal });
        switchEl.addEventListener("transitioncancel", onSwitchTransition, { signal: controller.signal });
      }

      if (hasGxAnimation) {
        const onSwitchAnimation = (event) => {
          if (event.target === event.currentTarget && event.animationName === "is-gx") {
            gxDone = true;
            checkDesktopDone();
          }
        };
        switchEl.addEventListener("animationend", onSwitchAnimation, { signal: controller.signal });
        switchEl.addEventListener("animationcancel", onSwitchAnimation, { signal: controller.signal });
      }
    } else {
      const mobileElements = [
        ...switchCircles,
        aContainer,
        bContainer,
        switchC1,
        switchC2
      ].filter(Boolean);

      let maxTransitionMs = 0;
      mobileElements.forEach((el) => {
        const info = getTransitionTimingInfo(el);
        if (info.maxMs > maxTransitionMs) {
          maxTransitionMs = info.maxMs;
        }
      });

      const onMobileTransition = (event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        const elapsedMs = (Number.isFinite(event.elapsedTime) ? event.elapsedTime : 0) * 1000;
        if (maxTransitionMs <= 1 || elapsedMs >= maxTransitionMs - 10) {
          finishSwitch();
        }
      };

      mobileElements.forEach((el) => {
        el.addEventListener("transitionend", onMobileTransition, { signal: controller.signal });
        el.addEventListener("transitioncancel", onMobileTransition, { signal: controller.signal });
      });
    }

    fallbackTimer = window.setTimeout(finishSwitch, fallbackMs);
  }

  async function submitJsonRequest(endpoint, payload, config) {
    const headers = {
      ...(config.headers || {})
    };
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      credentials: config.credentials || "same-origin",
      body: JSON.stringify(payload)
    });

    const rawText = await res.text();
    let data = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
    }

    if (!res.ok || (data && data.success === false)) {
      const message =
        (data && (data.message || data.error)) ||
        `Permintaan gagal (HTTP ${res.status}). Silakan coba lagi.`;
      return { ok: false, data, error: message };
    }

    return { ok: true, data };
  }

  function safeRedirectUrl(raw) {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) return "";
    try {
      const resolved = new URL(value, window.location.origin);
      if (resolved.origin !== window.location.origin) return "";
      return resolved.href;
    } catch {
      return "";
    }
  }

  function handleAuthSuccess(mode, data, config) {
    const redirectUrl = safeRedirectUrl(
      (data && typeof data.redirectUrl === "string" && data.redirectUrl.trim()) ||
      (data && typeof data.redirectTo === "string" && data.redirectTo.trim()) ||
      (typeof config.redirectOnSuccess === "string" && config.redirectOnSuccess.trim()) ||
      ""
    );

    if (!redirectUrl) {
      return;
    }

    const evt = new CustomEvent("vextex:auth-success", {
      detail: { mode, data, redirectUrl },
      cancelable: true
    });
    const shouldNavigate = window.dispatchEvent(evt);
    if (shouldNavigate) {
      window.location.replace(redirectUrl);
    }
  }

  function setupPasswordToggles() {
    const toggles = document.querySelectorAll(".form__toggle-pw");
    toggles.forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.togglePassword;
        const input = targetId
          ? document.getElementById(targetId)
          : btn.closest(".form__field")?.querySelector("input");
        if (!input) return;

        const isVisible = input.type === "password";
        input.type = isVisible ? "text" : "password";
        btn.setAttribute("aria-pressed", isVisible ? "true" : "false");
        btn.setAttribute(
          "aria-label",
          isVisible ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"
        );
        input.focus({ preventScroll: true });
      });
    });
  }

  function getModalFocusables(modal) {
    if (!modal) return [];
    const selector = [
      "button:not([disabled])",
      "input:not([disabled])",
      "a[href]",
      "select:not([disabled])",
      "textarea:not([disabled])",
      '[tabindex]:not([tabindex="-1"])'
    ].join(", ");

    return Array.from(modal.querySelectorAll(selector)).filter((el) => {
      if (el.hasAttribute("hidden")) return false;
      const cs = window.getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden" && el.getClientRects().length > 0;
    });
  }

  function setupForgotModal() {
    const mainEl = document.getElementById("auth-main") || document.querySelector(".main");
    const modal = document.getElementById("forgot-modal");
    const openBtn = document.getElementById("forgot-password-btn");
    const closeBtn = document.getElementById("forgot-modal-close");
    const cancelBtn = document.getElementById("forgot-modal-cancel");
    const forgotEmail = document.getElementById("forgot-email");
    const forgotFeedback = document.getElementById("forgot-feedback");
    const loginEmail = document.getElementById("login-email");

    if (!modal) return;

    function openModal() {
      lastFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (forgotEmail && !forgotEmail.value.trim() && loginEmail && loginEmail.value.trim()) {
        forgotEmail.value = loginEmail.value.trim();
      }

      setFeedback(forgotFeedback, "idle", "");

      if (mainEl && "inert" in mainEl) {
        mainEl.inert = true;
      }

      modal.hidden = false;
      modal.setAttribute("aria-hidden", "false");
      modal.classList.add("is-open");

      if (forgotEmail && typeof forgotEmail.focus === "function") {
        forgotEmail.focus({ preventScroll: true });
      }
    }

    function closeModal() {
      if (modal.hidden) return;

      if (
        document.activeElement &&
        modal.contains(document.activeElement) &&
        typeof document.activeElement.blur === "function"
      ) {
        document.activeElement.blur();
      }

      modal.hidden = true;
      modal.setAttribute("aria-hidden", "true");
      modal.classList.remove("is-open");

      if (mainEl && "inert" in mainEl) {
        mainEl.inert = false;
      }

      if (
        lastFocusedElement &&
        lastFocusedElement.isConnected &&
        typeof lastFocusedElement.focus === "function"
      ) {
        lastFocusedElement.focus({ preventScroll: true });
      }
      lastFocusedElement = null;
    }

    if (openBtn) {
      openBtn.addEventListener("click", openModal);
    }
    if (closeBtn) {
      closeBtn.addEventListener("click", closeModal);
    }
    if (cancelBtn) {
      cancelBtn.addEventListener("click", closeModal);
    }

    modal.addEventListener("click", (event) => {
      if (event.target === modal) {
        closeModal();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (modal.hidden) return;

      if (event.key === "Escape") {
        event.preventDefault();
        closeModal();
        return;
      }

      if (event.key === "Tab") {
        const focusables = getModalFocusables(modal);
        if (!focusables.length) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (event.shiftKey) {
          if (document.activeElement === first || !modal.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last || !modal.contains(document.activeElement)) {
            event.preventDefault();
            first.focus();
          }
        }
      }
    });
  }

  function setupForms() {
    const loginForm = document.getElementById("a-form");
    const loginEmail = document.getElementById("login-email");
    const loginPassword = document.getElementById("login-password");
    const loginFeedback = document.getElementById("login-feedback");
    const loginSubmit = document.getElementById("login-submit");

    if (loginForm) {
      loginForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (loginForm.dataset.submitting === "true") {
          return;
        }

        const email = loginEmail ? loginEmail.value.trim() : "";
        const password = loginPassword ? loginPassword.value : "";

        if (!email) {
          setFeedback(loginFeedback, "error", "Mohon masukkan alamat email Anda.");
          loginEmail?.focus({ preventScroll: true });
          return;
        }
        if (!EMAIL_REGEX.test(email)) {
          setFeedback(loginFeedback, "error", "Format email tidak valid. Contoh: nama@domain.com");
          loginEmail?.focus({ preventScroll: true });
          return;
        }
        if (!password) {
          setFeedback(loginFeedback, "error", "Mohon masukkan kata sandi Anda.");
          loginPassword?.focus({ preventScroll: true });
          return;
        }

        const config = getConfig();
        const endpoint = typeof config.endpoints?.login === "string" ? config.endpoints.login.trim() : "";
        if (!endpoint) {
          if (config.localAuthFallback === false) {
            setFeedback(
              loginFeedback,
              "info",
              "Endpoint login belum dikonfigurasi. Atur VEXTEX_AUTH_CONFIG.endpoints.login untuk terhubung ke backend."
            );
            return;
          }

          setSubmitting(loginForm, loginSubmit, true);
          try {
            const normalizedEmail = email.toLowerCase();
            const users = readLocalUsers();
            const matchedUser = users.find(
              (u) => u && typeof u.email === "string" && u.email.toLowerCase() === normalizedEmail
            );
            const testAccounts = Array.isArray(config.testAccounts) ? config.testAccounts : [];
            const matchedTestAccount = !matchedUser
              ? testAccounts.find(
                  (u) => u && typeof u.email === "string" && u.email.toLowerCase() === normalizedEmail
                )
              : null;

            if (!matchedUser && !matchedTestAccount) {
              setFeedback(
                loginFeedback,
                "error",
                "Akun belum terdaftar. Silakan klik DAFTAR untuk membuat akun terlebih dahulu."
              );
              return;
            }

            if (matchedUser) {
              const passwordHash = await hashPassword(password, normalizedEmail);
              if (matchedUser.passwordHash !== passwordHash) {
                setFeedback(loginFeedback, "error", "Kata sandi salah. Silakan periksa kembali.");
                loginPassword?.focus({ preventScroll: true });
                return;
              }
              const session = saveSession(
                { name: matchedUser.name, email: matchedUser.email },
                "local"
              );
              setFeedback(
                loginFeedback,
                "success",
                "Berhasil masuk ke akun VEXTEX. Mengalihkan ke beranda..."
              );
              handleAuthSuccess("login", { user: session }, config);
              return;
            }

            if (matchedTestAccount.password !== password) {
              setFeedback(loginFeedback, "error", "Kata sandi salah. Silakan periksa kembali.");
              loginPassword?.focus({ preventScroll: true });
              return;
            }
            const session = saveSession(
              { name: matchedTestAccount.name, email: matchedTestAccount.email },
              "local-test"
            );
            setFeedback(
              loginFeedback,
              "success",
              "Berhasil masuk ke akun VEXTEX. Mengalihkan ke beranda..."
            );
            handleAuthSuccess("login", { user: session }, config);
          } finally {
            setSubmitting(loginForm, loginSubmit, false);
          }
          return;
        }

        setSubmitting(loginForm, loginSubmit, true);
        setFeedback(loginFeedback, "info", "Memproses permintaan masuk...");

        try {
          const result = await submitJsonRequest(endpoint, { email, password }, config);
          if (!result.ok) {
            setFeedback(loginFeedback, "error", result.error);
            return;
          }
          saveSession(
            {
              name: result.data?.user?.name || email.split("@")[0],
              email: result.data?.user?.email || email
            },
            "api"
          );
          setFeedback(
            loginFeedback,
            "success",
            (result.data && result.data.message) || "Berhasil masuk ke akun VEXTEX."
          );
          handleAuthSuccess("login", result.data, config);
        } catch {
          setFeedback(
            loginFeedback,
            "error",
            "Gagal terhubung ke server. Periksa koneksi Anda dan coba lagi."
          );
        } finally {
          setSubmitting(loginForm, loginSubmit, false);
        }
      });
    }

    const registerForm = document.getElementById("b-form");
    const registerName = document.getElementById("register-name");
    const registerEmail = document.getElementById("register-email");
    const registerPassword = document.getElementById("register-password");
    const registerFeedback = document.getElementById("register-feedback");
    const registerSubmit = document.getElementById("register-submit");

    if (registerForm) {
      registerForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (registerForm.dataset.submitting === "true") {
          return;
        }

        const name = registerName ? registerName.value.trim() : "";
        const email = registerEmail ? registerEmail.value.trim() : "";
        const password = registerPassword ? registerPassword.value : "";

        if (name.length < 2) {
          setFeedback(registerFeedback, "error", "Nama lengkap minimal terdiri dari 2 karakter.");
          registerName?.focus({ preventScroll: true });
          return;
        }
        if (!email) {
          setFeedback(registerFeedback, "error", "Mohon masukkan alamat email Anda.");
          registerEmail?.focus({ preventScroll: true });
          return;
        }
        if (!EMAIL_REGEX.test(email)) {
          setFeedback(registerFeedback, "error", "Format email tidak valid. Contoh: nama@domain.com");
          registerEmail?.focus({ preventScroll: true });
          return;
        }
        if (password.length < 8) {
          setFeedback(registerFeedback, "error", "Kata sandi minimal terdiri dari 8 karakter.");
          registerPassword?.focus({ preventScroll: true });
          return;
        }

        const config = getConfig();
        const endpoint = typeof config.endpoints?.register === "string" ? config.endpoints.register.trim() : "";
        if (!endpoint) {
          if (config.localAuthFallback === false) {
            setFeedback(
              registerFeedback,
              "info",
              "Endpoint pendaftaran belum dikonfigurasi. Atur VEXTEX_AUTH_CONFIG.endpoints.register untuk terhubung ke backend."
            );
            return;
          }

          setSubmitting(registerForm, registerSubmit, true);
          try {
            const normalizedEmail = email.toLowerCase();
            const users = readLocalUsers();
            const testAccounts = Array.isArray(config.testAccounts) ? config.testAccounts : [];
            const exists =
              users.some(
                (u) => u && typeof u.email === "string" && u.email.toLowerCase() === normalizedEmail
              ) ||
              testAccounts.some(
                (u) => u && typeof u.email === "string" && u.email.toLowerCase() === normalizedEmail
              );
            if (exists) {
              setFeedback(
                registerFeedback,
                "error",
                "Email sudah terdaftar. Silakan masuk menggunakan akun Anda."
              );
              registerEmail?.focus({ preventScroll: true });
              return;
            }
            const passwordHash = await hashPassword(password, normalizedEmail);
            users.push({
              name,
              email: normalizedEmail,
              passwordHash,
              createdAt: new Date().toISOString()
            });
            if (!writeLocalUsers(users)) {
              setFeedback(
                registerFeedback,
                "error",
                "Gagal menyimpan data akun di browser. Periksa ruang penyimpanan perangkat."
              );
              return;
            }
            const session = saveSession({ name, email: normalizedEmail }, "local");
            setFeedback(
              registerFeedback,
              "success",
              "Pendaftaran berhasil! Mengalihkan ke beranda..."
            );
            handleAuthSuccess("register", { user: session }, config);
          } finally {
            setSubmitting(registerForm, registerSubmit, false);
          }
          return;
        }

        setSubmitting(registerForm, registerSubmit, true);
        setFeedback(registerFeedback, "info", "Mendaftarkan akun VEXTEX Anda...");

        try {
          const result = await submitJsonRequest(endpoint, { name, email, password }, config);
          if (!result.ok) {
            setFeedback(registerFeedback, "error", result.error);
            return;
          }
          saveSession(
            {
              name: result.data?.user?.name || name,
              email: result.data?.user?.email || email
            },
            "api"
          );
          setFeedback(
            registerFeedback,
            "success",
            (result.data && result.data.message) || "Pendaftaran akun VEXTEX berhasil."
          );
          handleAuthSuccess("register", result.data, config);
        } catch {
          setFeedback(
            registerFeedback,
            "error",
            "Gagal terhubung ke server. Periksa koneksi Anda dan coba lagi."
          );
        } finally {
          setSubmitting(registerForm, registerSubmit, false);
        }
      });
    }

    const forgotForm = document.getElementById("forgot-form");
    const forgotEmail = document.getElementById("forgot-email");
    const forgotFeedback = document.getElementById("forgot-feedback");
    const forgotSubmit = document.getElementById("forgot-submit");

    if (forgotForm) {
      forgotForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (forgotForm.dataset.submitting === "true") {
          return;
        }

        const email = forgotEmail ? forgotEmail.value.trim() : "";
        if (!email) {
          setFeedback(forgotFeedback, "error", "Mohon masukkan alamat email pemulihan Anda.");
          forgotEmail?.focus({ preventScroll: true });
          return;
        }
        if (!EMAIL_REGEX.test(email)) {
          setFeedback(forgotFeedback, "error", "Format email tidak valid. Contoh: nama@domain.com");
          forgotEmail?.focus({ preventScroll: true });
          return;
        }

        const config = getConfig();
        const endpoint =
          typeof config.endpoints?.forgotPassword === "string"
            ? config.endpoints.forgotPassword.trim()
            : "";

        if (!endpoint) {
          setFeedback(
            forgotFeedback,
            "info",
            "Endpoint pemulihan kata sandi belum dikonfigurasi. Atur VEXTEX_AUTH_CONFIG.endpoints.forgotPassword untuk mengaktifkan fitur ini."
          );
          return;
        }

        setSubmitting(forgotForm, forgotSubmit, true);
        setFeedback(forgotFeedback, "info", "Mengirim tautan pemulihan...");

        try {
          const result = await submitJsonRequest(endpoint, { email }, config);
          if (!result.ok) {
            setFeedback(forgotFeedback, "error", result.error);
            return;
          }
          setFeedback(
            forgotFeedback,
            "success",
            (result.data && result.data.message) ||
              "Tautan pemulihan kata sandi telah dikirim ke email Anda."
          );
        } catch {
          setFeedback(
            forgotFeedback,
            "error",
            "Gagal terhubung ke server. Periksa koneksi Anda dan coba lagi."
          );
        } finally {
          setSubmitting(forgotForm, forgotSubmit, false);
        }
      });
    }

    const oauthButtons = document.querySelectorAll(".form__icon[data-oauth-provider]");
    oauthButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const provider = (btn.dataset.oauthProvider || "").trim().toLowerCase();
        const providerLabel = OAUTH_LABELS[provider] || provider || "OAuth";
        const owningForm = btn.closest("form");
        const feedbackEl = owningForm ? owningForm.querySelector(".form__feedback") : null;

        const config = getConfig();
        const rawUrl = config.endpoints?.oauth?.[provider];
        const url = typeof rawUrl === "string" ? rawUrl.trim() : "";

        if (!url) {
          setFeedback(
            feedbackEl,
            "info",
            `OAuth ${providerLabel} belum dikonfigurasi. Atur VEXTEX_AUTH_CONFIG.endpoints.oauth.${provider}.`
          );
          return;
        }

        const evt = new CustomEvent("vextex:oauth", {
          detail: { provider, url },
          cancelable: true
        });
        const shouldNavigate = window.dispatchEvent(evt);
        if (shouldNavigate) {
          window.location.assign(url);
        }
      });
    });
  }

  function init() {
    if (redirectIfAuthenticated()) {
      return;
    }

    const { switchBtns } = getElements();
    switchBtns.forEach((btn) => {
      btn.addEventListener("click", switchMode);
    });

    setupPasswordToggles();
    setupForgotModal();
    setupForms();
    syncAccessibility();

    window.addEventListener("pageshow", () => {
      redirectIfAuthenticated();
    });
  }

  async function checkSession() {
    try {
      const res = await fetch("../session.php", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      });
      if (!res.ok) {
        return { authenticated: false, user: null };
      }
      const data = await res.json();
      return {
        authenticated: Boolean(data && data.authenticated),
        user: (data && data.user) || null
      };
    } catch {
      return { authenticated: false, user: null };
    }
  }

  async function logout() {
    try {
      const res = await fetch("../session.php?action=logout", {
        method: "POST",
        headers: { Accept: "application/json" },
        credentials: "same-origin"
      });
      const data = await res.json().catch(() => null);
      return Boolean(res.ok && data && data.success);
    } catch {
      return false;
    }
  }

  window.VextexAuth = {
    getConfig,
    setConfig,
    getSession,
    clearSession,
    getMode: () => currentMode,
    switchMode,
    checkSession,
    logout
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
