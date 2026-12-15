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
  globalThis.kino = fakeKino(async () => new Response(JSON.stringify({ items: [{ id: "AB12CD34EF56AB12CD34EF56AB12CD34", title: "X", type: "movie", isSeries: false, poster: "/api/bfhd/img?id=AB12&k=v&w=342" }] }), { status: 200, headers: { "content-type": "application/json" } }), { cookieHeader: "bx_web=test" });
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
  assert.equal(seen.url, "https://cinebetix.com/api/bfhd/img?id=AB12&k=b&w=780"); // un fondo (k=b): hasta 780
  assert.equal(seen.opts.headers.Cookie, "bx_web=abc");
  assert.equal(seen.opts.headers.Referer, "https://cinebetix.com/");
  await assert.rejects(image({ handle: "https://evil.example/x.png" }), /handle de imagen/);
});

test("resolve busca el tmdbId con kino.meta cuando el título de bfhd no lo trae", async () => {
  const asked = [];
  const k = fakeKino(async (url, opts) => {
    asked.push(String(url) + (opts && opts.body ? " BODY:" + opts.body : ""));
    const u = new URL(url);
    if (u.pathname === "/api/vod/sources") return new Response(JSON.stringify({ success: true, data: [{ isDirect: true, embedUrl: "/api/vod/direct/movie/550?exp=9999999999&token=x", subtitles: [] }] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  }, { cookieHeader: "bx_web=x" });
  const metaCalls = [];
  k.meta = async (q) => { metaCalls.push(q); return q.title === "Original" ? { ids: { tmdb: 550 } } : null; };
  k.meta.byTitle = true;
  globalThis.kino = k;
  const { resolve } = await import("../plugin.js");
  const ref = "vod:movie::2024:" + encodeURIComponent("Título ES") + ":" + encodeURIComponent("Original") + ":0:ABC:";
  const s = await resolve(ref);
  assert.ok(s.url.includes("/api/vod/direct/movie/550"));
  assert.deepEqual(metaCalls.map((q) => q.title), ["Título ES", "Original"]);
  assert.equal(metaCalls[0].year, 2024);
  assert.equal(metaCalls[0].type, "movie");
  assert.ok(asked.some((a) => a.includes('"tmdbId":"550"')));
});

test("sin fuente y sin bx_humano, un título de bfhd pide activar Full FHD", async () => {
  const k = fakeKino(async () => new Response("{}", { status: 404 }), { cookieHeader: "bx_web=x" });
  k.meta = async () => null; k.meta.byTitle = true; k.appVersion = "0.9.100"; // el aviso de Full FHD solo con Kino 0.9.100+
  k.error = (code, msg, extra) => Object.assign(new Error(msg || code), { kinoCode: code, userMessage: extra && extra.userMessage });
  globalThis.kino = k;
  const { resolve } = await import("../plugin.js");
  await assert.rejects(resolve("vod:tv::2023:" + encodeURIComponent("Nada") + "::0:ABC:"), (e) => e.kinoCode === "unavailable" && /Activar Full FHD/.test(e.userMessage));
});

test("resolve de un episodio usa serverseries/apibettixtv (las series no traen unlimplay ni direct)", async () => {
  const asked = [];
  globalThis.kino = fakeKino(async (url, opts) => {
    asked.push(String(url));
    const u = new URL(url);
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/vod/sources") return json({ success: true, data: [
      { id: "serverseries", embedUrl: "/api/vod/serverseries/tv/1399/1/1", isDirect: false },
      { id: "apibettixtv", embedUrl: "/api/vod/apibettixtv/tv/1399/1/1", isDirect: false },
    ] });
    if (u.pathname.startsWith("/api/vod/serverseries/")) return json({ success: true, streams: [] }); // vacía: pasa a la siguiente
    if (u.pathname.startsWith("/api/vod/apibettixtv/")) return json({ success: true, streams: [
      { url: "/api/vod/hls-proxy?url=a", type: "hls", language: "Castellano" },
      { url: "/api/vod/hls-proxy?url=b", type: "hls", language: "Latino" },
    ] });
    return new Response("{}", { status: 404 });
  }, { cookieHeader: "bx_web=x", audio: "L" });
  const { resolve } = await import("../plugin.js");
  const s = await resolve("vod:tv:1399:2011:" + encodeURIComponent("Game of Thrones") + "::0:ABC::1:1");
  assert.equal(s.url, "https://cinebetix.com/api/vod/hls-proxy?url=b", "el stream Latino del ajuste de audio");
  assert.equal(s.mime, "application/vnd.apple.mpegurl");
  assert.ok(asked.some((a) => a.includes("/api/vod/serverseries/")) && asked.some((a) => a.includes("/api/vod/apibettixtv/")));
});

test("sin sesión, home y search devuelven vacío sin pedir nada; un 401 también queda vacío", async () => {
  let calls = 0;
  globalThis.kino = fakeKino(async () => { calls++; return new Response("{}", { status: 401 }); }, {});
  const P = await import("../plugin.js");
  assert.deepEqual(await P.home(), []);
  assert.deepEqual(await P.search({ q: "matrix" }), []);
  assert.equal(calls, 0, "sin cookie no toca la red");
  globalThis.kino = fakeKino(async () => { calls++; return new Response("{}", { status: 401 }); }, { cookieHeader: "bx_web=vencida" });
  assert.deepEqual(await P.home(), []);
  assert.deepEqual(await P.search({ q: "matrix" }), []);
  assert.ok(calls > 0);
});

test("Verificar abre la ventana mostrando solo el reto (hide de la marca y los textos)", async () => {
  let opts;
  globalThis.kino = { ...fakeKino(async () => new Response("{}", { status: 200 }), {}), visualBrowser: { available: true, open: async (o) => { opts = o; return { status: "done", stored: true }; } } };
  const P = await import("../plugin.js");
  await P.action("verificar");
  assert.deepEqual(opts.hide, ["body > *:not(.contenido)", ".fondo", ".marca", ".eyebrow", ".copia h1", ".copia > p", ".pie"]);
  assert.ok(!opts.hide.some((s) => /desafio|estado|turnstile/i.test(s)), "nunca oculta el reto");
});

// bx_humano que vence dentro de 4 h (el valor lleva "<id>.<exp en s, base 36>.<firma>").
const humanoVivo = () => "bx_humano=h." + (Math.floor(Date.now() / 1000) + 4 * 3600).toString(36) + ".x";

test("con bx_humano, una serie de bfhd reproduce Full FHD: contentId de su temporada, calidad del ajuste, subtítulos", async () => {
  const asked = [];
  const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const exp = (Math.floor(Date.now() / 1000) + 3 * 3600).toString(36);
  globalThis.kino = fakeKino(async (url) => {
    const u = new URL(url); asked.push(u.pathname + u.search);
    if (u.pathname === "/api/bfhd/title") return json({ seasons: [{ season: 1, contentId: "S1" }, { season: 2, contentId: "S2" }] });
    if (u.pathname === "/api/bfhd/play") return json({ id: "S2", episode: 3, qualities: [
      { label: "1080p", height: "1080", url: `/api/bfhd/a/AAA.${exp}.n.x` }, { label: "720p", height: "720", url: `/api/bfhd/a/BBB.${exp}.n.y` },
    ], subtitles: [{ i: 0, ep: 3, lang: "es", name: "Español" }] });
    return json({}, 404);
  }, { cookieHeader: "bx_web=w; " + humanoVivo(), quality: "720p" });
  const { resolve } = await import("../plugin.js");
  const s = await resolve("vod:tv::2024:" + encodeURIComponent("Ciudad de Dios") + "::0:SERIE:" + ":2:3");
  assert.ok(asked.includes("/api/bfhd/play?id=S2&episode=3"), asked.join(" "));
  assert.equal(s.url, `https://cinebetix.com/api/bfhd/a/BBB.${exp}.n.y`);
  assert.equal(s.mime, "video/mp4");
  assert.match(s.headers["User-Agent"], /Mozilla/);
  assert.equal(s.subtitles[0].url, "https://cinebetix.com/api/bfhd/sub?id=S2&episode=3&i=0");
  assert.ok(s.expiresInSeconds > 3 * 3600 - 120 && s.expiresInSeconds <= 3 * 3600);
});

test("sin bx_humano no toca Full FHD; el tmdbId sale de ficha-es y reproduce por vod/sources", async () => {
  const asked = [];
  const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  globalThis.kino = fakeKino(async (url, opts) => {
    const u = new URL(url); asked.push(u.pathname);
    if (u.pathname === "/api/vod/ficha-es") { assert.equal(u.searchParams.get("titulo"), "Matrix"); return json({ encontrado: true, tmdbId: "603" }); }
    if (u.pathname === "/api/vod/sources") { assert.equal(JSON.parse(opts.body).tmdbId, "603"); return json({ data: [{ id: "apibettixtv", embedUrl: "/api/vod/apibettixtv/movie/603" }] }); }
    if (u.pathname.startsWith("/api/vod/apibettixtv/")) return json({ streams: [{ url: "/api/vod/hls-proxy?url=m", type: "hls" }] });
    return json({}, 404);
  }, { cookieHeader: "bx_web=w" });
  const { resolve } = await import("../plugin.js");
  const s = await resolve("vod:movie::1999:Matrix::0:PELI:");
  assert.equal(s.mime, "application/vnd.apple.mpegurl");
  assert.ok(!asked.some((p) => p.startsWith("/api/bfhd/play")), "sin bx_humano no pide bfhd/play");
});

test("un bx_humano vencido cuenta como ausente (no gasta la llamada a bfhd/play)", async () => {
  const asked = [];
  globalThis.kino = fakeKino(async (url) => { asked.push(new URL(url).pathname); return new Response("{}", { status: 404 }); },
    { cookieHeader: "bx_web=w; bx_humano=h." + (Math.floor(Date.now() / 1000) - 10).toString(36) + ".x" });
  const { resolve } = await import("../plugin.js");
  await assert.rejects(resolve("vod:movie::1999:X::0:PELI:"), (e) => /Activar Full FHD/.test(e.userMessage || "") || e.kinoCode === "unavailable");
  assert.ok(!asked.includes("/api/bfhd/play"));
});

test("resolve con sesión vencida: renueva bx_web en oculto y reintenta una vez con la cookie nueva", async () => {
  const store = {}; const sent = []; let captures = 0;
  const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  globalThis.kino = {
    ...fakeKino(async (url, opts) => {
      const ck = (opts && opts.headers && opts.headers.Cookie) || ""; sent.push(ck);
      if (ck !== "bx_web=nueva") return json({}, 401);
      const u = new URL(url);
      if (u.pathname === "/api/vod/sources") return json({ data: [{ id: "apibettixtv", embedUrl: "/api/vod/apibettixtv/movie/550" }] });
      return json({ streams: [{ url: "/api/vod/hls-proxy?url=x", type: "hls" }] });
    }, { cookieHeader: "bx_web=vieja" }),
    storage: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    browser: { captureAll: true, capture: async () => { captures++; return { cookies: { bx_web: "nueva" } }; } },
  };
  const { resolve } = await import("../plugin.js");
  const s = await resolve("vod:movie:550:1999:Fight%20Club::0::");
  assert.equal(captures, 1, "una sola página oculta");
  assert.equal(s.mime, "application/vnd.apple.mpegurl");
  assert.equal(store.bxWeb, "bx_web=nueva");
  assert.match(store.ocultoInfo, /pasó solo/);
  assert.equal(sent[0], "bx_web=vieja");
});

test("la cookie renovada en oculto reemplaza solo bx_web: bx_humano (Full FHD) se conserva", async () => {
  const sent = [];
  const store = { bxWeb: "bx_web=renovada" };
  globalThis.kino = { ...fakeKino(async (url, opts) => { sent.push((opts && opts.headers && opts.headers.Cookie) || ""); return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } }); },
    { cookieHeader: "bx_web=vieja; bx_humano=h.zzzzzz.x" }), storage: { get: (k) => store[k], set: (k, v) => { store[k] = v; } } };
  const P = await import("../plugin.js");
  await P.search({ q: "matrix" });
  assert.equal(sent[0], "bx_web=renovada; bx_humano=h.zzzzzz.x");
});

test("details de una película: póster y fondo de bfhd/title como handles (la ficha abierta desde la pantalla tiene imagen)", async () => {
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  globalThis.kino = fakeKino(async (url) => {
    const u = new URL(url);
    if (u.pathname === "/api/bfhd/title") return json({ title: "Clayface", year: 2026, rating: 7.7, genres: ["Terror"], synopsis: "Un actor…",
      poster: "/api/bfhd/img?id=AB&k=v&w=342", backdrop: "/api/bfhd/img?id=AB&k=b&w=1280" });
    return json({}, 404);
  }, { cookieHeader: "bx_web=x" });
  const { details } = await import("../plugin.js");
  const d = await details("vod:movie::2026:Clayface::0:AB12CD34EF56AB12CD34EF56AB12CD34:");
  assert.deepEqual(d.backdrop, { source: "plugin", handle: "/api/bfhd/img?id=AB&k=b&w=1280" });
  assert.deepEqual(d.poster, { source: "plugin", handle: "/api/bfhd/img?id=AB&k=v&w=342" });
  assert.equal(d.year, "2026"); assert.equal(d.rating, 7.7); assert.deepEqual(d.genres, ["Terror"]);
  assert.equal(await details("live:abc"), null, "solo títulos VOD");
});

test("image(): el fondo (k=b) se pide hasta 780 px; un póster sigue en 500", async () => {
  const asked = [];
  globalThis.kino = fakeKino(async (url) => { asked.push(String(url)); return { status: 200, headers: { "content-type": "image/jpeg" }, base64: () => "QUJD" }; }, { cookieHeader: "bx_web=x" });
  const { image } = await import("../plugin.js");
  await image({ handle: "/api/bfhd/img?id=AB&k=b&w=1280" });
  await image({ handle: "/api/bfhd/img?id=AB&k=v&w=1280" });
  assert.match(asked[0], /k=b&w=780$/); assert.match(asked[1], /k=v&w=500$/);
});
