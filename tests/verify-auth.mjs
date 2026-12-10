#!/usr/bin/env node
/**
 * VEXTEX Single-Page Sliding Auth Portal — Automated Headless Firefox Verification Suite
 *
 * Zero-dependency runner using Node 26 native WebSocket + node:http + node:child_process
 * driving headless Firefox over WebDriver BiDi.
 *
 * Canonical command:
 *   node tests/verify-auth.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const KEY = {
  TAB: "\uE004",
  SHIFT: "\uE008",
  ESCAPE: "\uE00C"
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function approxEqual(actual, expected, tolerance = 1, label = "value") {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, got ${actual}`
  );
}

function resolveFirefoxBinary() {
  const candidates = [
    process.env.FIREFOX_BIN,
    "/usr/lib/firefox/firefox",
    path.join(os.homedir(), ".local/bin/firefox")
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }

  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, "firefox");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }

  throw new Error(
    "Headless Firefox binary not found. Checked /usr/lib/firefox/firefox, ~/.local/bin/firefox, FIREFOX_BIN, and PATH."
  );
}

function startStaticAndMockServer() {
  const mockRequests = [];

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (req.method === "POST" && pathname.startsWith("/mock/")) {
        const chunks = [];
        for await (const chunk of req) {
          chunks.push(chunk);
        }
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsedBody = null;
        try {
          parsedBody = rawBody ? JSON.parse(rawBody) : null;
        } catch {
          parsedBody = null;
        }
        mockRequests.push({
          method: req.method,
          path: pathname,
          body: parsedBody,
          rawBody
        });

        if (pathname === "/mock/login") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              success: true,
              message: "Login berhasil. Mengalihkan ke dasbor VEXTEX...",
              user: { email: parsedBody?.email || "" }
            })
          );
          return;
        }

        if (pathname === "/mock/register") {
          res.writeHead(422, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              success: false,
              message: "Email sudah terdaftar di VEXTEX."
            })
          );
          return;
        }

        if (pathname === "/mock/forgot") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              success: true,
              message: "Tautan pemulihan kata sandi telah dikirim."
            })
          );
          return;
        }

        if (pathname === "/mock/forgot-500") {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Internal Server Error");
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ success: false, message: "Mock endpoint tidak ditemukan." }));
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method Not Allowed");
        return;
      }

      let relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      let targetPath = path.resolve(ROOT_DIR, relPath);
      if (targetPath !== ROOT_DIR && !targetPath.startsWith(ROOT_DIR + path.sep)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }

      let stat;
      try {
        stat = fs.statSync(targetPath);
        if (stat.isDirectory()) {
          targetPath = path.join(targetPath, "index.html");
          stat = fs.statSync(targetPath);
        }
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      if (!stat.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store"
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(targetPath).pipe(res);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String(err));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        mockRequests,
        close: () => new Promise((resClose) => server.close(() => resClose()))
      });
    });
  });
}

class BiDiSession {
  constructor(firefoxBin, userPrefs = {}) {
    this.firefoxBin = firefoxBin;
    this.userPrefs = userPrefs;
    this.profileDir = null;
    this.proc = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.contextId = null;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.closed = false;
  }

  async start() {
    this.profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "vextex-ff-bidi-"));
    const prefLines = Object.entries(this.userPrefs).map(
      ([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`
    );
    if (prefLines.length > 0) {
      fs.writeFileSync(path.join(this.profileDir, "user.js"), prefLines.join("\n") + "\n", "utf8");
    }

    const args = [
      "--headless",
      "--no-remote",
      "--profile",
      this.profileDir,
      "--remote-debugging-port=0"
    ];

    const baseWsUrl = await new Promise((resolve, reject) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      let settled = false;

      const proc = spawn(this.firefoxBin, args, {
        stdio: ["ignore", "pipe", "pipe"]
      });
      this.proc = proc;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Timed out waiting for Firefox WebDriver BiDi.\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`
            )
          );
        }
      }, 15000);

      const checkOutput = (chunk, isErr) => {
        const text = chunk.toString("utf8");
        if (isErr) stderrBuf += text;
        else stdoutBuf += text;
        const combined = stdoutBuf + "\n" + stderrBuf;
        const match = combined.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
        if (match && !settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(match[1]);
        }
      };

      proc.stdout.on("data", (d) => checkOutput(d, false));
      proc.stderr.on("data", (d) => checkOutput(d, true));
      proc.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(err);
        }
      });
      proc.once("exit", (code, signal) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(
            new Error(
              `Firefox exited prematurely (code=${code}, signal=${signal}).\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`
            )
          );
        }
      });
    });

    const wsUrl = baseWsUrl.endsWith("/session") ? baseWsUrl : `${baseWsUrl}/session`;
    this.ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WebSocket connect timeout")), 8000);
      this.ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.ws.onerror = (ev) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket connection error: ${ev?.message || ev?.type || "unknown"}`));
      };
    });

    this.ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.type === "error") {
          reject(new Error(`BiDi error [${msg.error}]: ${msg.message}`));
        } else {
          resolve(msg.result);
        }
        return;
      }
      if (msg.type === "event" && msg.method === "log.entryAdded") {
        const entry = msg.params || {};
        if (entry.type === "console" && entry.level === "error") {
          this.consoleErrors.push(entry.text || JSON.stringify(entry));
        } else if (entry.type === "javascript" && entry.level === "error") {
          this.pageErrors.push(entry.text || JSON.stringify(entry));
        }
      }
    };

    this.ws.onclose = () => {
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error("WebDriver BiDi WebSocket closed"));
      }
      this.pending.clear();
    };

    await this.send("session.new", { capabilities: {} });
    await this.send("session.subscribe", {
      events: ["log.entryAdded", "browsingContext.load"]
    });
    const tree = await this.send("browsingContext.getTree", {});
    assert.ok(tree.contexts?.length > 0, "No browsingContext returned by Firefox");
    this.contextId = tree.contexts[0].context;
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`BiDi command timed out: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async navigate(url, { waitForAuth = true } = {}) {
    await this.send("browsingContext.navigate", {
      context: this.contextId,
      url,
      wait: "interactive"
    });
    if (!waitForAuth) {
      return;
    }
    await this.waitFor(
      `document.readyState !== "loading" &&
       Boolean(window.VextexAuth) &&
       Array.from(document.styleSheets).some((s) => s.href && s.href.includes("login.css"))`,
      10000,
      25,
      `page interactive + login.css + VextexAuth on ${url}`
    );
  }

  async setViewport(width, height) {
    await this.send("browsingContext.setViewport", {
      context: this.contextId,
      viewport: { width, height },
      devicePixelRatio: 1
    });
    await this.evalJson(`
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
      })
    `);
  }

  async evalJson(expression) {
    const wrapped = `(async () => {
      const __val = await (${expression});
      return JSON.stringify(__val === undefined ? null : __val);
    })()`;
    const res = await this.send("script.evaluate", {
      expression: wrapped,
      target: { context: this.contextId },
      awaitPromise: true,
      resultOwnership: "none"
    });
    if (res.type === "exception") {
      const details = res.exceptionDetails?.text || JSON.stringify(res.exceptionDetails);
      throw new Error(`Page script exception: ${details}`);
    }
    const raw = res.result?.value;
    if (typeof raw !== "string") {
      return raw;
    }
    return JSON.parse(raw);
  }

  async waitFor(predicateExpr, timeoutMs = 4000, intervalMs = 25, label = "condition") {
    const start = Date.now();
    while (Date.now() - start <= timeoutMs) {
      const ok = await this.evalJson(`Boolean(${predicateExpr})`);
      if (ok) return Date.now() - start;
      await sleep(intervalMs);
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
  }

  async pressKey(keyValue) {
    await this.send("input.performActions", {
      context: this.contextId,
      actions: [
        {
          type: "key",
          id: "keyboard",
          actions: [
            { type: "keyDown", value: keyValue },
            { type: "keyUp", value: keyValue }
          ]
        }
      ]
    });
  }

  async pressShiftTab() {
    await this.send("input.performActions", {
      context: this.contextId,
      actions: [
        {
          type: "key",
          id: "keyboard",
          actions: [
            { type: "keyDown", value: KEY.SHIFT },
            { type: "keyDown", value: KEY.TAB },
            { type: "keyUp", value: KEY.TAB },
            { type: "keyUp", value: KEY.SHIFT }
          ]
        }
      ]
    });
  }

  async clickAt(x, y) {
    await this.send("input.performActions", {
      context: this.contextId,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", x: Math.round(x), y: Math.round(y), origin: "viewport" },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 }
          ]
        }
      ]
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;

    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        await Promise.race([this.send("session.end", {}, 2000), sleep(500)]);
      }
    } catch {
      // ignore
    }

    try {
      this.ws?.close();
    } catch {
      // ignore
    }

    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      await Promise.race([
        new Promise((resolve) => this.proc.once("exit", resolve)),
        sleep(1500)
      ]);
      if (this.proc.exitCode === null && this.proc.signalCode === null) {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }

    if (this.profileDir) {
      try {
        fs.rmSync(this.profileDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

async function switchAndWait(session, targetSelector) {
  await session.evalJson(`(() => {
    document.querySelector(${JSON.stringify(targetSelector)}).click();
    return true;
  })()`);
  await session.waitFor(
    `!document.querySelector(".main").classList.contains("is-switching") &&
     Array.from(document.querySelectorAll(".switch-btn")).every((b) => !b.disabled)`,
    3000,
    25,
    `switch completion after clicking ${targetSelector}`
  );
  await session.evalJson(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
}

async function runSuite() {
  const firefoxBin = resolveFirefoxBinary();
  const srv = await startStaticAndMockServer();
  const primarySession = new BiDiSession(firefoxBin);
  const reducedMotionSession = new BiDiSession(firefoxBin, {
    "ui.prefersReducedMotion": 1
  });

  const cleanupSignal = async () => {
    await primarySession.close();
    await reducedMotionSession.close();
    await srv.close();
  };
  process.once("SIGINT", cleanupSignal);
  process.once("SIGTERM", cleanupSignal);

  const results = [];
  const recordPass = (name) => {
    results.push(name);
    console.log(`[PASS] ${name}`);
  };

  try {
    // -----------------------------------------------------------------------
    // 1. File Serving & Token Integrity
    // -----------------------------------------------------------------------
    for (const asset of [
      "/index.html",
      "/login/index.html",
      "/login/login.css",
      "/login/login.js",
      "/home/index.html",
      "/home/home.css",
      "/home/home.js"
    ]) {
      const resp = await fetch(`${srv.baseUrl}${asset}`);
      assert.equal(resp.status, 200, `Expected HTTP 200 for ${asset}, got ${resp.status}`);
      const body = await resp.text();
      assert.ok(body.trim().length > 0, `${asset} must not be empty`);
    }

    await primarySession.start();
    await primarySession.navigate(`${srv.baseUrl}/login/index.html`);
    await primarySession.setViewport(1280, 800);

    const tokenAudit = await primarySession.evalJson(`(() => {
      const rootCs = getComputedStyle(document.documentElement);
      const bodyCs = getComputedStyle(document.body);
      const vars = {
        bgBase: rootCs.getPropertyValue("--bg-base").trim().toLowerCase(),
        neuSurface: rootCs.getPropertyValue("--neu-surface").trim().toLowerCase(),
        shadowDark: rootCs.getPropertyValue("--shadow-dark").trim().toLowerCase(),
        shadowLight: rootCs.getPropertyValue("--shadow-light").trim().toLowerCase(),
        textDark: rootCs.getPropertyValue("--text-dark").trim().toLowerCase(),
        textMuted: rootCs.getPropertyValue("--text-muted").trim().toLowerCase(),
        accentBlue: rootCs.getPropertyValue("--accent-blue").trim().toLowerCase(),
        animDuration: rootCs.getPropertyValue("--anim-duration").trim().toLowerCase(),
        animEase: rootCs.getPropertyValue("--anim-ease").trim().toLowerCase()
      };
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--bg-base)";
      probe.style.color = "var(--accent-blue)";
      probe.style.borderTopColor = "var(--text-dark)";
      probe.style.borderBottomColor = "var(--text-muted)";
      document.body.appendChild(probe);
      const probeCs = getComputedStyle(probe);
      const resolvedColors = {
        bg: probeCs.backgroundColor,
        accent: probeCs.color,
        textDark: probeCs.borderTopColor,
        textMuted: probeCs.borderBottomColor
      };
      probe.remove();

      return {
        lang: document.documentElement.lang,
        title: document.title,
        bodyText: document.body.textContent,
        fontFamily: bodyCs.fontFamily,
        bodyBg: bodyCs.backgroundColor,
        vars,
        resolvedColors
      };
    })()`);

    assert.equal(tokenAudit.lang, "id", "HTML lang attribute must be 'id'");
    for (const expectedText of [
      "VEXTEX",
      "Masuk ke VEXTEX",
      "Buat Akun VEXTEX",
      "MASUK",
      "DAFTAR",
      "Lupa kata sandi?",
      "Halo, Teman!",
      "Selamat Datang Kembali!"
    ]) {
      assert.ok(
        tokenAudit.bodyText.includes(expectedText),
        `UI must contain Bahasa Indonesia text: "${expectedText}"`
      );
    }

    assert.equal(tokenAudit.vars.bgBase, "#ecf0f3");
    assert.equal(tokenAudit.vars.neuSurface, "#ecf0f3");
    assert.equal(tokenAudit.vars.shadowDark, "#d1d9e6");
    assert.equal(tokenAudit.vars.shadowLight, "#ffffff");
    assert.equal(tokenAudit.vars.textDark, "#181818");
    assert.equal(tokenAudit.vars.textMuted, "#6c7a89");
    assert.equal(tokenAudit.vars.accentBlue, "#4b70e2");
    assert.equal(tokenAudit.resolvedColors.bg, "rgb(236, 240, 243)");
    assert.equal(tokenAudit.resolvedColors.accent, "rgb(75, 112, 226)");
    assert.equal(tokenAudit.resolvedColors.textDark, "rgb(24, 24, 24)");
    assert.equal(tokenAudit.resolvedColors.textMuted, "rgb(108, 122, 137)");
    assert.ok(
      tokenAudit.fontFamily.toLowerCase().includes("montserrat"),
      `Computed fontFamily must include Montserrat, got: ${tokenAudit.fontFamily}`
    );
    recordPass("1. File serving, VEXTEX Bahasa Indonesia copy, tokens & typography");

    // -----------------------------------------------------------------------
    // 2. Desktop (1280x800) Geometry, Circles & 3-Row Switch Alignment
    // -----------------------------------------------------------------------
    const desktopLogin = await primarySession.evalJson(`(() => {
      const main = document.querySelector(".main");
      const sw = document.querySelector(".switch");
      const a = document.querySelector(".a-container");
      const b = document.querySelector(".b-container");
      const c1 = document.querySelector("#switch-c1");
      const c1Title = c1.querySelector(".switch__title");
      const c1Desc = c1.querySelector(".switch__description");
      const c1Btn = c1.querySelector(".switch-btn");
      const circle1 = document.querySelector(".switch__circle:not(.switch__circle--t)");
      const circle2 = document.querySelector(".switch__circle--t");

      const mainRect = main.getBoundingClientRect();
      const swRect = sw.getBoundingClientRect();
      const aRect = a.getBoundingClientRect();
      const bCs = getComputedStyle(b);
      const aCs = getComputedStyle(a);

      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        main: { width: mainRect.width, height: mainRect.height, left: mainRect.left, top: mainRect.top },
        sw: { left: swRect.left - mainRect.left, width: swRect.width, height: swRect.height },
        a: {
          left: aRect.left - mainRect.left,
          width: aRect.width,
          opacity: aCs.opacity,
          visibility: aCs.visibility
        },
        b: { opacity: bCs.opacity, visibility: bCs.visibility },
        circle1: {
          width: circle1.getBoundingClientRect().width,
          height: circle1.getBoundingClientRect().height,
          leftInSwitch: circle1.getBoundingClientRect().left - swRect.left
        },
        circle2: {
          width: circle2.getBoundingClientRect().width,
          height: circle2.getBoundingClientRect().height,
          leftInSwitch: circle2.getBoundingClientRect().left - swRect.left
        },
        c1: {
          titleBottom: c1Title.getBoundingClientRect().bottom - mainRect.top,
          descTop: c1Desc.getBoundingClientRect().top - mainRect.top,
          btnTop: c1Btn.getBoundingClientRect().top - mainRect.top,
          btnBottom: c1Btn.getBoundingClientRect().bottom - mainRect.top
        }
      };
    })()`);

    assert.ok(
      desktopLogin.scrollWidth <= desktopLogin.innerWidth,
      `Desktop horizontal overflow: scrollWidth=${desktopLogin.scrollWidth} > innerWidth=${desktopLogin.innerWidth}`
    );
    approxEqual(desktopLogin.main.width, 1000, 1, ".main width");
    approxEqual(desktopLogin.main.height, 600, 1, ".main height");
    approxEqual(desktopLogin.sw.left, 0, 1, "Login .switch left");
    approxEqual(desktopLogin.sw.width, 400, 1, ".switch width");
    approxEqual(desktopLogin.a.left, 400, 1, "Login .a-container left");
    approxEqual(desktopLogin.a.width, 600, 1, ".a-container width");
    assert.equal(desktopLogin.a.opacity, "1");
    assert.equal(desktopLogin.a.visibility, "visible");
    assert.equal(desktopLogin.b.opacity, "0");
    assert.equal(desktopLogin.b.visibility, "hidden");
    approxEqual(desktopLogin.circle1.width, 500, 1, ".switch__circle width");
    approxEqual(desktopLogin.circle1.height, 500, 1, ".switch__circle height");
    approxEqual(desktopLogin.circle2.width, 300, 1, ".switch__circle--t width");
    approxEqual(desktopLogin.circle2.height, 300, 1, ".switch__circle--t height");

    await switchAndWait(primarySession, "#switch-c1 .switch-btn");

    const desktopRegister = await primarySession.evalJson(`(() => {
      const main = document.querySelector(".main");
      const sw = document.querySelector(".switch");
      const a = document.querySelector(".a-container");
      const b = document.querySelector(".b-container");
      const c2 = document.querySelector("#switch-c2");
      const c2Title = c2.querySelector(".switch__title");
      const c2Desc = c2.querySelector(".switch__description");
      const c2Btn = c2.querySelector(".switch-btn");
      const circle1 = document.querySelector(".switch__circle:not(.switch__circle--t)");
      const circle2 = document.querySelector(".switch__circle--t");

      const mainRect = main.getBoundingClientRect();
      const swRect = sw.getBoundingClientRect();
      const bRect = b.getBoundingClientRect();
      const aCs = getComputedStyle(a);
      const bCs = getComputedStyle(b);

      return {
        sw: { left: swRect.left - mainRect.left, width: swRect.width },
        a: { opacity: aCs.opacity, visibility: aCs.visibility },
        b: {
          left: bRect.left - mainRect.left,
          width: bRect.width,
          opacity: bCs.opacity,
          visibility: bCs.visibility
        },
        circle1LeftInSwitch: circle1.getBoundingClientRect().left - swRect.left,
        circle2LeftInSwitch: circle2.getBoundingClientRect().left - swRect.left,
        c2: {
          titleBottom: c2Title.getBoundingClientRect().bottom - mainRect.top,
          descTop: c2Desc.getBoundingClientRect().top - mainRect.top,
          btnTop: c2Btn.getBoundingClientRect().top - mainRect.top,
          btnBottom: c2Btn.getBoundingClientRect().bottom - mainRect.top
        }
      };
    })()`);

    approxEqual(desktopRegister.sw.left, 600, 1, "Register .switch left");
    approxEqual(desktopRegister.b.left, 0, 1, "Register .b-container left");
    approxEqual(desktopRegister.b.width, 600, 1, "Register .b-container width");
    assert.equal(desktopRegister.b.opacity, "1");
    assert.equal(desktopRegister.b.visibility, "visible");
    assert.equal(desktopRegister.a.opacity, "0");
    assert.equal(desktopRegister.a.visibility, "hidden");
    assert.ok(
      Math.abs(desktopRegister.circle1LeftInSwitch - desktopLogin.circle1.leftInSwitch) > 50,
      ".switch__circle left must shift across modes"
    );
    assert.ok(
      Math.abs(desktopRegister.circle2LeftInSwitch - desktopLogin.circle2.leftInSwitch) > 50,
      ".switch__circle--t left must shift across modes"
    );
    approxEqual(
      desktopLogin.c1.titleBottom,
      desktopRegister.c2.titleBottom,
      1,
      ".switch__title bottom row alignment"
    );
    approxEqual(
      desktopLogin.c1.descTop,
      desktopRegister.c2.descTop,
      1,
      ".switch__description top row alignment"
    );
    approxEqual(
      desktopLogin.c1.btnTop,
      desktopRegister.c2.btnTop,
      1,
      ".switch-btn top row alignment"
    );
    approxEqual(
      desktopLogin.c1.btnBottom,
      desktopRegister.c2.btnBottom,
      1,
      ".switch-btn bottom row alignment"
    );

    await switchAndWait(primarySession, "#switch-c2 .switch-btn");
    recordPass("2. Desktop (1280x800) geometry, circles, and 3-row switch alignment");

    // -----------------------------------------------------------------------
    // 3. Tablet Scale (900x768)
    // -----------------------------------------------------------------------
    await primarySession.setViewport(900, 768);
    const tabletAudit = await primarySession.evalJson(`(() => {
      const main = document.querySelector(".main");
      const cs = getComputedStyle(main);
      const rect = main.getBoundingClientRect();
      return {
        transform: cs.transform,
        rectWidth: rect.width,
        rectHeight: rect.height,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    })()`);

    const matrixMatch = tabletAudit.transform.match(/^matrix\(([^)]+)\)$/);
    assert.ok(matrixMatch, `Expected matrix(...) transform at 900x768, got: ${tabletAudit.transform}`);
    const matrixVals = matrixMatch[1].split(",").map((n) => Number.parseFloat(n.trim()));
    approxEqual(matrixVals[0], 0.74, 0.005, "Tablet transform scaleX");
    approxEqual(matrixVals[3], 0.74, 0.005, "Tablet transform scaleY");
    approxEqual(tabletAudit.rectWidth, 740, 2, "Tablet scaled .main width");
    approxEqual(tabletAudit.rectHeight, 444, 2, "Tablet scaled .main height");
    assert.ok(
      tabletAudit.scrollWidth <= tabletAudit.innerWidth,
      `Tablet horizontal overflow: scrollWidth=${tabletAudit.scrollWidth} > innerWidth=${tabletAudit.innerWidth}`
    );
    recordPass("3. Tablet (900x768) scale(0.74) and zero horizontal overflow");

    // -----------------------------------------------------------------------
    // 4. Mobile (390x844) & Extra-Small Mobile (360x740)
    // -----------------------------------------------------------------------
    await primarySession.setViewport(390, 844);
    const mobileBefore = await primarySession.evalJson(`(() => {
      const main = document.querySelector(".main");
      const sw = document.querySelector(".switch");
      const a = document.querySelector(".a-container");
      const circle1 = document.querySelector(".switch__circle:not(.switch__circle--t)");
      const circle2 = document.querySelector(".switch__circle--t");
      const mainCs = getComputedStyle(main);
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        mainDisplay: mainCs.display,
        mainMaxWidth: mainCs.maxWidth,
        mainWidth: main.getBoundingClientRect().width,
        swRect: sw.getBoundingClientRect().toJSON(),
        aRect: a.getBoundingClientRect().toJSON(),
        circle1: {
          width: circle1.getBoundingClientRect().width,
          height: circle1.getBoundingClientRect().height,
          left: circle1.getBoundingClientRect().left
        },
        circle2: {
          width: circle2.getBoundingClientRect().width,
          height: circle2.getBoundingClientRect().height,
          left: circle2.getBoundingClientRect().left
        }
      };
    })()`);

    assert.ok(mobileBefore.scrollWidth <= mobileBefore.innerWidth, "Mobile 390px overflow");
    assert.equal(mobileBefore.mainDisplay, "grid", "Mobile .main must use vertical CSS grid");
    assert.equal(mobileBefore.mainMaxWidth, "440px", "Mobile .main max-width must be 440px");
    assert.ok(mobileBefore.mainWidth <= 440, `Mobile .main width=${mobileBefore.mainWidth} > 440`);
    assert.ok(
      mobileBefore.swRect.bottom <= mobileBefore.aRect.top + 1,
      `Mobile .switch (bottom=${mobileBefore.swRect.bottom}) must sit above .a-container (top=${mobileBefore.aRect.top})`
    );
    approxEqual(mobileBefore.circle1.width, 240, 1, "Mobile .switch__circle width");
    approxEqual(mobileBefore.circle1.height, 240, 1, "Mobile .switch__circle height");
    approxEqual(mobileBefore.circle2.width, 165, 1, "Mobile .switch__circle--t width");
    approxEqual(mobileBefore.circle2.height, 165, 1, "Mobile .switch__circle--t height");

    const mobileMidSwitch = await primarySession.evalJson(`(() => {
      document.querySelector("#switch-c1 .switch-btn").click();
      const sw = document.querySelector(".switch");
      const swCs = getComputedStyle(sw);
      return {
        hasIsGx: sw.classList.contains("is-gx"),
        animationName: swCs.animationName,
        swLeftDuring: sw.getBoundingClientRect().left
      };
    })()`);

    assert.ok(
      !mobileMidSwitch.hasIsGx && mobileMidSwitch.animationName === "none",
      `Mobile switch must NOT trigger .is-gx (hasIsGx=${mobileMidSwitch.hasIsGx}, animationName=${mobileMidSwitch.animationName})`
    );
    approxEqual(mobileMidSwitch.swLeftDuring, mobileBefore.swRect.left, 1, "Mobile .switch left unchanged during switch");

    await primarySession.waitFor(
      `!document.querySelector(".main").classList.contains("is-switching")`,
      3000,
      25,
      "mobile switch unlock"
    );

    const mobileAfter = await primarySession.evalJson(`(() => {
      const sw = document.querySelector(".switch");
      const b = document.querySelector(".b-container");
      const circle1 = document.querySelector(".switch__circle:not(.switch__circle--t)");
      const circle2 = document.querySelector(".switch__circle--t");
      return {
        swLeft: sw.getBoundingClientRect().left,
        swBottom: sw.getBoundingClientRect().bottom,
        bTop: b.getBoundingClientRect().top,
        bOpacity: getComputedStyle(b).opacity,
        circle1Left: circle1.getBoundingClientRect().left,
        circle2Left: circle2.getBoundingClientRect().left
      };
    })()`);
    approxEqual(mobileAfter.swLeft, mobileBefore.swRect.left, 1, "Mobile .switch left after switch");
    assert.equal(mobileAfter.bOpacity, "1", "Mobile .b-container must be visible after switch");
    assert.ok(mobileAfter.swBottom <= mobileAfter.bTop + 1, "Mobile .switch must stay above .b-container");
    assert.ok(
      Math.abs(mobileAfter.circle1Left - mobileBefore.circle1.left) > 20,
      "Mobile .switch__circle must shift smoothly"
    );
    assert.ok(
      Math.abs(mobileAfter.circle2Left - mobileBefore.circle2.left) > 20,
      "Mobile .switch__circle--t must shift smoothly"
    );

    await switchAndWait(primarySession, "#switch-c2 .switch-btn");

    // Extra-small mobile 360x740
    await primarySession.setViewport(360, 740);
    const xsAudit = await primarySession.evalJson(`(() => {
      const c1 = document.querySelector("#switch-c1");
      const title = c1.querySelector(".switch__title");
      const desc = c1.querySelector(".switch__description");
      const btn = c1.querySelector(".switch-btn");
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        gridRows: getComputedStyle(c1).gridTemplateRows,
        titleFontSize: getComputedStyle(title).fontSize,
        descFontSize: getComputedStyle(desc).fontSize,
        btnHeight: btn.getBoundingClientRect().height,
        clipping: {
          titleW: title.scrollWidth <= title.clientWidth + 1,
          descW: desc.scrollWidth <= desc.clientWidth + 1,
          descH: desc.scrollHeight <= desc.clientHeight + 1,
          btnW: btn.scrollWidth <= btn.clientWidth + 1
        }
      };
    })()`);

    assert.ok(xsAudit.scrollWidth <= xsAudit.innerWidth, "360px viewport must not overflow horizontally");
    assert.equal(xsAudit.titleFontSize, "21px", "360px switch title font-size must be 21px");
    assert.equal(xsAudit.descFontSize, "12.5px", "360px switch description font-size must be 12.5px");
    assert.equal(xsAudit.gridRows, "68px 88px 46px", "360px switch grid rows must be 68px 88px 46px");
    assert.ok(xsAudit.clipping.titleW, "360px switch title clipped horizontally");
    assert.ok(xsAudit.clipping.descW && xsAudit.clipping.descH, "360px switch description clipped");
    assert.ok(xsAudit.clipping.btnW, "360px switch button clipped");

    // Verify Forgot Password modal buttons do not overflow 360px viewport
    await primarySession.evalJson(`(() => {
      document.getElementById("forgot-password-btn").click();
      return true;
    })()`);
    const xsModalAudit = await primarySession.evalJson(`(() => {
      const modal = document.getElementById("forgot-modal");
      const card = modal.querySelector(".auth-modal__card");
      const btns = Array.from(modal.querySelectorAll("button")).map((b) => {
        const r = b.getBoundingClientRect();
        return {
          id: b.id,
          left: r.left,
          right: r.right,
          scrollW: b.scrollWidth,
          clientW: b.clientWidth
        };
      });
      return {
        hidden: modal.hidden,
        cardRect: card.getBoundingClientRect().toJSON(),
        cardNoOverflow: card.scrollWidth <= card.clientWidth + 1,
        innerWidth: window.innerWidth,
        btns
      };
    })()`);
    assert.equal(xsModalAudit.hidden, false, "Modal should open at 360px");
    assert.ok(xsModalAudit.cardNoOverflow, "Modal card overflows at 360px");
    assert.ok(
      xsModalAudit.cardRect.left >= 0 && xsModalAudit.cardRect.right <= xsModalAudit.innerWidth + 0.5,
      "Modal card exceeds 360px viewport"
    );
    for (const btn of xsModalAudit.btns) {
      assert.ok(
        btn.left >= 0 && btn.right <= xsModalAudit.innerWidth + 0.5 && btn.scrollW <= btn.clientW + 1,
        `Modal button ${btn.id} overflows 360px viewport: ${JSON.stringify(btn)}`
      );
    }
    await primarySession.evalJson(`(() => {
      document.getElementById("forgot-modal-close").click();
      return true;
    })()`);
    recordPass("4. Mobile (390x844) vertical grid & Extra-Small (360x740) layout + modal fit");

    // -----------------------------------------------------------------------
    // 5. Animation Lock, Timing & getComputedStyle Fallback
    // -----------------------------------------------------------------------
    await primarySession.setViewport(1280, 800);
    const lockCheck = await primarySession.evalJson(`(() => {
      const btn = document.querySelector("#switch-c1 .switch-btn");
      const t0 = performance.now();
      btn.click();

      const sw = document.querySelector(".switch");
      const main = document.querySelector(".main");
      const swCs = getComputedStyle(sw);
      const btns = Array.from(document.querySelectorAll(".switch-btn"));

      // Attempt rapid second click & programmatic switchMode while locked
      document.querySelector("#switch-c2 .switch-btn").click();
      if (window.VextexAuth && typeof window.VextexAuth.switchMode === "function") {
        window.VextexAuth.switchMode();
      }

      return {
        t0,
        allDisabled: btns.every((b) => b.disabled === true),
        allAriaDisabled: btns.every((b) => b.getAttribute("aria-disabled") === "true"),
        hasIsSwitching: main.classList.contains("is-switching"),
        hasIsGx: sw.classList.contains("is-gx"),
        transitionDuration: swCs.transitionDuration,
        transitionTimingFunction: swCs.transitionTimingFunction,
        animationName: swCs.animationName,
        modeImmediatelyAfterRapidClicks: window.VextexAuth?.getMode?.()
      };
    })()`);

    assert.equal(lockCheck.allDisabled, true, ".switch-btn must have disabled === true during animation");
    assert.equal(lockCheck.allAriaDisabled, true, ".switch-btn must have aria-disabled === 'true' during animation");
    assert.equal(lockCheck.hasIsSwitching, true, ".main must have .is-switching during animation");
    assert.equal(lockCheck.hasIsGx, true, ".switch must have .is-gx during desktop animation");
    assert.equal(lockCheck.transitionDuration, "1.25s", ".switch transitionDuration must be 1.25s");
    assert.equal(
      lockCheck.transitionTimingFunction,
      "cubic-bezier(0.65, 0, 0.35, 1)",
      ".switch timing function must match cubic-bezier(0.65, 0, 0.35, 1)"
    );
    assert.equal(lockCheck.animationName, "is-gx", ".switch animationName must be is-gx on desktop");
    assert.equal(
      lockCheck.modeImmediatelyAfterRapidClicks,
      "register",
      "Rapid second click must be ignored while animation lock is active"
    );

    const unlockElapsed = await primarySession.waitFor(
      `!document.querySelector(".main").classList.contains("is-switching") &&
       !document.querySelector(".switch").classList.contains("is-gx") &&
       Array.from(document.querySelectorAll(".switch-btn")).every((b) => !b.disabled && b.getAttribute("aria-disabled") === "false")`,
      2000,
      20,
      "animation lock release"
    );
    assert.ok(
      unlockElapsed >= 950,
      `Animation unlocked prematurely in ${unlockElapsed}ms (must wait for 1250ms left/is-gx)`
    );
    assert.ok(
      unlockElapsed <= 1450,
      `Animation unlock took ${unlockElapsed}ms (> maxDuration + 200ms = 1450ms)`
    );

    await switchAndWait(primarySession, "#switch-c2 .switch-btn");
    recordPass("5. Animation lock, rapid-click guard, timing curve, and unlock <= maxDuration + 200ms");

    // -----------------------------------------------------------------------
    // 6. Password Eye Toggle
    // -----------------------------------------------------------------------
    const pwToggle1 = await primarySession.evalJson(`(() => {
      const input = document.getElementById("login-password");
      const btn = document.querySelector('#a-form .form__toggle-pw[data-toggle-password="login-password"]');
      const initial = {
        type: input.type,
        ariaPressed: btn.getAttribute("aria-pressed"),
        ariaLabel: btn.getAttribute("aria-label")
      };
      btn.click();
      const shown = {
        type: input.type,
        ariaPressed: btn.getAttribute("aria-pressed"),
        ariaLabel: btn.getAttribute("aria-label"),
        focusedInput: document.activeElement === input
      };
      btn.click();
      const hiddenAgain = {
        type: input.type,
        ariaPressed: btn.getAttribute("aria-pressed"),
        ariaLabel: btn.getAttribute("aria-label"),
        focusedInput: document.activeElement === input
      };
      return { initial, shown, hiddenAgain };
    })()`);

    assert.equal(pwToggle1.initial.type, "password");
    assert.equal(pwToggle1.initial.ariaPressed, "false");
    assert.equal(pwToggle1.shown.type, "text");
    assert.equal(pwToggle1.shown.ariaPressed, "true");
    assert.notEqual(pwToggle1.shown.ariaLabel, pwToggle1.initial.ariaLabel);
    assert.equal(pwToggle1.shown.focusedInput, true, "Eye toggle must refocus password input when showing");
    assert.equal(pwToggle1.hiddenAgain.type, "password");
    assert.equal(pwToggle1.hiddenAgain.ariaPressed, "false");
    assert.equal(pwToggle1.hiddenAgain.focusedInput, true, "Eye toggle must refocus password input when hiding");
    recordPass("6. Password eye toggle (type, aria-pressed, aria-label, refocus)");

    // -----------------------------------------------------------------------
    // 7. Forgot Password Modal (.auth-modal) + Focus Trap + Restoration
    // -----------------------------------------------------------------------
    await primarySession.evalJson(`(() => {
      const trigger = document.getElementById("forgot-password-btn");
      trigger.focus();
      trigger.click();
      return true;
    })()`);

    const modalOpened = await primarySession.evalJson(`(() => {
      const modal = document.getElementById("forgot-modal");
      return {
        hidden: modal.hidden,
        ariaHidden: modal.getAttribute("aria-hidden"),
        activeId: document.activeElement?.id || null
      };
    })()`);
    assert.equal(modalOpened.hidden, false);
    assert.equal(modalOpened.ariaHidden, "false");
    assert.equal(modalOpened.activeId, "forgot-email", "Opening modal must focus #forgot-email");

    // Focus trap: Shift+Tab from first focusable wraps to last; Tab from last wraps to first
    await primarySession.evalJson(`(() => {
      document.getElementById("forgot-modal-close").focus();
      return true;
    })()`);
    await primarySession.pressShiftTab();
    const afterShiftTab = await primarySession.evalJson(`({
      activeId: document.activeElement?.id || null,
      insideModal: document.getElementById("forgot-modal").contains(document.activeElement)
    })`);
    assert.equal(afterShiftTab.insideModal, true, "Shift+Tab must stay trapped inside modal");
    assert.equal(afterShiftTab.activeId, "forgot-submit", "Shift+Tab from first modal control must wrap to last");

    await primarySession.pressKey(KEY.TAB);
    const afterTab = await primarySession.evalJson(`({
      activeId: document.activeElement?.id || null,
      insideModal: document.getElementById("forgot-modal").contains(document.activeElement)
    })`);
    assert.equal(afterTab.insideModal, true, "Tab must stay trapped inside modal");
    assert.equal(afterTab.activeId, "forgot-modal-close", "Tab from last modal control must wrap to first");

    // Close via Escape
    await primarySession.pressKey(KEY.ESCAPE);
    const afterEscape = await primarySession.evalJson(`({
      hidden: document.getElementById("forgot-modal").hidden,
      ariaHidden: document.getElementById("forgot-modal").getAttribute("aria-hidden"),
      activeId: document.activeElement?.id || null
    })`);
    assert.equal(afterEscape.hidden, true, "Escape key must close modal");
    assert.equal(afterEscape.ariaHidden, "true");
    assert.equal(afterEscape.activeId, "forgot-password-btn", "Escape close must restore focus to trigger");

    // Reopen & close via backdrop click
    await primarySession.evalJson(`(() => {
      const trigger = document.getElementById("forgot-password-btn");
      trigger.focus();
      trigger.click();
      return true;
    })()`);
    await primarySession.clickAt(10, 10);
    const afterBackdrop = await primarySession.evalJson(`({
      hidden: document.getElementById("forgot-modal").hidden,
      activeId: document.activeElement?.id || null
    })`);
    assert.equal(afterBackdrop.hidden, true, "Backdrop click must close modal");
    assert.equal(afterBackdrop.activeId, "forgot-password-btn", "Backdrop close must restore focus to trigger");

    // Reopen & close via Tutup button (#forgot-modal-cancel)
    await primarySession.evalJson(`(() => {
      const trigger = document.getElementById("forgot-password-btn");
      trigger.focus();
      trigger.click();
      return true;
    })()`);
    await primarySession.evalJson(`(() => {
      document.getElementById("forgot-modal-cancel").click();
      return true;
    })()`);
    const afterCancelBtn = await primarySession.evalJson(`({
      hidden: document.getElementById("forgot-modal").hidden,
      activeId: document.activeElement?.id || null
    })`);
    assert.equal(afterCancelBtn.hidden, true, "Tutup button must close modal");
    assert.equal(afterCancelBtn.activeId, "forgot-password-btn", "Tutup close must restore focus to trigger");
    recordPass("7. Forgot Password modal open, focus trap, Escape/backdrop/Tutup close & focus restore");

    // -----------------------------------------------------------------------
    // 8. Accessibility (aria-hidden, tabIndex sync + prefers-reduced-motion)
    // -----------------------------------------------------------------------
    const a11yLogin = await primarySession.evalJson(`(() => {
      const readPanel = (sel) => {
        const el = document.querySelector(sel);
        const controls = Array.from(el.querySelectorAll("input, button, a, select, textarea"));
        return {
          ariaHidden: el.getAttribute("aria-hidden"),
          tabIndexes: controls.map((c) => c.tabIndex)
        };
      };
      return {
        a: readPanel("#a-container"),
        b: readPanel("#b-container"),
        c1: readPanel("#switch-c1"),
        c2: readPanel("#switch-c2")
      };
    })()`);

    assert.equal(a11yLogin.a.ariaHidden, "false");
    assert.ok(a11yLogin.a.tabIndexes.every((t) => t === 0), "Login #a-container controls must have tabIndex 0");
    assert.equal(a11yLogin.b.ariaHidden, "true");
    assert.ok(a11yLogin.b.tabIndexes.every((t) => t === -1), "Login #b-container controls must have tabIndex -1");
    assert.equal(a11yLogin.c1.ariaHidden, "false");
    assert.ok(a11yLogin.c1.tabIndexes.every((t) => t === 0), "Login #switch-c1 controls must have tabIndex 0");
    assert.equal(a11yLogin.c2.ariaHidden, "true");
    assert.ok(a11yLogin.c2.tabIndexes.every((t) => t === -1), "Login #switch-c2 controls must have tabIndex -1");

    await switchAndWait(primarySession, "#switch-c1 .switch-btn");

    const a11yRegister = await primarySession.evalJson(`(() => {
      const readPanel = (sel) => {
        const el = document.querySelector(sel);
        const controls = Array.from(el.querySelectorAll("input, button, a, select, textarea"));
        return {
          ariaHidden: el.getAttribute("aria-hidden"),
          tabIndexes: controls.map((c) => c.tabIndex)
        };
      };
      return {
        a: readPanel("#a-container"),
        b: readPanel("#b-container"),
        c1: readPanel("#switch-c1"),
        c2: readPanel("#switch-c2")
      };
    })()`);

    assert.equal(a11yRegister.a.ariaHidden, "true");
    assert.ok(a11yRegister.a.tabIndexes.every((t) => t === -1), "Register #a-container controls must have tabIndex -1");
    assert.equal(a11yRegister.b.ariaHidden, "false");
    assert.ok(a11yRegister.b.tabIndexes.every((t) => t === 0), "Register #b-container controls must have tabIndex 0");
    assert.equal(a11yRegister.c1.ariaHidden, "true");
    assert.ok(a11yRegister.c1.tabIndexes.every((t) => t === -1), "Register #switch-c1 controls must have tabIndex -1");
    assert.equal(a11yRegister.c2.ariaHidden, "false");
    assert.ok(a11yRegister.c2.tabIndexes.every((t) => t === 0), "Register #switch-c2 controls must have tabIndex 0");

    // Second headless Firefox profile with ui.prefersReducedMotion = 1
    await reducedMotionSession.start();
    await reducedMotionSession.navigate(`${srv.baseUrl}/login/index.html`);
    await reducedMotionSession.setViewport(1280, 800);

    const rmCheck = await reducedMotionSession.evalJson(`(() => {
      const matches = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.querySelector("#switch-c1 .switch-btn").click();
      const sw = document.querySelector(".switch");
      const els = [
        sw,
        document.querySelector(".switch__circle"),
        document.querySelector(".a-container"),
        document.querySelector(".b-container"),
        document.querySelector("#switch-c1"),
        document.querySelector("#switch-c2")
      ];
      const durations = els.map((el) => {
        const d = getComputedStyle(el).transitionDuration;
        return d.split(",").map((part) => {
          const s = part.trim();
          if (s.endsWith("ms")) return Number.parseFloat(s) / 1000;
          if (s.endsWith("s")) return Number.parseFloat(s);
          return 0;
        });
      }).flat();
      return {
        matches,
        swAnimationName: getComputedStyle(sw).animationName,
        maxTransitionSec: Math.max(...durations)
      };
    })()`);

    assert.equal(rmCheck.matches, true, "Reduced motion profile must match prefers-reduced-motion: reduce");
    assert.equal(rmCheck.swAnimationName, "none", "Reduced motion must disable .is-gx animation");
    assert.ok(
      rmCheck.maxTransitionSec <= 0.001,
      `Reduced motion transition duration must be <= 0.001s (0.01ms), got ${rmCheck.maxTransitionSec}s`
    );

    const rmUnlockMs = await reducedMotionSession.waitFor(
      `!document.querySelector(".main").classList.contains("is-switching") &&
       Array.from(document.querySelectorAll(".switch-btn")).every((b) => !b.disabled) &&
       window.VextexAuth?.getMode?.() === "register"`,
      500,
      15,
      "reduced-motion switch unlock"
    );
    assert.ok(rmUnlockMs <= 400, `Reduced motion switch unlock took too long: ${rmUnlockMs}ms`);
    await reducedMotionSession.close();
    recordPass("8. Accessibility (aria-hidden, tabIndex sync, prefers-reduced-motion)");

    // -----------------------------------------------------------------------
    // 9. Endpoint Config, Inline Feedback, OAuth Info & Register Retention
    // -----------------------------------------------------------------------
    // Primary session is currently in Register mode from Check 8. Switch back to Login first.
    await switchAndWait(primarySession, "#switch-c2 .switch-btn");

    // 9a. Empty Login submit -> inline error
    await primarySession.evalJson(`(() => {
      document.getElementById("login-email").value = "";
      document.getElementById("login-password").value = "";
      document.getElementById("login-submit").click();
      return true;
    })()`);
    const loginErr = await primarySession.evalJson(`(() => {
      const fb = document.getElementById("login-feedback");
      return { state: fb.getAttribute("data-state"), text: fb.textContent.trim() };
    })()`);
    assert.equal(loginErr.state, "error");
    assert.ok(loginErr.text.length > 0, "Empty Login submit must produce inline error message");

    // 9b. Unconfigured OAuth click -> inline info
    await primarySession.evalJson(`(() => {
      document.querySelector('#a-form .form__icon[data-oauth-provider="google"]').click();
      return true;
    })()`);
    const oauthInfo = await primarySession.evalJson(`(() => {
      const fb = document.getElementById("login-feedback");
      return {
        state: fb.getAttribute("data-state"),
        text: fb.textContent.trim(),
        mode: window.VextexAuth?.getMode?.()
      };
    })()`);
    assert.equal(oauthInfo.state, "info");
    assert.ok(oauthInfo.text.length > 0, "Unconfigured OAuth must produce inline info feedback");
    assert.equal(oauthInfo.mode, "login");

    // 9c. Switch to Register, submit invalid Register -> error AND Register panel retained
    await switchAndWait(primarySession, "#switch-c1 .switch-btn");
    await primarySession.evalJson(`(() => {
      document.getElementById("register-name").value = "A";
      document.getElementById("register-email").value = "bukan-email";
      document.getElementById("register-password").value = "123";
      document.getElementById("register-submit").click();
      return true;
    })()`);
    const regValidation = await primarySession.evalJson(`(() => {
      const fb = document.getElementById("register-feedback");
      const b = document.getElementById("b-container");
      const a = document.getElementById("a-container");
      const sw = document.getElementById("switch-cnt");
      return {
        state: fb.getAttribute("data-state"),
        text: fb.textContent.trim(),
        mode: window.VextexAuth?.getMode?.(),
        bAriaHidden: b.getAttribute("aria-hidden"),
        bClasses: Array.from(b.classList),
        aAriaHidden: a.getAttribute("aria-hidden"),
        swIsTxr: sw.classList.contains("is-txr")
      };
    })()`);
    assert.equal(regValidation.state, "error");
    assert.ok(regValidation.text.length > 0);
    assert.equal(regValidation.mode, "register", "Register validation failure must retain register mode");
    assert.equal(regValidation.bAriaHidden, "false");
    assert.ok(regValidation.bClasses.includes("is-txl") && regValidation.bClasses.includes("is-z200"));
    assert.equal(regValidation.aAriaHidden, "true");
    assert.equal(regValidation.swIsTxr, true);

    // 9d. Override window.VEXTEX_AUTH_CONFIG with mock local endpoints (disable redirect during sequential mock tests)
    await primarySession.evalJson(`(() => {
      window.VEXTEX_AUTH_CONFIG = {
        endpoints: {
          login: "/mock/login",
          register: "/mock/register",
          forgotPassword: "/mock/forgot"
        },
        redirectOnSuccess: ""
      };
      return window.VextexAuth.getConfig();
    })()`);

    // 9e. Submit valid Register -> mock 422 JSON error retains Register panel
    await primarySession.evalJson(`(() => {
      document.getElementById("register-name").value = "Budi Santoso";
      document.getElementById("register-email").value = "budi@vextex.id";
      document.getElementById("register-password").value = "rahasia123";
      document.getElementById("register-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `document.getElementById("register-feedback").getAttribute("data-state") === "error" &&
       document.getElementById("register-feedback").textContent.includes("Email sudah terdaftar")`,
      3000,
      25,
      "mock 422 register feedback"
    );
    const regMockState = await primarySession.evalJson(`(() => {
      const b = document.getElementById("b-container");
      const a = document.getElementById("a-container");
      const sw = document.getElementById("switch-cnt");
      return {
        mode: window.VextexAuth?.getMode?.(),
        bAriaHidden: b.getAttribute("aria-hidden"),
        bIsTxl: b.classList.contains("is-txl"),
        bIsZ200: b.classList.contains("is-z200"),
        aAriaHidden: a.getAttribute("aria-hidden"),
        swIsTxr: sw.classList.contains("is-txr")
      };
    })()`);
    assert.equal(regMockState.mode, "register", "422 backend error on Register must retain Register mode");
    assert.equal(regMockState.bAriaHidden, "false");
    assert.equal(regMockState.bIsTxl, true);
    assert.equal(regMockState.bIsZ200, true);
    assert.equal(regMockState.aAriaHidden, "true");
    assert.equal(regMockState.swIsTxr, true);

    // 9f. Switch to Login and submit valid Login -> mock 200 JSON success
    await switchAndWait(primarySession, "#switch-c2 .switch-btn");
    await primarySession.evalJson(`(() => {
      document.getElementById("login-email").value = "budi@vextex.id";
      document.getElementById("login-password").value = "rahasia123";
      document.getElementById("login-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `document.getElementById("login-feedback").getAttribute("data-state") === "success" &&
       document.getElementById("login-feedback").textContent.includes("Login berhasil")`,
      3000,
      25,
      "mock 200 login feedback"
    );

    // 9g. Forgot password mock 200 JSON + non-JSON 500 error fallback
    await primarySession.evalJson(`(() => {
      document.getElementById("forgot-password-btn").click();
      document.getElementById("forgot-email").value = "budi@vextex.id";
      document.getElementById("forgot-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `document.getElementById("forgot-feedback").getAttribute("data-state") === "success"`,
      3000,
      25,
      "mock 200 forgot password feedback"
    );

    await primarySession.evalJson(`(() => {
      window.VextexAuth.setConfig({ endpoints: { forgotPassword: "/mock/forgot-500" } });
      document.getElementById("forgot-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `document.getElementById("forgot-feedback").getAttribute("data-state") === "error" &&
       document.getElementById("forgot-feedback").textContent.includes("500")`,
      3000,
      25,
      "mock 500 non-JSON forgot password fallback"
    );
    await primarySession.evalJson(`(() => {
      document.getElementById("forgot-modal-close").click();
      return true;
    })()`);

    assert.ok(srv.mockRequests.some((r) => r.path === "/mock/register"), "Server must receive POST /mock/register");
    assert.ok(srv.mockRequests.some((r) => r.path === "/mock/login"), "Server must receive POST /mock/login");
    assert.ok(srv.mockRequests.some((r) => r.path === "/mock/forgot"), "Server must receive POST /mock/forgot");
    assert.ok(srv.mockRequests.some((r) => r.path === "/mock/forgot-500"), "Server must receive POST /mock/forgot-500");
    recordPass("9. Endpoint config, inline feedback, OAuth info, mock HTTP & Register retention");

    // -----------------------------------------------------------------------
    // 10. End-to-End Auth Guard, Local Register/Login, Settings Overlay & Logout
    // -----------------------------------------------------------------------
    // Clear any session stored by mock login in Check 9f
    await primarySession.evalJson(`(() => {
      localStorage.removeItem("vextex_auth_session_v1");
      localStorage.removeItem("vextex_auth_users_v1");
      localStorage.setItem("voxtex_welcomed_v1", "1");
      return true;
    })()`);

    // 10a. Unauthenticated visit to root (/) must redirect to /login/index.html
    await primarySession.navigate(`${srv.baseUrl}/`, { waitForAuth: false });
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/login/index.html") && Boolean(document.getElementById("a-form")) && Boolean(window.VextexAuth)`,
      3000,
      25,
      "unauthenticated redirect from / to /login/index.html"
    );

    // 10a-ii. Built-in testing account (tester@vextex.id / vextex123) works without prior registration
    await primarySession.evalJson(`(() => {
      document.getElementById("login-email").value = "tester@vextex.id";
      document.getElementById("login-password").value = "salah123";
      document.getElementById("login-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `document.getElementById("login-feedback").getAttribute("data-state") === "error"`,
      3000,
      25,
      "built-in test account wrong password error"
    );

    await primarySession.evalJson(`(() => {
      document.getElementById("login-password").value = "vextex123";
      document.getElementById("login-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/home/index.html") && Boolean(document.getElementById("settingsBtn")) && Boolean(window.VoxTexFeedback)`,
      3000,
      25,
      "built-in test account redirect to /home/index.html"
    );

    const testAccountUi = await primarySession.evalJson(`(() => {
      document.getElementById("settingsBtn").click();
      const info = {
        name: document.getElementById("accountName").textContent.trim(),
        email: document.getElementById("accountEmail").textContent.trim()
      };
      document.getElementById("logoutBtn").click();
      return info;
    })()`);
    assert.equal(testAccountUi.name, "Tester VEXTEX");
    assert.equal(testAccountUi.email, "tester@vextex.id");

    await primarySession.waitFor(
      `window.location.pathname.endsWith("/login/index.html") && Boolean(document.getElementById("a-form")) && Boolean(window.VextexAuth)`,
      3000,
      25,
      "logout from built-in test account back to /login/index.html"
    );

    // 10b. Register locally -> redirects to /home/index.html (beranda)
    await switchAndWait(primarySession, "#switch-c1 .switch-btn");
    await primarySession.evalJson(`(() => {
      document.getElementById("register-name").value = "Siti Rahma";
      document.getElementById("register-email").value = "siti@vextex.id";
      document.getElementById("register-password").value = "sandikuat99";
      document.getElementById("register-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/home/index.html") && Boolean(document.getElementById("settingsBtn")) && Boolean(window.VoxTexFeedback)`,
      3000,
      25,
      "post-register redirect to /home/index.html"
    );

    // 10c. Verify topbar has Pengaturan button (no #themeBtn) and Settings overlay works
    const homeHeader = await primarySession.evalJson(`(() => {
      return {
        hasThemeBtn: Boolean(document.getElementById("themeBtn")),
        hasSettingsBtn: Boolean(document.getElementById("settingsBtn")),
        settingsText: document.getElementById("settingsBtn")?.textContent?.trim() || "",
        hasHelpBtn: Boolean(document.getElementById("helpBtn"))
      };
    })()`);
    assert.equal(homeHeader.hasThemeBtn, false, "Old #themeBtn must be replaced by #settingsBtn");
    assert.equal(homeHeader.hasSettingsBtn, true, "Header must contain #settingsBtn");
    assert.ok(homeHeader.settingsText.includes("Pengaturan"), "Settings button must display 'Pengaturan'");
    assert.equal(homeHeader.hasHelpBtn, true, "Header must keep #helpBtn");

    await primarySession.evalJson(`(() => {
      document.getElementById("settingsBtn").click();
      return true;
    })()`);

    const settingsOpen = await primarySession.evalJson(`(() => {
      const modal = document.getElementById("settingsModal");
      return {
        isHidden: modal.classList.contains("hidden"),
        expanded: document.getElementById("settingsBtn").getAttribute("aria-expanded"),
        accountName: document.getElementById("accountName").textContent.trim(),
        accountEmail: document.getElementById("accountEmail").textContent.trim(),
        themeButtons: document.querySelectorAll(".theme-option").length,
        hasLogoutBtn: Boolean(document.getElementById("logoutBtn"))
      };
    })()`);
    assert.equal(settingsOpen.isHidden, false, "#settingsModal must open when #settingsBtn is clicked");
    assert.equal(settingsOpen.expanded, "true");
    assert.equal(settingsOpen.accountName, "Siti Rahma");
    assert.equal(settingsOpen.accountEmail, "siti@vextex.id");
    assert.equal(settingsOpen.themeButtons, 3, "Settings overlay must expose 3 theme options");
    assert.equal(settingsOpen.hasLogoutBtn, true, "Settings overlay must include Logout button");

    // 10d. Switch themes inside Settings overlay and confirm body + #themeSelect stay synced
    await primarySession.evalJson(`(() => {
      document.querySelector('.theme-option[data-theme-option="dark"]').click();
      return true;
    })()`);
    const darkThemeState = await primarySession.evalJson(`(() => ({
      bodyDark: document.body.classList.contains("dark"),
      bodyHigh: document.body.classList.contains("high"),
      selectVal: document.getElementById("themeSelect").value,
      darkPressed: document.querySelector('.theme-option[data-theme-option="dark"]').getAttribute("aria-pressed"),
      lightPressed: document.querySelector('.theme-option[data-theme-option="light"]').getAttribute("aria-pressed")
    }))()`);
    assert.equal(darkThemeState.bodyDark, true);
    assert.equal(darkThemeState.bodyHigh, false);
    assert.equal(darkThemeState.selectVal, "dark");
    assert.equal(darkThemeState.darkPressed, "true");
    assert.equal(darkThemeState.lightPressed, "false");

    // Close Settings via Escape & verify focus restored to #settingsBtn
    await primarySession.pressKey(KEY.ESCAPE);
    const settingsClosed = await primarySession.evalJson(`(() => ({
      isHidden: document.getElementById("settingsModal").classList.contains("hidden"),
      activeId: document.activeElement?.id || null
    }))()`);
    assert.equal(settingsClosed.isHidden, true, "Escape must close #settingsModal");
    assert.equal(settingsClosed.activeId, "settingsBtn", "Closing #settingsModal must restore focus to #settingsBtn");

    // Reopen, test High-Contrast theme + backdrop click close
    await primarySession.evalJson(`(() => {
      document.getElementById("settingsBtn").click();
      document.querySelector('.theme-option[data-theme-option="high"]').click();
      return true;
    })()`);
    const highThemeState = await primarySession.evalJson(`(() => ({
      bodyDark: document.body.classList.contains("dark"),
      bodyHigh: document.body.classList.contains("high"),
      selectVal: document.getElementById("themeSelect").value
    }))()`);
    assert.equal(highThemeState.bodyDark, false);
    assert.equal(highThemeState.bodyHigh, true);
    assert.equal(highThemeState.selectVal, "high");

    await primarySession.clickAt(10, 10);
    const closedByBackdrop = await primarySession.evalJson(`(() => ({
      isHidden: document.getElementById("settingsModal").classList.contains("hidden")
    }))()`);
    assert.equal(closedByBackdrop.isHidden, true, "Backdrop click must close #settingsModal");

    // 10e. Authenticated visit to /login/index.html & / must auto-redirect straight to /home/index.html
    await primarySession.navigate(`${srv.baseUrl}/login/index.html`, { waitForAuth: false });
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/home/index.html") && Boolean(document.getElementById("settingsBtn")) && Boolean(window.VoxTexFeedback)`,
      3000,
      25,
      "authenticated auto-redirect from /login/index.html to /home/index.html"
    );

    await primarySession.navigate(`${srv.baseUrl}/`, { waitForAuth: false });
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/home/index.html") && Boolean(document.getElementById("settingsBtn")) && Boolean(window.VoxTexFeedback)`,
      3000,
      25,
      "authenticated auto-redirect from / to /home/index.html"
    );

    // 10f. Logout from Settings overlay -> clears session & redirects to /login/index.html
    await primarySession.evalJson(`(() => {
      document.getElementById("settingsBtn").click();
      document.getElementById("logoutBtn").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/login/index.html") && Boolean(document.getElementById("a-form")) && Boolean(window.VextexAuth)`,
      3000,
      25,
      "logout redirect to /login/index.html"
    );

    // 10g. After logout, visiting /home/index.html redirects back to /login/index.html; wrong password errors; valid login enters /home/index.html
    await primarySession.navigate(`${srv.baseUrl}/home/index.html`, { waitForAuth: false });
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/login/index.html") && Boolean(document.getElementById("a-form")) && Boolean(window.VextexAuth)`,
      3000,
      25,
      "post-logout redirect from /home/index.html to /login/index.html"
    );

    await primarySession.evalJson(`(() => {
      document.getElementById("login-email").value = "siti@vextex.id";
      document.getElementById("login-password").value = "salahpassword";
      document.getElementById("login-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `document.getElementById("login-feedback").getAttribute("data-state") === "error"`,
      3000,
      25,
      "wrong password inline error"
    );

    await primarySession.evalJson(`(() => {
      document.getElementById("login-password").value = "sandikuat99";
      document.getElementById("login-submit").click();
      return true;
    })()`);
    await primarySession.waitFor(
      `window.location.pathname.endsWith("/home/index.html") && Boolean(document.getElementById("settingsBtn")) && Boolean(window.VoxTexFeedback)`,
      3000,
      25,
      "valid local login redirect to /home/index.html"
    );
    recordPass("10. Auth guard (/ -> login/ -> home/), local register/login, Settings overlay (Theme + Logout) & auto-redirect");

    // -----------------------------------------------------------------------
    // 11. Haptic Feedback, Visual Pulse Fallback, Wake Lock & Persistence
    // -----------------------------------------------------------------------
    await primarySession.setViewport(1280, 800);
    const feedbackDefaults = await primarySession.evalJson(`(() => {
      document.getElementById("settingsBtn").click();
      const noteText = document.querySelector("#hapticSettingsGroup .compat-note")?.textContent || "";
      const badge = document.getElementById("hapticSupportBadge");
      const settings = window.VoxTexFeedback?.getSettings?.();
      return {
        modalOpen: !document.getElementById("settingsModal").classList.contains("hidden"),
        hapticChecked: document.getElementById("hapticToggle").getAttribute("aria-checked"),
        visualChecked: document.getElementById("visualToggle").getAttribute("aria-checked"),
        wakeChecked: document.getElementById("wakeLockToggle").getAttribute("aria-checked"),
        supportTier: badge?.dataset?.support || "",
        supportText: document.getElementById("hapticSupportText")?.textContent?.trim() || "",
        noteText,
        settings
      };
    })()`);

    assert.equal(feedbackDefaults.modalOpen, true);
    assert.equal(feedbackDefaults.hapticChecked, "true");
    assert.equal(feedbackDefaults.visualChecked, "true");
    assert.equal(feedbackDefaults.wakeChecked, "true");
    assert.ok(
      ["supported", "partial", "unsupported"].includes(feedbackDefaults.supportTier),
      `Unexpected haptic support tier: ${feedbackDefaults.supportTier}`
    );
    assert.ok(feedbackDefaults.supportText.length > 10);
    assert.ok(feedbackDefaults.noteText.includes("Catatan Kompatibilitas"));
    assert.ok(feedbackDefaults.noteText.includes("Web Vibration API"));
    assert.ok(feedbackDefaults.noteText.includes("iPhone (Safari)"));
    assert.ok(feedbackDefaults.noteText.includes("Kedipan Visual Status"));
    assert.equal(feedbackDefaults.settings.hapticIntensity, "normal");
    assert.equal(feedbackDefaults.settings.visualStyle, "soft");
    assert.equal(feedbackDefaults.settings.hapticEvents.mic, true);
    assert.equal(feedbackDefaults.settings.hapticEvents.transcript, true);
    assert.equal(feedbackDefaults.settings.hapticEvents.ttsEnd, true);
    assert.equal(feedbackDefaults.settings.hapticEvents.alert, true);
    assert.equal(feedbackDefaults.settings.hapticEvents.quickPhrase, false);

    // Spy on navigator.vibrate and verify intensity scaling, per-event toggles & master toggle
    const hapticAndVisualCheck = await primarySession.evalJson(`(() => {
      const vibrateCalls = [];
      Object.defineProperty(navigator, "vibrate", {
        configurable: true,
        writable: true,
        value: (pattern) => {
          vibrateCalls.push(Array.isArray(pattern) ? pattern.slice() : [pattern]);
          return true;
        }
      });

      // Soft intensity -> scaled down transcript pattern [31, 60, 71]
      document.querySelector('[data-haptic-intensity="soft"]').click();
      const softCall = vibrateCalls.at(-1);

      // Strong intensity -> scaled up transcript pattern [73, 60, 167]
      document.querySelector('[data-haptic-intensity="strong"]').click();
      const strongCall = vibrateCalls.at(-1);

      // Disable 'transcript' event -> triggerFeedback("transcript") must NOT vibrate, while "micStart" MUST vibrate
      document.querySelector('[data-haptic-event="transcript"]').click();
      const countBeforeEventTest = vibrateCalls.length;
      const resBlocked = window.VoxTexFeedback.triggerFeedback("transcript");
      const countAfterBlocked = vibrateCalls.length;
      const resAllowed = window.VoxTexFeedback.triggerFeedback("micStart");
      const micStartCall = vibrateCalls.at(-1);

      // 'Coba' button forces preview pattern even for alert
      document.querySelector('[data-try-haptic="alert"]').click();
      const tryAlertCall = vibrateCalls.at(-1);

      // Turn master haptic toggle OFF -> subcontrols disabled & no vibration on triggerFeedback
      document.getElementById("hapticToggle").click();
      const countAfterMasterOff = vibrateCalls.length;
      const resMasterOff = window.VoxTexFeedback.triggerFeedback("micStart");
      const countAfterMasterOffTrigger = vibrateCalls.length;
      const testBtnDisabled = document.getElementById("testHapticBtn").disabled;
      const wrapDisabledClass = document.getElementById("hapticControlsWrap").classList.contains("is-disabled");

      // Switch Visual style to 'bold' and click Tes Visual -> verify banner & pulse attributes
      document.querySelector('[data-visual-style="bold"]').click();
      document.getElementById("testVisualBtn").click();
      const banner = document.getElementById("visualPulseBanner");
      const visualActiveState = {
        bannerVisible: !banner.classList.contains("hidden"),
        bannerStyle: banner.getAttribute("data-visual-style"),
        bannerTone: banner.getAttribute("data-pulse-tone"),
        transcriptPulse: document.getElementById("transcript").getAttribute("data-visual-pulse"),
        groupPulse: document.getElementById("visualSettingsGroup").getAttribute("data-visual-pulse")
      };

      // Turn master visual toggle OFF -> banner clears & subcontrols disabled
      document.getElementById("visualToggle").click();
      const resAllOff = window.VoxTexFeedback.triggerFeedback("alert");
      const bannerHiddenWhenOff = banner.classList.contains("hidden");
      const visualBtnDisabled = document.getElementById("testVisualBtn").disabled;

      // Turn wakeLock toggle OFF as well to test full persistence across reload
      document.getElementById("wakeLockToggle").click();

      return {
        softCall,
        strongCall,
        resBlocked,
        blockedDelta: countAfterBlocked - countBeforeEventTest,
        resAllowed,
        micStartCall,
        tryAlertCall,
        resMasterOff,
        masterOffDelta: countAfterMasterOffTrigger - countAfterMasterOff,
        testBtnDisabled,
        wrapDisabledClass,
        visualActiveState,
        resAllOff,
        bannerHiddenWhenOff,
        visualBtnDisabled
      };
    })()`);

    assert.deepEqual(hapticAndVisualCheck.softCall, [31, 60, 71]);
    assert.deepEqual(hapticAndVisualCheck.strongCall, [73, 60, 167]);
    assert.equal(hapticAndVisualCheck.resBlocked.vibrated, false);
    assert.equal(hapticAndVisualCheck.blockedDelta, 0);
    assert.equal(hapticAndVisualCheck.resAllowed.vibrated, true);
    assert.deepEqual(hapticAndVisualCheck.micStartCall, [87]);
    assert.deepEqual(hapticAndVisualCheck.tryAlertCall, [116, 50, 116, 50, 116]);
    assert.equal(hapticAndVisualCheck.resMasterOff.vibrated, false);
    assert.equal(hapticAndVisualCheck.masterOffDelta, 0);
    assert.equal(hapticAndVisualCheck.testBtnDisabled, true);
    assert.equal(hapticAndVisualCheck.wrapDisabledClass, true);
    assert.equal(hapticAndVisualCheck.visualActiveState.bannerVisible, true);
    assert.equal(hapticAndVisualCheck.visualActiveState.bannerStyle, "bold");
    assert.equal(hapticAndVisualCheck.visualActiveState.bannerTone, "micStart");
    assert.equal(hapticAndVisualCheck.visualActiveState.transcriptPulse, "micStart");
    assert.equal(hapticAndVisualCheck.visualActiveState.groupPulse, "micStart");
    assert.equal(hapticAndVisualCheck.resAllOff.vibrated, false);
    assert.equal(hapticAndVisualCheck.resAllOff.pulsed, false);
    assert.equal(hapticAndVisualCheck.bannerHiddenWhenOff, true);
    assert.equal(hapticAndVisualCheck.visualBtnDisabled, true);

    // Reload /home/index.html and verify persisted settings + mobile (360x740) zero overflow + Reset to defaults
    await primarySession.navigate(`${srv.baseUrl}/home/index.html`, { waitForAuth: false });
    await primarySession.waitFor(
      `Boolean(window.VoxTexFeedback) && Boolean(document.getElementById("settingsBtn"))`,
      3000,
      25,
      "reload /home/index.html with VoxTexFeedback initialized"
    );
    await primarySession.setViewport(360, 740);

    const persistedAndReset = await primarySession.evalJson(`(() => {
      document.getElementById("settingsBtn").click();
      const beforeReset = {
        hapticChecked: document.getElementById("hapticToggle").getAttribute("aria-checked"),
        visualChecked: document.getElementById("visualToggle").getAttribute("aria-checked"),
        wakeChecked: document.getElementById("wakeLockToggle").getAttribute("aria-checked"),
        settings: window.VoxTexFeedback.getSettings(),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };

      document.getElementById("resetFeedbackBtn").click();
      const afterReset = {
        hapticChecked: document.getElementById("hapticToggle").getAttribute("aria-checked"),
        visualChecked: document.getElementById("visualToggle").getAttribute("aria-checked"),
        wakeChecked: document.getElementById("wakeLockToggle").getAttribute("aria-checked"),
        settings: window.VoxTexFeedback.getSettings()
      };

      return { beforeReset, afterReset };
    })()`);

    assert.equal(persistedAndReset.beforeReset.hapticChecked, "false");
    assert.equal(persistedAndReset.beforeReset.visualChecked, "false");
    assert.equal(persistedAndReset.beforeReset.wakeChecked, "false");
    assert.equal(persistedAndReset.beforeReset.settings.hapticIntensity, "strong");
    assert.equal(persistedAndReset.beforeReset.settings.visualStyle, "bold");
    assert.equal(persistedAndReset.beforeReset.settings.hapticEvents.transcript, false);
    assert.ok(
      persistedAndReset.beforeReset.scrollWidth <= persistedAndReset.beforeReset.innerWidth,
      `Mobile settings overflow: scrollWidth=${persistedAndReset.beforeReset.scrollWidth} > innerWidth=${persistedAndReset.beforeReset.innerWidth}`
    );

    assert.equal(persistedAndReset.afterReset.hapticChecked, "true");
    assert.equal(persistedAndReset.afterReset.visualChecked, "true");
    assert.equal(persistedAndReset.afterReset.wakeChecked, "true");
    assert.equal(persistedAndReset.afterReset.settings.hapticIntensity, "normal");
    assert.equal(persistedAndReset.afterReset.settings.visualStyle, "soft");
    assert.equal(persistedAndReset.afterReset.settings.hapticEvents.transcript, true);
    assert.equal(persistedAndReset.afterReset.settings.hapticEvents.quickPhrase, false);
    recordPass("11. Haptic feedback (intensity, per-event, on/off), Visual Pulse fallback, Wake Lock & persistence");

    // -----------------------------------------------------------------------
    // 12. Home Audit Fixes: speak() stops mic, custom phrases visible, history isolation
    // -----------------------------------------------------------------------
    await primarySession.setViewport(1280, 800);
    await primarySession.evalJson(`(() => {
      document.getElementById("closeSettings").click();
      localStorage.setItem("voxtex_phrases_v1", JSON.stringify([]));
      localStorage.setItem(
        "voxtex_history_v1",
        JSON.stringify([
          {
            id: 1001,
            title: "Sesi Arsip Lama",
            created: "2026-12-09T10:00:00.000Z",
            messages: [{ who: "Pembicara 1", text: "Pesan arsip lama tidak boleh bocor", time: "2026-12-09T10:00:00.000Z" }]
          }
        ])
      );
      return true;
    })()`);
    await primarySession.navigate(`${srv.baseUrl}/home/index.html`, { waitForAuth: false });
    await primarySession.waitFor(
      `Boolean(window.VoxTexFeedback) && Boolean(document.querySelector("#historyList .history-item"))`,
      3000,
      25,
      "reload /home/index.html with seeded history"
    );

    const auditFixesCheck = await primarySession.evalJson(`(async () => {
      // Must #2: Custom phrase appears first and isn't truncated past 7 defaults
      const customPhrase = "Tolong antarkan ke kasir";
      document.getElementById("newPhrase").value = customPhrase;
      document.getElementById("addPhrase").click();
      const chipsAfterAdd = Array.from(document.querySelectorAll("#phraseChips .phrase")).map((el) => el.textContent);

      // Must #3: Click 'Lihat' on archived history -> displays in transcript, must NOT leak into next saved session
      const viewBtn = document.querySelector("#historyList .history-actions button");
      viewBtn.click();
      const viewedTranscriptText = document.getElementById("transcript").textContent || "";

      // Mock mediaDevices, MediaRecorder, speechSynthesis & fetch for Must #1 + #3
      let trackStoppedCount = 0;
      let recorderStopCalls = 0;
      let capturedBitrate = null;
      const fakeStream = {
        getTracks: () => [{ stop: () => { trackStoppedCount += 1; } }]
      };
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: async () => fakeStream }
      });

      class FakeMediaRecorder {
        static isTypeSupported() { return true; }
        constructor(_stream, opts) {
          this.state = "inactive";
          this.mimeType = opts?.mimeType || "audio/webm";
          capturedBitrate = opts?.audioBitsPerSecond ?? null;
        }
        start() {
          this.state = "recording";
        }
        stop() {
          if (this.state !== "recording") return;
          this.state = "inactive";
          recorderStopCalls += 1;
          this.ondataavailable?.({ data: new Blob(["fake-audio"], { type: this.mimeType }) });
          this.onstop?.();
        }
      }
      window.MediaRecorder = FakeMediaRecorder;
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          success: true,
          transcript: "Ucapan baru saja direkam",
          segments: [],
          speaker_count: 1,
          speaker_ids: [0],
          utterance_count: 1,
          utterance_speakers: [0],
          diarize_info: { arch: "mock" }
        })
      });
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: {
          cancel: () => {},
          speak: () => {},
          getVoices: () => []
        }
      });

      // Start listening -> press 'Bicara' -> must stop MediaRecorder & mic track (Must #1)
      document.getElementById("listenBtn").click();
      await new Promise((r) => setTimeout(r, 30));
      const statusWhileListening = document.getElementById("liveStatus").textContent;

      document.getElementById("replyInput").value = "Balasan baru hari ini";
      document.getElementById("speakBtn").click();
      await new Promise((r) => setTimeout(r, 60));

      const statusAfterSpeak = document.getElementById("liveStatus").textContent;
      const savedHistory = JSON.parse(localStorage.getItem("voxtex_history_v1") || "[]");
      const newestSession = savedHistory[0] || { messages: [] };
      const newestTexts = (newestSession.messages || []).map((m) => m.text);

      return {
        firstChip: chipsAfterAdd[0],
        totalChips: chipsAfterAdd.length,
        viewedTranscriptHasArchive: viewedTranscriptText.includes("Pesan arsip lama tidak boleh bocor"),
        capturedBitrate,
        statusWhileListening,
        statusAfterSpeak,
        recorderStopCalls,
        trackStoppedCount,
        historyCount: savedHistory.length,
        newestTexts
      };
    })()`);

    assert.equal(auditFixesCheck.firstChip, "Tolong antarkan ke kasir");
    assert.equal(auditFixesCheck.totalChips, 8);
    assert.equal(auditFixesCheck.viewedTranscriptHasArchive, true);
    assert.equal(auditFixesCheck.capturedBitrate, 64000);
    assert.equal(auditFixesCheck.statusWhileListening, "Sedang mendengarkan");
    assert.equal(auditFixesCheck.statusAfterSpeak, "Belum aktif");
    assert.equal(auditFixesCheck.recorderStopCalls, 1);
    assert.ok(auditFixesCheck.trackStoppedCount >= 1);
    assert.equal(auditFixesCheck.historyCount, 2);
    assert.ok(auditFixesCheck.newestTexts.includes("Ucapan baru saja direkam"));
    assert.ok(!auditFixesCheck.newestTexts.includes("Pesan arsip lama tidak boleh bocor"));
    recordPass("12. Home audit fixes: speak() stops mic, custom phrases appear first, history view isolated from new session");

    // -----------------------------------------------------------------------
    // 13. Zero Console & Uncaught Page Errors
    // -----------------------------------------------------------------------
    const allConsoleErrors = [
      ...primarySession.consoleErrors,
      ...reducedMotionSession.consoleErrors
    ];
    const allPageErrors = [
      ...primarySession.pageErrors,
      ...reducedMotionSession.pageErrors
    ];

    assert.equal(
      allConsoleErrors.length,
      0,
      `Expected 0 console errors, got ${allConsoleErrors.length}: ${allConsoleErrors.join(" | ")}`
    );
    assert.equal(
      allPageErrors.length,
      0,
      `Expected 0 uncaught page errors, got ${allPageErrors.length}: ${allPageErrors.join(" | ")}`
    );
    recordPass("13. Zero console errors and zero uncaught page errors");

    console.log(`\nALL ${results.length} CHECK CATEGORIES PASSED.`);
  } finally {
    await primarySession.close();
    await reducedMotionSession.close();
    await srv.close();
  }
}

runSuite().catch((err) => {
  console.error("\n[FAIL] Verification suite failed:");
  console.error(err?.stack || err);
  process.exitCode = 1;
});
