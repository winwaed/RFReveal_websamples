// The debug pane's pure parts: pretty-printing a JSON value with long
// strings shortened, and the one-line summary of an exchange with the
// service. An exchange is the record fetchJSON (patch.js) hands to its
// trace callback: { method, url, request, requestBytes, status, reply,
// bytes, ms, error }, filled in as the request goes out and the reply
// comes back.

// prettyJSON formats value with two-space indentation. With maxString
// above 0, a string longer than that is cut to its first maxString
// characters followed by "… (N chars)", so a base64 raster does not bury
// the rest of the reply. undefined (JSON's "nothing") gives "".
export function prettyJSON(value, { maxString = 0 } = {}) {
  const replacer = maxString > 0
    ? (_key, v) => (typeof v === "string" && v.length > maxString ? `${v.slice(0, maxString)}… (${v.length} chars)` : v)
    : undefined;
  return JSON.stringify(value, replacer, 2) ?? "";
}

// exchangeSummary describes an exchange in one line: the route, then the
// HTTP status, the time it took and the reply size once the reply is in,
// or the reason it failed.
export function exchangeSummary(x) {
  if (!x) return "No request sent yet.";
  const route = `${x.method} ${x.url}`;
  if (x.error) return `${route} · failed: ${x.error}`;
  if (x.status == null) return `${route} · ${formatBytes(x.requestBytes)} sent, waiting for the reply…`;
  const id = x.requestId ? ` · id ${x.requestId}` : "";
  return `${route} · HTTP ${x.status} · ${formatMs(x.ms)} · ${formatBytes(x.requestBytes)} sent, ${formatBytes(x.bytes)} received${id}`;
}

// savedExchange is the file "Save" writes: the exchange as traced (request,
// reply, status, timing, the service's request id) with when and where it
// was saved, so it can be attached to a support report and replayed. The
// raster is left in: it is what the service sent.
export function savedExchange(x, { page = "rfreveal-map", now = new Date() } = {}) {
  if (!x) return null;
  return { saved: now.toISOString(), page, method: x.method, url: x.url, status: x.status, ms: x.ms,
    request_id: x.requestId ?? null, error: x.error ?? null, request: x.request, reply: x.reply };
}

// savedExchangeName is the file name for a saved exchange.
export function savedExchangeName(x, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15);
  return `rfreveal-request-${x?.requestId || stamp}.json`;
}

export function formatMs(ms) {
  if (typeof ms !== "number" || !(ms >= 0)) return "–";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function formatBytes(n) {
  if (typeof n !== "number" || !(n >= 0)) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

// exchangeState is where an exchange stands: "waiting" until the reply is
// in, "error" when it failed or the status is not 2xx, else "ok".
export function exchangeState(x) {
  if (!x) return "none";
  if (x.error) return "error";
  if (x.status == null) return "waiting";
  return x.status >= 200 && x.status < 300 ? "ok" : "error";
}

// routeOf is the path of an exchange's URL without the scheme and host,
// e.g. "/api/v1/patch".
export function routeOf(x) {
  if (!x?.url) return "";
  try {
    const u = new URL(x.url);
    return u.pathname + u.search;
  } catch {
    return x.url;
  }
}

// historyLabel is one line for the list of recent exchanges: the time it
// started, the method and route, and the status or state.
export function historyLabel(x, at) {
  const t = at instanceof Date ? at.toTimeString().slice(0, 8) : "";
  const s = exchangeState(x);
  const end = s === "waiting" ? "waiting" : x.error ? "failed" : `${x.status} · ${formatMs(x.ms)}`;
  return `${t} ${x.method} ${routeOf(x)} · ${end}`.trim();
}

// remember adds an exchange to the front of a recent list, once (the trace
// hook sees the same record going out and coming back), and keeps at most
// max entries. It returns the list.
export function remember(list, x, max = 20) {
  if (!x || list.some((e) => e.x === x)) return list;
  list.unshift({ x, at: new Date() });
  if (list.length > max) list.length = max;
  return list;
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const esc = (s) => s.replace(/[&<>]/g, (c) => ESC[c]);

// highlightJSON turns pretty-printed JSON into HTML with spans for keys
// (j-k), strings (j-s), numbers (j-n) and true/false/null (j-b). Text that
// is not JSON comes back escaped and unmarked. Over maxChars it is only
// escaped, to keep a megabyte raster cheap.
export function highlightJSON(text, { maxChars = 400000 } = {}) {
  if (!text) return "";
  if (text.length > maxChars) return esc(text);
  return text.replace(/("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([^"\d\-tfn]+|.)/g, (m, str, colon, num, lit, other) => {
    if (str) return colon ? `<span class="j-k">${esc(str)}</span>${colon}` : `<span class="j-s">${esc(str)}</span>`;
    if (num) return `<span class="j-n">${num}</span>`;
    if (lit) return `<span class="j-b">${lit}</span>`;
    return esc(other);
  });
}
