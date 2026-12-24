import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

async function freePort() {
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
test("site serves assets and protects the API", async t => {
  const port = await freePort(), origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL("./server.mjs", import.meta.url))], {
    env:{...process.env, PORT:String(port), HOST:"127.0.0.1", SITE_ORIGIN:origin, NODE_ENV:"development",
      SITE_ACCESS_CODE:"test-access-code", LEDO_API_KEY:"", LEDO_API_BASE_URL:""}, stdio:["ignore","pipe","pipe"]
  });
  t.after(() => child.kill());
  await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error("Server exited " + code); })]);
  const page = await fetch(origin); assert.equal(page.status, 200); assert.match(await page.text(), /Ledo Download/);
  for (const path of ["/site.css","/site.js","/mark.svg","/hero.svg","/cairo.ttf","/manrope.ttf"]) {
    assert.equal((await fetch(origin + path)).status, 200, path);
  }
  assert.equal((await fetch(origin + "/.env")).status, 404);
  const session = await (await fetch(origin + "/api/session")).json();
  assert.equal(session.authorized, false); assert.equal(session.configured, false);
  const post = (path, data, cookie, suppliedOrigin = origin) => fetch(origin + path, {
    method:"POST", headers:{"Content-Type":"application/json", Origin:suppliedOrigin, ...(cookie ? {Cookie:cookie} : {})}, body:JSON.stringify(data)
  });
  assert.equal((await post("/api/session", {code:"wrong"})).status, 401);
  assert.equal((await post("/api/session", {code:"test-access-code"}, "", "https://evil.example")).status, 403);
  const login = await post("/api/session", {code:"test-access-code"});
  assert.equal(login.status, 200); const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  assert.equal((await post("/api/downloads", {url:"file:///etc/passwd"}, cookie)).status, 400);
  assert.equal((await post("/api/downloads", {url:"https://example.com/video"}, cookie)).status, 503);
  assert.equal((await fetch(origin + "/api/downloads/abcdefghijklmnop", {headers:{Cookie:cookie}})).status, 404);
});
