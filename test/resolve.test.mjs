// Task 4 — episodes + resolve + router + sign.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../sdk/validate.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourcesFix = readFileSync(join(root, "test/fixtures/sources-movie.json"), "utf8");
const unlimFix = readFileSync(join(root, "test/fixtures/unlimplay.json"), "utf8");
const titleFix = JSON.parse(readFileSync(join(root, "test/fixtures/title-series.json"), "utf8"));
const titleRaw = JSON.stringify(titleFix);
const CID = titleFix.id;

function server() {
  const asked = [];
  const fetchImpl = async (url, opts) => {
    asked.push(String(url) + (opts && opts.body ? " BODY:" + opts.body : ""));
    const u = new URL(url);
    if (u.pathname === "/api/vod/sources") return new Response(sourcesFix, { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname.startsWith("/api/vod/unlimplay/")) return new Response(unlimFix, { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/bfhd/title") return new Response(titleRaw, { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/bfhd/search") return new Response(JSON.stringify({ items: [{ id: CID, tmdbId: titleFix.tmdbId, isSeries: true, type: "tv", title: titleFix.title }] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, asked };
}
async function run(fn, args, config, fetchImpl) {
  const r = await validate(root, { run: fn, args, config, fetchImpl });
  assert.deepEqual(r.problems, []);
  return r.output;
}

const enc = encodeURIComponent;
const movieRef = "vod:movie:1368337:2026:" + enc("La Odisea") + ":" + enc("The Odyssey") + ":0:";
const seriesRef = "vod:tv:2316:2005:" + enc("The Office") + "::0:" + CID;

test("resolve of a movie returns a signed mp4 stream with subtitles", async () => {
  const { fetchImpl, asked } = server();
  const s = await run("resolve", [movieRef], {}, fetchImpl);
  assert.equal(s.mime, "application/vnd.apple.mpegurl");
  assert.ok(s.url.startsWith("https://api-tv.cinebetix.com/api/vod/hls-proxy"), "HLS por el relay en api-tv");
  assert.ok(s.signing, "firmado por petición (sign())");
  assert.ok(Array.isArray(s.subtitles) && s.subtitles.length >= 1, "trae subtítulos");
  assert.ok(asked.some((u) => u.includes("/api/vod/sources")));
});

test("resolve of a ref without tmdbId errors (unavailable)", async () => {
  const { fetchImpl } = server();
  const r = await validate(root, { run: "resolve", args: ["vod:movie:::::0:"], config: {}, fetchImpl });
  assert.ok(r.problems.some((p) => /unavailable/.test(p)) || r.output == null, "falla claro, no crash");
});

test("episodes lists a series' episodes with per-episode refs", async () => {
  const { fetchImpl, asked } = server();
  const out = await run("episodes", [seriesRef], {}, fetchImpl);
  assert.ok(Array.isArray(out.episodes) && out.episodes.length >= 2);
  assert.ok(out.episodes[0].ref.endsWith(":1:1"), "ref de episodio con :season:number");
  assert.ok(asked.some((u) => u.includes("/api/bfhd/title") && u.includes(CID)));
});

test("episodes of a movie is empty", async () => {
  const { fetchImpl } = server();
  const out = await run("episodes", [movieRef], {}, fetchImpl);
  assert.deepEqual(out.episodes, []);
});

test("resolve of an episode asks vod/sources with season and episode", async () => {
  const { fetchImpl, asked } = server();
  const s = await run("resolve", [seriesRef + ":1:2"], {}, fetchImpl);
  assert.equal(s.mime, "application/vnd.apple.mpegurl");
  assert.ok(asked.some((u) => u.includes("/api/vod/sources") && /"season":1/.test(u) && /"episode":2/.test(u)), "body con season/episode");
});

test("resolve routes a dorama: ref to the dorama resolver (stub here)", async () => {
  const { fetchImpl } = server();
  const r = await validate(root, { run: "resolve", args: ["dorama:ep:db_1:1"], config: {}, fetchImpl });
  assert.ok(r.problems.some((p) => /stub: resolveDorama|unavailable/.test(p)) || r.output == null, "despacha a resolveDorama");
});

test("sign() returns the app headers with the key (via kino.secret)", async () => {
  globalThis.kino = { secret: (n) => "KEY:" + n, error: (c, m) => Object.assign(new Error(m), { kinoCode: c }), config: { get: () => undefined } };
  const mod = await import("../plugin.js");
  const r = await mod.sign({ url: "https://api-tv.cinebetix.com/x", kind: "playlist", ref: "vod:movie:1", context: "1" });
  assert.equal(r.headers["X-Bettix-Key"], "KEY:apiKey");
  assert.equal(r.headers["X-Bettix-App"], "play/8");
});
