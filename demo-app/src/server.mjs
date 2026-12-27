import http from "node:http";
import { pathToFileURL } from "node:url";

const ITEMS = [
  { id: 1, name: "alpha", group: "core" },
  { id: 2, name: "beta", group: "core" },
  { id: 3, name: "gamma", group: "edge" },
  { id: 4, name: "delta", group: "edge" },
  { id: 5, name: "epsilon", group: "core" },
];

export function parseLimit(raw) {
  if (raw === null || raw === undefined || raw === "") return { ok: true, limit: 10 };
  if (!/^[0-9]+$/.test(raw)) return { ok: false, error: "limit must be an integer from 1 to 100" };
  const limit = Number(raw);
  if (limit < 1 || limit > 100) return { ok: false, error: "limit must be an integer from 1 to 100" };
  return { ok: true, limit };
}

export function exportItems(limit) {
  return ITEMS.slice(0, limit).map((item) => ({ ...item }));
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      send(res, 200, { ok: true, service: "demo-app" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/export") {
      const parsed = parseLimit(url.searchParams.get("limit"));
      if (!parsed.ok) {
        send(res, 400, { error: parsed.error });
        return;
      }
      const items = exportItems(parsed.limit);
      send(res, 200, { count: items.length, limit: parsed.limit, items });
      return;
    }
    send(res, 404, { error: "not found" });
  });
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`demo-app listening on http://${host}:${port}`);
  });
}
