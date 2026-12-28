// Starts the real demo-app process on a free port and checks it over HTTP.
// A passing unit test does not prove that the service starts; this does.
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const server = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/server.mjs");
const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address();
    probe.close(() => resolve(free));
  });
});
const child = spawn(process.execPath, [server], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
const base = `http://127.0.0.1:${port}`;

async function get(pathname) {
  const res = await fetch(base + pathname);
  return { status: res.status, body: await res.json() };
}

try {
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try {
      up = (await fetch(base + "/health")).ok;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.ok(up, "demo-app did not answer /health within 5 s");

  const health = await get("/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { ok: true, service: "demo-app" });

  const page = await get("/export");
  assert.equal(page.status, 200);
  assert.equal(page.body.limit, 10);
  assert.equal(page.body.count, 5);

  const two = await get("/export?limit=2");
  assert.equal(two.status, 200);
  assert.equal(two.body.count, 2);

  for (const bad of ["0", "101", "abc", "1.5"]) {
    const res = await get(`/export?limit=${bad}`);
    assert.equal(res.status, 400, `limit=${bad}`);
    assert.equal(res.body.error, "limit must be an integer from 1 to 100");
  }
  console.log(`http-smoke passed on port ${port}: /health, /export, limit=2, invalid limits`);
} finally {
  child.kill("SIGTERM");
}
