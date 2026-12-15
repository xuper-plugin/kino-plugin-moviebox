// Task 3 — VOD home/search/browse a través del harness de validate (mock de kino.fetch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../sdk/validate.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const homeFix = readFileSync(join(root, "test/fixtures/vod-home.json"), "utf8");
const searchFix = readFileSync(join(root, "test/fixtures/search-odisea.json"), "utf8");

function server() {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    const u = new URL(url);
    if (u.pathname === "/api/vod/home") return new Response(homeFix, { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/bfhd/search") return new Response(searchFix, { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, asked };
}
async function run(fn, args, config, fetchImpl) {
  const r = await validate(root, { run: fn, args, config: { cookieHeader: "bx_web=test", ...config }, fetchImpl });
  assert.deepEqual(r.problems, []);
  return r.output;
}

test("home returns rows from the shelves, with a series row", async () => {
  const { fetchImpl } = server();
  const rows = await run("home", [], {}, fetchImpl);
  assert.ok(Array.isArray(rows) && rows.length >= 2, "al menos 2 filas");
  assert.ok(rows.every((r) => r.id && r.title && Array.isArray(r.items) && r.items.length));
  const series = rows.find((r) => r.title === "Series Completas");
  assert.ok(series, "fila Series Completas");
  assert.equal(series.items[0].kind, "series");
});

test("search maps bfhd/search items and hits cinebetix.com", async () => {
  const { fetchImpl, asked } = server();
  const out = await run("search", ["odisea"], {}, fetchImpl);
  const items = out.items || out;
  assert.ok(Array.isArray(items) && items.length >= 1);
  assert.equal(items[0].kind, "movie");
  assert.ok(items[0].ref.startsWith("vod:movie:"));
  assert.ok(asked.some((u) => u.includes("cinebetix.com/api/bfhd/search") && u.includes("odisea")), "pega a cinebetix.com");
});

test("browse pages a q: ref over search (no next under 30 results)", async () => {
  const { fetchImpl } = server();
  const page = await run("browse", ["q:odisea"], {}, fetchImpl);
  assert.ok(Array.isArray(page.items) && page.items.length >= 1);
  assert.ok(page.next == null, "sin next con <30 resultados (null o undefined)");
});

test("home caps a shelf to at most 30 items (big catalog)", async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: "gdrive-" + i, tmdbId: String(1000 + i), type: "movie", title: "Peli " + i, year: "2026", poster: "https://image.tmdb.org/p/x.jpg" }));
  const bigHome = JSON.stringify({ success: true, data: { shelves: [{ title: "Enorme", type: "movie", items: many }] } });
  const fetchImpl = async (url) => new URL(url).pathname === "/api/vod/home"
    ? new Response(bigHome, { status: 200, headers: { "content-type": "application/json" } })
    : new Response("{}", { status: 404 });
  const rows = await run("home", [], {}, fetchImpl);
  assert.ok(rows[0].items.length <= 30, "fila capada (<=30), fue " + rows[0].items.length);
});
