// Task 5 — doramas (DramaBx): catálogo (filas de pantalla), episodios y resolve (302 -> MP4 CDN).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../sdk/validate.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const detailFix = readFileSync(join(root, "test/fixtures/dramabx-detail.json"), "utf8");
const catFix = JSON.parse(readFileSync(join(root, "test/fixtures/dramabx-catalog.json"), "utf8"));
const CDN = "https://hwztvideo.dramaboxdb.com/x/568932236.1080p.mp4?Expires=9999999999";

function server() {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    const u = new URL(url);
    if (u.pathname === "/api/dramabx/detail") return new Response(detailFix, { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/dramabx/catalog.json") return new Response(JSON.stringify(catFix), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/dramabx/stream.m3u8") return new Response(null, { status: 302, headers: { location: CDN } });
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, asked };
}
async function run(fn, args, config, fetchImpl) {
  const r = await validate(root, { run: fn, args, config, fetchImpl });
  assert.deepEqual(r.problems, []);
  return r.output;
}

test("episodes of a dorama lists chapters with dorama:ep refs", async () => {
  const { fetchImpl, asked } = server();
  const out = await run("episodes", ["dorama:db_41000102982"], {}, fetchImpl);
  assert.ok(Array.isArray(out.episodes) && out.episodes.length >= 2);
  assert.equal(out.episodes[0].ref, "dorama:ep:db_41000102982:1");
  assert.ok(asked.some((u) => u.includes("/api/dramabx/detail") && u.includes("db_41000102982")));
});

test("resolve of a dorama chapter follows the 302 to the CDN mp4 (header-free)", async () => {
  const { fetchImpl, asked } = server();
  const s = await run("resolve", ["dorama:ep:db_41000102982:1"], {}, fetchImpl);
  assert.equal(s.mime, "video/mp4");
  assert.equal(s.url, CDN);
  assert.ok(asked.some((u) => u.includes("/api/dramabx/stream.m3u8") && u.includes("chapter=1")));
});

test("doramaItem/doramasRows map the catalog shelves (series cards)", async () => {
  globalThis.kino = { fetch: async () => new Response("{}", { status: 200 }), secret: (n) => n, error: (c, m) => Object.assign(new Error(m), { kinoCode: c }), config: { get: () => undefined } };
  const { _t } = await import("../plugin.js");
  const it = _t.doramaItem(catFix.shelves[0].items[0]);
  assert.equal(it.kind, "series");
  assert.equal(it.ref, "dorama:db_41000102982");
  assert.ok(it.poster && it.poster.startsWith("http"));
});
