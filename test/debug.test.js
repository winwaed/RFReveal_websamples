// Unit tests for debug.js and the trace hook of fetchJSON (patch.js),
// run with Node's own test runner (no npm):  node --test
import { test } from "node:test";
import assert from "node:assert/strict";

const { exchangeSummary, formatBytes, formatMs, prettyJSON, savedExchange, savedExchangeName } = await import("../debug.js");

test("prettyJSON indents by two and shortens only long strings when asked", () => {
  const v = { a: 1, s: "x".repeat(30), nested: { t: "short" } };
  assert.equal(prettyJSON(v), JSON.stringify(v, null, 2));
  const cut = prettyJSON(v, { maxString: 10 });
  assert.match(cut, /"s": "xxxxxxxxxx… \(30 chars\)"/);
  assert.match(cut, /"t": "short"/); // under the limit: untouched
  assert.equal(prettyJSON(undefined), "");
  assert.equal(prettyJSON(null), "null");
});

test("exchangeSummary follows an exchange through its states", () => {
  assert.equal(exchangeSummary(null), "No request sent yet.");
  const x = { method: "POST", url: "http://h/api/v1/patch", request: {}, requestBytes: 2048, status: null, reply: null, bytes: null, ms: null, error: null };
  assert.equal(exchangeSummary(x), "POST http://h/api/v1/patch · 2.0 KB sent, waiting for the reply…");
  Object.assign(x, { status: 200, bytes: 3 * 1024 * 1024, ms: 1234 });
  assert.equal(exchangeSummary(x), "POST http://h/api/v1/patch · HTTP 200 · 1.2 s · 2.0 KB sent, 3.00 MB received");
  assert.equal(exchangeSummary({ ...x, error: "aborted" }), "POST http://h/api/v1/patch · failed: aborted");
  assert.equal(exchangeSummary({ ...x, requestId: "abc123def456" }), "POST http://h/api/v1/patch · HTTP 200 · 1.2 s · 2.0 KB sent, 3.00 MB received · id abc123def456");
});

test("savedExchange is the exchange with its request id, named after it", () => {
  const now = new Date("2026-11-15T12:34:56Z");
  const x = { method: "POST", url: "http://h/api/v1/point", request: { a: 1 }, requestBytes: 7, status: 200, reply: { ok: 1 }, bytes: 8, ms: 12.5, error: null, requestId: "abc123def456" };
  assert.deepEqual(savedExchange(x, { page: "sample t", now }), { saved: "2026-11-15T12:34:56.000Z", page: "sample t", method: "POST", url: "http://h/api/v1/point",
    status: 200, ms: 12.5, request_id: "abc123def456", error: null, request: { a: 1 }, reply: { ok: 1 } });
  assert.equal(savedExchangeName(x, now), "rfreveal-request-abc123def456.json");
  assert.equal(savedExchangeName({ ...x, requestId: null }, now), "rfreveal-request-20261115T123456.json");
  assert.equal(savedExchange(null), null);
});

test("formatMs and formatBytes pick units", () => {
  assert.equal(formatMs(999), "999 ms");
  assert.equal(formatMs(1500), "1.5 s");
  assert.equal(formatMs(null), "–");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(undefined), "–");
});

// fetchJSON reports each exchange to its trace callback twice: once as
// the request goes out, once with the reply (or the failure) filled in.
test("fetchJSON traces the request, the reply and failures", async () => {
  const { fetchJSON } = await import("../patch.js");
  const saved = globalThis.fetch;
  const seen = [];
  const trace = (x) => seen.push({ ...x });
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "http://h/api/v1/patch");
      assert.equal(init.method, "POST");
      return { ok: true, status: 200, statusText: "OK", text: async () => '{"status":"ok"}', headers: new Map([["X-Request-Id", "abc123def456"]]) };
    };
    const reply = await fetchJSON("http://h", "/api/v1/patch", { radius: 50 }, { trace });
    assert.deepEqual(reply, { status: "ok" });
    assert.equal(seen.length, 2);
    assert.equal(seen[0].status, null);
    assert.equal(seen[0].requestId, null);
    assert.equal(seen[1].requestId, "abc123def456");
    assert.deepEqual(seen[0].request, { radius: 50 });
    assert.equal(seen[0].requestBytes, '{"radius":50}'.length);
    assert.equal(seen[1].status, 200);
    assert.deepEqual(seen[1].reply, { status: "ok" });
    assert.equal(seen[1].bytes, '{"status":"ok"}'.length);
    assert.ok(seen[1].ms >= 0);

    // A service error: the reply body is kept for the pane and the error thrown.
    seen.length = 0;
    globalThis.fetch = async () => ({ ok: false, status: 400, statusText: "Bad Request", text: async () => '{"error":{"code":"bad_request","message":"no"}}' });
    await assert.rejects(fetchJSON("http://h", "/api/v1/patch", {}, { trace }), /bad_request: no/);
    assert.equal(seen[1].status, 400);
    assert.equal(seen[1].reply.error.code, "bad_request");
    assert.equal(seen[1].error, null);

    // A network failure: no status, the error text recorded.
    seen.length = 0;
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(fetchJSON("http://h", "/api/v1/patch", {}, { trace }), /cannot reach/);
    assert.equal(seen[1].status, null);
    assert.match(seen[1].error, /Failed to fetch/);
  } finally {
    globalThis.fetch = saved;
  }
});

const { exchangeState, routeOf, historyLabel, remember, highlightJSON } = await import("../debug.js");

test("exchangeState and routeOf", () => {
  assert.equal(exchangeState(null), "none");
  assert.equal(exchangeState({ status: null }), "waiting");
  assert.equal(exchangeState({ status: 200 }), "ok");
  assert.equal(exchangeState({ status: 400 }), "error");
  assert.equal(exchangeState({ status: null, error: "net" }), "error");
  assert.equal(routeOf({ url: "http://localhost:8080/api/v1/patch?x=1" }), "/api/v1/patch?x=1");
  assert.equal(routeOf({ url: "towers.json" }), "towers.json");
});

test("historyLabel shows the time, route and outcome", () => {
  const at = new Date(2026, 11, 2, 9, 5, 7);
  assert.equal(historyLabel({ method: "POST", url: "http://h/api/v1/point", status: 200, ms: 1500 }, at), "09:05:07 POST /api/v1/point · 200 · 1.5 s");
  assert.equal(historyLabel({ method: "GET", url: "http://h/api/v1/extent", status: null }, at), "09:05:07 GET /api/v1/extent · waiting");
  assert.equal(historyLabel({ method: "GET", url: "http://h/x", error: "boom" }, at), "09:05:07 GET /x · failed");
});

test("remember keeps each exchange once, newest first, up to max", () => {
  const list = [];
  const a = { n: 1 }, b = { n: 2 };
  remember(list, a); remember(list, a); remember(list, b);
  assert.deepEqual(list.map((e) => e.x), [b, a]);
  for (let i = 0; i < 5; i++) remember(list, { i }, 3);
  assert.equal(list.length, 3);
});

test("highlightJSON marks keys, strings, numbers and literals, escaped", () => {
  const h = highlightJSON(JSON.stringify({ a: "<b>", n: -1.5e3, t: true, z: null, arr: [1] }, null, 2));
  assert.match(h, /<span class="j-k">"a"<\/span>: <span class="j-s">"&lt;b&gt;"<\/span>/);
  assert.match(h, /<span class="j-n">-1500<\/span>/);
  assert.match(h, /<span class="j-b">true<\/span>/);
  assert.match(h, /<span class="j-b">null<\/span>/);
  assert.equal(highlightJSON("(no reply: <x>)"), "(no reply: &lt;x&gt;)");
  assert.equal(highlightJSON("<" + "x".repeat(20), { maxChars: 5 }), "&lt;" + "x".repeat(20));
  const s = JSON.stringify({ q: 'he said \\"hi\\"' }, null, 2);
  assert.equal(highlightJSON(s).replace(/<[^>]+>/g, "").replace(/&quot;/g, '"'), s);
});
