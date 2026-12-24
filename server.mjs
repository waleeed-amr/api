import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";

const root = dirname(fileURLToPath(import.meta.url));
const env = process.env;
try {
  const content = await readFile(join(root, ".env"), "utf8");
  for (const line of content.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && env[match[1]] === undefined) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
} catch (error) { if (error.code !== "ENOENT") throw error; }

const port = Number(env.PORT || 3000);
const host = env.HOST || "127.0.0.1";
const origin = new URL(env.SITE_ORIGIN || `http://127.0.0.1:${port}`).origin;
const accessCode = env.SITE_ACCESS_CODE || "";
const apiKey = env.LEDO_API_KEY || "";
const apiBase = (env.LEDO_API_BASE_URL || "").replace(/\/+$/, "");
const localAppBase = (env.LEDO_LOCAL_APP_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
const localOrigin = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname);
if ((!localOrigin || !["127.0.0.1", "localhost", "::1"].includes(host) || env.NODE_ENV === "production") && !accessCode) {
  throw new Error("Set SITE_ACCESS_CODE before exposing the site.");
}
if (!localOrigin && !origin.startsWith("https://")) throw new Error("Public SITE_ORIGIN must use HTTPS.");
if (apiBase && (!/^https:\/\//.test(apiBase) || !apiBase.endsWith("/api/v1") || new URL(apiBase).username || new URL(apiBase).password)) {
  throw new Error("LEDO_API_BASE_URL must be an HTTPS URL ending in /api/v1.");
}
if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(localAppBase)) throw new Error("LEDO_LOCAL_APP_URL must be a local HTTP origin with a port.");

const sessions = new Map();
const limits = new Map();
const sessionTTL = 12 * 60 * 60 * 1000;
const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/site.css", ["site.css", "text/css; charset=utf-8"]],
  ["/site.js", ["site.js", "text/javascript; charset=utf-8"]],
  ["/mark.svg", ["mark.svg", "image/svg+xml"]],
  ["/cairo.ttf", ["cairo.ttf", "font/ttf"]],
  ["/manrope.ttf", ["manrope.ttf", "font/ttf"]],
  ["/hero.svg", ["hero.svg", "image/svg+xml"]]
]);
const security = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "Cache-Control": "no-store"
};
function send(res, status, body, extra = {}) {
  res.writeHead(status, { ...security, "Content-Type": "application/json; charset=utf-8", ...extra });
  res.end(JSON.stringify(body));
}
function rate(key, max, interval) {
  const now = Date.now();
  let item = limits.get(key);
  if (!item || item.until <= now) { item = { count: 0, until: now + interval }; limits.set(key, item); }
  return ++item.count <= max;
}
function sameSecret(a, b) {
  const hash = value => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}
function session(req) {
  const id = /(?:^|;\s*)ledo_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
  const item = sessions.get(id);
  return item && item.until > Date.now() ? item : null;
}
function issue(res) {
  const id = randomBytes(32).toString("hex");
  const item = { until: Date.now() + sessionTTL, jobs: new Set(), authorized: true };
  sessions.set(id, item);
  const secure = origin.startsWith("https://") ? "; Secure" : "";
  return { item, cookie: `ledo_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` };
}
async function body(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 12000) throw Object.assign(new Error("Request too large."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw Object.assign(new Error("Invalid JSON."), { status: 400 }); }
}
async function upstream(path, options = {}) {
  if (!apiKey || !apiBase) throw Object.assign(new Error("Configure the server API connection in .env."), { status: 503 });
  let response;
  try {
    response = await fetch(apiBase + path, {
      ...options, redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", ...(options.headers || {}) }
    });
  } catch { throw Object.assign(new Error("The Ledo service is unavailable. Try again later."), { status: 502 }); }
  let data;
  try { data = await response.json(); } catch { throw Object.assign(new Error("Invalid response from Ledo."), { status: 502 }); }
  if (!response.ok) throw Object.assign(new Error(typeof data.error === "string" ? data.error.slice(0, 250) : "Ledo request failed."), { status: response.status >= 500 ? 502 : response.status });
  return data;
}
function validUrl(value) {
  if (typeof value !== "string" || value.length > 8192) return null;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !url.hostname.includes(".") || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(url.hostname) || url.hostname.startsWith("[")) return null;
    return url.href;
  } catch { return null; }
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== new URL(origin).host) return send(res, 403, { error: "Unexpected host." });
    const url = new URL(req.url, origin);
    const path = url.pathname;
    const ip = req.socket.remoteAddress || "unknown";
    if (req.method === "GET" && files.has(path)) {
      const [file, type] = files.get(path);
      const content = await readFile(join(root, "public", file));
      res.writeHead(200, { ...security, "Content-Type": type }); res.end(content); return;
    }
    if (!path.startsWith("/api/")) return send(res, 404, { error: "Not found." });
    if (!rate("all:" + ip, 180, 60000)) return send(res, 429, { error: "Too many requests." }, { "Retry-After": "60" });
    if (req.method !== "GET" && (req.headers.origin !== origin || !String(req.headers["content-type"] || "").startsWith("application/json"))) {
      return send(res, 403, { error: "A same-origin JSON request is required." });
    }
    let current = session(req);
    if (path === "/api/session" && req.method === "GET") {
      if (current) return send(res, 200, { authorized: true, configured: Boolean(apiKey && apiBase), last_request_id: current.lastRequest || null });
      if (accessCode) return send(res, 200, { authorized: false, configured: Boolean(apiKey && apiBase) });
      if (sessions.size >= 2000) return send(res, 503, { error: "Site is busy." });
      const issued = issue(res);
      return send(res, 200, { authorized: true, configured: Boolean(apiKey && apiBase) }, { "Set-Cookie": issued.cookie });
    }
    if (path === "/api/session" && req.method === "POST") {
      if (!rate("login:" + ip, 10, 600000)) return send(res, 429, { error: "Too many attempts." });
      const input = await body(req);
      if (accessCode && !sameSecret(String(input.code || ""), accessCode)) return send(res, 401, { error: "Invalid access code." });
      if (sessions.size >= 2000) return send(res, 503, { error: "Site is busy." });
      const issued = issue(res);
      return send(res, 200, { authorized: true }, { "Set-Cookie": issued.cookie });
    }
    if (!current) return send(res, 401, { error: "Enter the site access code first." });
    if (path === "/api/downloads" && req.method === "POST") {
      if (!rate("create:" + ip, 12, 60000)) return send(res, 429, { error: "Too many download requests." });
      if (current.jobs.size >= 50) return send(res, 429, { error: "Session request limit reached." });
      const input = await body(req);
      const target = validUrl(input.url);
      const qualities = ["best", "1080p", "720p", "480p", "360p", "audio"];
      if (!target || !qualities.includes(input.quality || "best") || !["video", "direct"].includes(input.kind || "video")) {
        return send(res, 400, { error: "Invalid URL, quality or content type." });
      }
      const data = await upstream("/downloads", { method: "POST", headers: { "Idempotency-Key": randomBytes(24).toString("hex") },
        body: JSON.stringify({ url: target, quality: input.kind === "direct" ? "best" : input.quality || "best", is_yt_dlp: input.kind !== "direct" }) });
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(data.request_id || "")) throw Object.assign(new Error("Invalid request ID from Ledo."), { status: 502 });
      current.jobs.add(data.request_id);
      current.lastRequest = data.request_id;
      return send(res, 202, { request_id: data.request_id, status: data.status });
    }
    const match = /^\/api\/downloads\/([A-Za-z0-9_-]{16,64})$/.exec(path);
    if (match && ["GET", "DELETE"].includes(req.method)) {
      if (!current.jobs.has(match[1])) return send(res, 404, { error: "Request not found in this session." });
      const data = await upstream("/downloads/" + match[1], { method: req.method });
      const safe = { request_id: match[1], status: data.status, progress: data.progress, queue_position: data.queue_position, error: data.error };
      if (data.status === "completed" && /^[A-Za-z0-9_-]{8,100}$/.test(data.download_id || "")) {
        safe.download_url = `${localAppBase}/api/stream/${encodeURIComponent(data.download_id)}`;
      }
      return send(res, 200, safe);
    }
    return send(res, 404, { error: "Not found." });
  } catch (error) { return send(res, error.status || 500, { error: error.status ? error.message : "Internal server error." }); }
});
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of sessions) if (value.until <= now) sessions.delete(key);
  for (const [key, value] of limits) if (value.until <= now) limits.delete(key);
}, 60000).unref();
server.listen(port, host, () => console.log(`Ledo site listening at ${origin}`));
