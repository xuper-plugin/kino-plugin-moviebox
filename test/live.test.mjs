// Task 6 — TV en vivo: canales de cinebetix.com/api/channels (webPlayable), relay/magis abiertos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../sdk/validate.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const channelsFix = readFileSync(join(root, "test/fixtures/channels.json"), "utf8");
const fix = JSON.parse(channelsFix);
const dazn = fix.data.liveColumnList[0].liveAddressList[0]; // DAZN, playUrl relay

function server() {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    const u = new URL(url);
    if (u.pathname === "/api/channels") return new Response(channelsFix, { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, asked };
}
async function run(fn, args, config, fetchImpl) {
  const r = await validate(root, { run: fn, args, config, fetchImpl });
  assert.deepEqual(r.problems, []);
  return r.output;
}

test("liveCategories returns the channel columns", async () => {
  const out = await run("liveCategories", [], {}, server().fetchImpl);
  const cats = Array.isArray(out) ? out : out.categories;
  assert.ok(cats.some((c) => c.id === "deportes" && c.genre === "deportes"));
});

test("liveChannels lists webPlayable channels of a category with live: refs", async () => {
  const { fetchImpl, asked } = server();
  const out = await run("liveChannels", [{ categoryId: "deportes", cursor: null }], {}, fetchImpl);
  const items = Array.isArray(out) ? out : out.items;
  assert.ok(items.length >= 1);
  assert.equal(items[0].id, dazn.channelCode);
  assert.equal(items[0].ref, "live:" + encodeURIComponent(dazn.channelCode));
  assert.ok(items[0].logo, "con logo");
  assert.ok(asked.some((u) => u.includes("cinebetix.com/api/channels")));
});

test("resolve of a channel re-fetches /api/channels and returns the fresh playUrl", async () => {
  const { fetchImpl } = server();
  const s = await run("resolve", ["live:" + encodeURIComponent(dazn.channelCode)], {}, fetchImpl);
  assert.equal(s.mime, "application/vnd.apple.mpegurl");
  assert.equal(s.url, "https://cinebetix.com" + dazn.playUrl);
});

test("resolve of an unknown channel is not_found", async () => {
  const { fetchImpl } = server();
  const r = await validate(root, { run: "resolve", args: ["live:" + encodeURIComponent("nope_zzz")], config: {}, fetchImpl });
  assert.ok(r.problems.some((p) => /not_found/.test(p)) || r.output == null);
});

test("liveSearch filters channels by name", async () => {
  const out = await run("liveSearch", ["dazn"], {}, server().fetchImpl);
  const items = Array.isArray(out) ? out : out.items;
  assert.ok(items.length >= 1 && items.every((c) => /dazn/i.test(c.title)));
});
