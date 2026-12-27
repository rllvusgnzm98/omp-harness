import test from "node:test";
import assert from "node:assert/strict";
import { createServer, parseLimit } from "../src/server.mjs";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(address.port);
    });
  });
}

async function withServer(fn) {
  const server = createServer();
  const port = await listen(server);
  try {
    await fn(port);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test("health check returns ok", async () => {
  await withServer(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, service: "demo-app" });
  });
});

test("export returns the default page", async () => {
  await withServer(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/export`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.limit, 10);
    assert.equal(body.count, 5);
    assert.equal(body.items[0].name, "alpha");
  });
});

test("export limit is applied", async () => {
  await withServer(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/export?limit=2`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.count, 2);
    assert.deepEqual(body.items.map((item) => item.id), [1, 2]);
  });
});

test("export rejects boundary limits", async () => {
  await withServer(async (port) => {
    for (const limit of ["0", "101", "abc", "-1", "1.5"]) {
      const res = await fetch(`http://127.0.0.1:${port}/export?limit=${limit}`);
      assert.equal(res.status, 400, limit);
      const body = await res.json();
      assert.equal(body.error, "limit must be an integer from 1 to 100");
    }
  });
});

test("parseLimit accepts the inclusive bounds", () => {
  assert.deepEqual(parseLimit("1"), { ok: true, limit: 1 });
  assert.deepEqual(parseLimit("100"), { ok: true, limit: 100 });
});
