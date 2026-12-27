---
name: verify-app
description: Start demo-app, check /health, and exercise the export endpoint over HTTP, including the limit boundary.
---

# Verify demo-app

Unit tests passing is not enough. Start the service and call it.

## Start

From the repository root:

```sh
PORT=8787 HOST=127.0.0.1 node demo-app/src/server.mjs
```

The process prints `demo-app listening on http://127.0.0.1:8787`.

If port 8787 is taken, pick another port and use that port in the checks below.

## Health

```sh
curl -fsS http://127.0.0.1:8787/health
```

Expect HTTP 200 and `{"ok":true,"service":"demo-app"}`.

## Export

```sh
curl -fsS http://127.0.0.1:8787/export
curl -fsS "http://127.0.0.1:8787/export?limit=2"
curl -sS -o /tmp/demo-export-bad.json -w "%{http_code}\n" "http://127.0.0.1:8787/export?limit=0"
curl -sS -o /tmp/demo-export-bad2.json -w "%{http_code}\n" "http://127.0.0.1:8787/export?limit=101"
```

Expect:
- default export: `limit` 10, `count` 5
- `limit=2`: `count` 2
- `limit=0` and `limit=101`: HTTP 400 and `limit must be an integer from 1 to 100`

## Tests

```sh
cd demo-app && node --test
```

## Stop

Stop only the server you started. Do not kill unrelated processes.

## Report

Say which checks ran, the status codes, and anything you did not start or call.
