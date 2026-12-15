// Task 2 — helpers de API y mapeo. Unit tests directos: kino global falso, import de los helpers (_t).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function fakeKino(fetchImpl, cfg = {}) {
  return {
    fetch: fetchImpl,
    secret: (n) => "SECRET:" + n,
    error: (code, msg) => Object.assign(new Error(msg || code), { kinoCode: code }),
    config: { get: (k) => cfg[k] },
  };
}
globalThis.kino = fakeKino(async () => new Response("{}", { status: 200 }));

const { _t } = await import("../plugin.js");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = JSON.parse(readFileSync(join(root, "test/fixtures/vod-home.json"), "utf8"));
const movie = home.data.shelves[0].items[0]; // La Odisea (movie, tmdbId 1368337)
const anime = home.data.shelves[0].items[1]; // anime
const tv = home.data.shelves[1].items[0]; // Solar Opposites (tv, tmdbId 97645)

test("toItem maps a movie with a vod ref carrying tmdbId/type/title", () => {
  const it = _t.toItem(movie);
  assert.equal(it.id, "1368337");
  assert.equal(it.kind, "movie");
  assert.equal(it.title, "La Odisea");
  assert.equal(it.year, "2026");
  assert.ok(it.poster.startsWith("https://image.tmdb.org/"), "poster absoluto tmdb");
  assert.ok(it.ref.startsWith("vod:movie:1368337:"), "ref vod con tmdbId");
  const d = _t.decodeRef(it.ref);
  assert.equal(d.tmdbId, "1368337");
  assert.equal(d.type, "movie");
  assert.equal(d.title, "La Odisea");
  assert.equal(d.isAnime, false);
});

test("toItem maps a tv item as a series", () => {
  const it = _t.toItem(tv);
  assert.equal(it.kind, "series");
  assert.equal(_t.decodeRef(it.ref).type, "tv");
});

test("toItem flags anime in the ref", () => {
  const it = _t.toItem(anime);
  assert.equal(_t.decodeRef(it.ref).isAnime, true);
});

test("toRow builds a row of mapped items", () => {
  const row = _t.toRow("estrenos", "Estrenos", [movie, tv]);
  assert.equal(row.id, "estrenos");
  assert.equal(row.title, "Estrenos");
  assert.deepEqual(row.items.map((i) => i.id), ["1368337", "97645"]);
});

test("apiGet throws unavailable on HTTP 500", async () => {
  globalThis.kino = fakeKino(async () => new Response("err", { status: 500 }));
  await assert.rejects(() => _t.apiGet("api/vod/home"), (e) => e.kinoCode === "unavailable");
});

test("apiGet throws not_found on HTTP 404", async () => {
  globalThis.kino = fakeKino(async () => new Response("no", { status: 404 }));
  await assert.rejects(() => _t.apiGet("api/x"), (e) => e.kinoCode === "not_found");
});

test("apiGet sends the app headers and returns parsed JSON", async () => {
  let seen;
  globalThis.kino = fakeKino(async (url, opts) => {
    seen = opts;
    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const out = await _t.apiGet("api/vod/home");
  // Camino web: Referer/Origin = cinebetix.com + UA de navegador (sin X-Bettix-Key).
  assert.equal(seen.headers["Referer"], "https://cinebetix.com/");
  assert.equal(seen.headers["Origin"], "https://cinebetix.com");
  assert.ok(/Mozilla\//.test(seen.headers["User-Agent"]));
  assert.equal(seen.headers["X-Bettix-Key"], undefined);
  assert.equal(seen.headers["Cookie"], undefined); // sin verificar: no hay cookie
  assert.deepEqual(out, { success: true });
});

test("apiGet sends the bx_web cookie once verified", async () => {
  let seen;
  globalThis.kino = fakeKino(async (url, opts) => {
    seen = opts;
    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { "content-type": "application/json" } });
  }, { cookieHeader: "bx_web=abc123" });
  await _t.apiGet("api/vod/home");
  assert.equal(seen.headers["Cookie"], "bx_web=abc123");
});

test("toItem with a null tmdbId does not write 'null' into the ref", () => {
  const it = _t.toItem({ id: "4251622E244544CFA1CF3AA2E98D24D9", tmdbId: null, type: "movie", kind: "movie", isSeries: false, title: "La odisea" });
  assert.ok(!it.ref.includes(":null:"), "sin ':null:' en el ref: " + it.ref);
  assert.equal(_t.decodeRef(it.ref).tmdbId, "", "tmdbId vacío -> resolveVod dará error claro");
});

test("search (fila clásica) usa handles de imageSource para los pósters de /api/bfhd/img", async () => {
  globalThis.kino = fakeKino(async () => new Response(JSON.stringify({ items: [{ id: "AB12CD34EF56AB12CD34EF56AB12CD34", title: "X", type: "movie", isSeries: false, poster: "/api/bfhd/img?id=AB12&k=v&w=342" }] }), { status: 200, headers: { "content-type": "application/json" } }));
  const { search } = await import("../plugin.js");
  const [it] = await search("x");
  assert.deepEqual(it.poster, { source: "plugin", handle: "/api/bfhd/img?id=AB12&k=v&w=342" });
});

test("image() baja el póster con cookie+Referer, limita el ancho y rechaza handles ajenos", async () => {
  let seen;
  globalThis.kino = fakeKino(async (url, opts) => { seen = { url, opts }; return { status: 200, headers: { "content-type": "image/jpeg" }, base64: () => "QUJD" }; }, { cookieHeader: "bx_web=abc" });
  const { image } = await import("../plugin.js");
  const out = await image({ handle: "/api/bfhd/img?id=AB12&k=b&w=1280" });
  assert.deepEqual(out, { bytes: "QUJD", mime: "image/jpeg" });
  assert.equal(seen.url, "https://cinebetix.com/api/bfhd/img?id=AB12&k=b&w=500");
  assert.equal(seen.opts.headers.Cookie, "bx_web=abc");
  assert.equal(seen.opts.headers.Referer, "https://cinebetix.com/");
  await assert.rejects(image({ handle: "https://evil.example/x.png" }), /handle de imagen/);
});
