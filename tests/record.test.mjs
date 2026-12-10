#!/usr/bin/env node
/**
 * Tes endpoint record.php tanpa memanggil Deepgram sungguhan.
 *
 * Jalankan: node --test tests/record.test.mjs
 * Butuh: php (dengan ekstensi curl), dan Node 18+.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PHP = process.env.PHP_BIN || "php";
const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const OGG_MAGIC = Buffer.from("OggS", "ascii");
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const tempRootFiles = new Set();

function cleanupTempRootFiles() {
  for (const filePath of tempRootFiles) {
    fs.rmSync(filePath, { force: true });
    tempRootFiles.delete(filePath);
  }
}

process.on("exit", cleanupTempRootFiles);
after(cleanupTempRootFiles);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startMockDeepgram() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          results: {
            channels: [
              {
                alternatives: [
                  {
                    transcript: "halo dunia",
                    words: [
                      { word: "halo", punctuated_word: "Halo", speaker: 0, speaker_confidence: 0.9, start: 0, end: 0.2 },
                      { word: "dunia", punctuated_word: "dunia", speaker: 0, speaker_confidence: 0.9, start: 0.2, end: 0.5 }
                    ]
                  }
                ]
              }
            ],
            utterances: [{ speaker: 0, transcript: "halo dunia" }]
          },
          metadata: { diarize_info: { arch: "mock" } }
        })
      );
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

async function waitFor(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // server belum siap
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server tidak siap: ${url}`);
}

async function stopChild(proc) {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => proc.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 2000))
  ]);
}

async function withServer(options, fn) {
  const { key = "test-key", keyFile = null, env = {} } = options || {};
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "voxtex-test-"));
  const resolvedKeyFile = keyFile || path.join(stateDir, "deepgram_key");

  if (key !== null) {
    fs.writeFileSync(resolvedKeyFile, key);
  }

  const mock = await startMockDeepgram();
  const port = await freePort();
  let output = "";

  const proc = spawn(
    PHP,
    [
      "-d", "upload_max_filesize=10M",
      "-d", "post_max_size=12M",
      "-S", `127.0.0.1:${port}`,
      "-t", ROOT,
      path.join(ROOT, "router.php")
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        VOXTEX_STATE_DIR: stateDir,
        VOXTEX_KEY_FILE: resolvedKeyFile,
        VOXTEX_DEEPGRAM_URL: `http://127.0.0.1:${mock.port}/v1/listen`,
        VOXTEX_RATE_LIMIT: "100",
        VOXTEX_RATE_WINDOW: "60",
        VOXTEX_DEBUG: "1",
        ...env
      },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );

  proc.stdout.on("data", (chunk) => (output += chunk));
  proc.stderr.on("data", (chunk) => (output += chunk));

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${baseUrl}/session.php`);
    await fn({ baseUrl, stateDir, mockPort: mock.port });
  } finally {
    await stopChild(proc);
    await new Promise((resolve) => mock.server.close(resolve));
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

function audioBlob(buffer, type = "audio/webm") {
  return new Blob([buffer], { type });
}

async function postAudio(baseUrl, buffer, type = "audio/webm") {
  const form = new FormData();
  form.append("audio", audioBlob(buffer, type), "voxtex.webm");
  return fetch(`${baseUrl}/transcription/record.php`, { method: "POST", body: form });
}

function validWebm() {
  return Buffer.concat([WEBM_MAGIC, Buffer.alloc(1024, 0)]);
}

function validOgg() {
  return Buffer.concat([OGG_MAGIC, Buffer.alloc(1024, 0)]);
}

test("tanpa API key: 500 dan tidak memproses", async () => {
  await withServer({ key: null }, async ({ baseUrl }) => {
    const res = await postAudio(baseUrl, validWebm());
    assert.equal(res.status, 500);
    const data = await res.json();
    assert.match(String(data.error), /API key/i);
  });
});

test("API key di dalam webroot: ditolak", async () => {
  const keyPath = path.join(ROOT, `.deepgram_key.test-${process.pid}`);
  tempRootFiles.add(keyPath);
  fs.writeFileSync(keyPath, "test-key");
  try {
    await withServer({ key: null, keyFile: keyPath }, async ({ baseUrl }) => {
      const res = await postAudio(baseUrl, validWebm());
      assert.equal(res.status, 500);
      const data = await res.json();
      assert.match(String(data.error), /folder publik/i);
    });
  } finally {
    fs.rmSync(keyPath, { force: true });
    tempRootFiles.delete(keyPath);
  }
});

test("tanpa file: 400", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/transcription/record.php`, { method: "POST" });
    assert.equal(res.status, 400);
  });
});

test("file terlalu besar (> 3 MiB): 413", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const oversized = Buffer.alloc(MAX_AUDIO_BYTES + 1, 0);
    const res = await postAudio(baseUrl, oversized);
    assert.equal(res.status, 413);
    const data = await res.json();
    assert.match(String(data.error), /terlalu besar/i);
  });
});

test("bukan audio: 415", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const res = await postAudio(baseUrl, Buffer.from("bukan audio sama sekali"), "text/plain");
    assert.equal(res.status, 415);
    const data = await res.json();
    assert.match(String(data.error), /format/i);
  });
});

test("audio valid: 200, transkrip, debug privat & hapus upload lama beda ekstensi", async () => {
  await withServer({}, async ({ baseUrl, stateDir }) => {
    const res = await postAudio(baseUrl, validWebm());
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.transcript, "halo dunia");
    assert.equal(data.speaker_count, 1);
    assert.ok(Array.isArray(data.segments) && data.segments.length === 2);

    const debugDir = path.join(stateDir, "debug");
    assert.ok(fs.existsSync(path.join(debugDir, "last-upload.webm")));
    assert.ok(fs.existsSync(path.join(debugDir, "last-response.json")));

    // Upload format kedua (Ogg) harus menghapus last-upload.webm lama.
    const res2 = await postAudio(baseUrl, validOgg(), "audio/ogg");
    assert.equal(res2.status, 200);
    assert.equal(fs.existsSync(path.join(debugDir, "last-upload.webm")), false);
    assert.ok(fs.existsSync(path.join(debugDir, "last-upload.ogg")));

    // Tidak boleh ada debug di folder publik.
    assert.equal(fs.existsSync(path.join(ROOT, "debug-last-upload.webm")), false);
    assert.equal(fs.existsSync(path.join(ROOT, "debug-last-response.json")), false);
  });
});

test("rate limit: request kedua 429", async () => {
  await withServer({ env: { VOXTEX_RATE_LIMIT: "1" } }, async ({ baseUrl }) => {
    const first = await postAudio(baseUrl, validWebm());
    assert.equal(first.status, 200);

    const second = await postAudio(baseUrl, validWebm());
    assert.equal(second.status, 429);
    assert.ok(second.headers.get("retry-after"));
  });
});

test("auth wajib: tanpa sesi 401 dan tidak menghabiskan kuota bucket record", async () => {
  await withServer({ env: { VOXTEX_REQUIRE_AUTH: "1", VOXTEX_RATE_LIMIT: "1" } }, async ({ baseUrl, stateDir }) => {
    const res = await postAudio(baseUrl, validWebm());
    assert.equal(res.status, 401);

    const recordBucketFile = path.join(
      stateDir,
      "ratelimit",
      `${crypto.createHash("sha256").update("record|127.0.0.1").digest("hex")}.json`
    );
    assert.equal(fs.existsSync(recordBucketFile), false);
  });
});

test("session.php: cek sesi dan logout", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const check = await fetch(`${baseUrl}/session.php`);
    assert.equal(check.status, 200);
    const before = await check.json();
    assert.equal(before.authenticated, false);

    const logout = await fetch(`${baseUrl}/session.php?action=logout`, { method: "POST" });
    assert.equal(logout.status, 200);
    const out = await logout.json();
    assert.equal(out.success, true);
    assert.equal(out.authenticated, false);
  });
});

test("router memblokir file titik, dokumen internal, dan skrip non-web", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const blockedPaths = [
      "/.git/config",
      "//.git/config",
      "/AGENT.md",
      "/fix.md",
      "/README.md",
      "/serve.sh",
      "/router.php",
      "/lib/guard.php",
      "/scripts/dev-https.sh",
      "/tests/record.test.mjs",
      "/transcription/analyze_audio.py"
    ];
    for (const p of blockedPaths) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 404, `Expected 404 for ${p}, got ${res.status}`);
    }
  });
});

test("state dir default memakai XDG_CACHE_HOME dengan mode 0700", async () => {
  const xdgCache = fs.mkdtempSync(path.join(os.tmpdir(), "voxtex-xdg-"));
  try {
    await withServer({ env: { VOXTEX_STATE_DIR: "", XDG_CACHE_HOME: xdgCache } }, async ({ baseUrl }) => {
      const res = await postAudio(baseUrl, validWebm());
      assert.equal(res.status, 200);
      const targetState = path.join(xdgCache, "voxtex");
      assert.ok(fs.existsSync(path.join(targetState, "debug", "last-upload.webm")));
      const mode = fs.statSync(targetState).mode & 0o777;
      assert.equal(mode, 0o700);
    });
  } finally {
    fs.rmSync(xdgCache, { recursive: true, force: true });
  }
});

test("origin lintas situs: 403", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const form = new FormData();
    form.append("audio", audioBlob(validWebm()), "voxtex.webm");
    const res = await fetch(`${baseUrl}/transcription/record.php`, {
      method: "POST",
      body: form,
      headers: { Origin: "https://evil.example" }
    });
    assert.equal(res.status, 403);
  });
});
