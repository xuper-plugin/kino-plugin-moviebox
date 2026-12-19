// The Telegram welcome and floating button (inlined telegram.js, golden copy in _standard/src/std) behind the owner's switch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkScreenTree, checkScreenAnswer } from "../sdk/screen.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const homeFix = readFileSync(join(root, "test/fixtures/vod-home.json"), "utf8");
const CONFIG = "https://raw.githubusercontent.com/xuper-plugin/kino-assets/main/config.json";
const TG = "https://t.me/Kinoapptv";
const ON = { enabled: true, welcome: true, button: true, welcomeVersion: 1, url: TG,
  imageTv: "https://raw.githubusercontent.com/xuper-plugin/kino-assets/main/telegram/welcome-tv.jpg",
  imagePhone: "https://raw.githubusercontent.com/xuper-plugin/kino-assets/main/telegram/welcome-phone.jpg", exclude: [] };

let cookie = "bx_web=test";
let telegram = ON;
function install() {
  const store = {};
  globalThis.kino = {
    fetch: async (url) => {
      if (String(url) === CONFIG) return telegram ? new Response(JSON.stringify({ telegram }), { status: 200 }) : new Response("no", { status: 503 });
      return new Response(new URL(url).pathname === "/api/vod/home" ? homeFix : "{}", { status: 200, headers: { "content-type": "application/json" } });
    },
    secret: (n) => n,
    error: (c, m) => Object.assign(new Error(m), { kinoCode: c }),
    config: { get: (k) => (k === "cookieHeader" ? cookie : undefined) },
    storage: { get: (k) => (k in store ? store[k] : null), set: (k, v) => { store[k] = v; }, remove: (k) => { delete store[k]; } },
    log: () => {},
  };
}
install();
const plugin = await import("../plugin.js");

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const TITLE = "Vas a salir al grupo de Telegram oficial de Kino";
const seen = () => JSON.parse(kino.storage.get("tgSeen") || "null");
const clean = (t) => checkScreenTree(JSON.parse(JSON.stringify(t)), "es", undefined, { apiVersion: manifest.apiVersion }).dropped;
const fresh = (cfg = ON, ck = "bx_web=test") => { telegram = cfg; cookie = ck; install(); };

test("switch on: the home IS the welcome until Continuar, then the home with the FAB", async () => {
  fresh();
  const a = await plugin.screenEvent({ name: "open", state: {}, device: "phone" });
  assert.ok(!(a.ui || []).some((o) => o.open), "no pop-up");
  assert.equal(a.state.tg.welcome, true);
  assert.equal(seen(), null, "not marked at open");
  const w = await plugin.screen({ state: a.state, device: "phone" });
  assert.equal(w.body.key, "tgWelcome");
  assert.ok(!w.floatingActionButton);
  assert.deepEqual(clean(w), []);
  const c = await plugin.screenEvent({ name: "tgJoin", arg: "close", state: a.state });
  assert.equal(c.state.tg.welcome, false);
  assert.equal(seen().v, 1);
  const home = await plugin.screen({ state: { ...a.state, ...c.state }, device: "phone" });
  assert.equal(home.floatingActionButton.key, "tgFab");
  assert.deepEqual(home.floatingActionButton.onPressed, { go: { url: { href: TG, title: TITLE } } });
  assert.deepEqual(clean(home), []);
  assert.equal((await plugin.screenEvent({ name: "open", state: {}, device: "phone" })).state.tg.welcome, false, "never again");
});

test("join opens the group with Kino's sheet text and marks seen", async () => {
  fresh();
  const a = await plugin.screenEvent({ name: "open", state: {}, device: "phone" });
  const j = await plugin.screenEvent({ name: "tgJoin", arg: "join", state: a.state });
  assert.deepEqual(j.go, { url: { href: TG, title: TITLE } });
  assert.equal(j.state.tg.welcome, false);
  assert.equal(seen().v, 1);
  assert.deepEqual(checkScreenAnswer(JSON.parse(JSON.stringify(j)), "es", {}).dropped, []);
});

test("TV: 16:9 picture, Continuar focused, nothing dropped", async () => {
  fresh();
  const a = await plugin.screenEvent({ name: "open", state: {}, device: "tv" });
  const w = await plugin.screen({ state: a.state, device: "tv" });
  assert.equal(w.body.key, "tgWelcome");
  assert.equal(nodes(w).find((n) => n.key === "tgWelcomeImage").aspect, "16:9");
  assert.equal(nodes(w).find((n) => n.key === "tgClose").autofocus, true);
  assert.deepEqual(clean(w), []);
});

test("switch off, config unreadable, a title from outside, settings, or the Verificar panel: nothing", async () => {
  for (const cfg of [{ ...ON, enabled: false }, null]) {
    fresh(cfg);
    const a = await plugin.screenEvent({ name: "open", state: {}, device: "phone" });
    assert.ok(!a.state.tg);
    assert.ok(!nodes(await plugin.screen({ state: a.state, device: "phone" })).some((n) => n.type === "FloatingActionButton" || n.key === "tgWelcome"));
  }
  fresh();
  assert.equal((await plugin.screenEvent({ name: "open", state: {}, route: { name: "main", args: { id: "1" } } })).state.tg.welcome, false);
  fresh();
  const a = await plugin.screenEvent({ name: "open", state: {}, device: "phone" });
  const s = await plugin.screen({ state: a.state, route: { name: "settings" } });
  assert.ok(!nodes(s).some((n) => n.type === "FloatingActionButton" || n.key === "tgWelcome"));
  fresh(ON, ""); // no session: the paywall goes first, the switch is not read
  const p = await plugin.screenEvent({ name: "open", state: {}, device: "phone" });
  assert.equal(p.state.needsAuth, true);
  assert.ok(p.state.tg === undefined);
  assert.ok(!nodes(await plugin.screen({ state: { ...p.state, tg: { fab: true, welcome: true, url: TG, img: ON.imagePhone } }, device: "phone" })).some((n) => n.type === "FloatingActionButton" || n.key === "tgWelcome"));
});
