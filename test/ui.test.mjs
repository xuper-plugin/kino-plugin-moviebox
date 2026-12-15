// Task 8 — pantalla, historial (Seguir viendo), settings, widget. screen/screenEvent por import directo
// (validate.run no los corre; el árbol se valida aparte con `node sdk/run.mjs . screen`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const homeFix = readFileSync(join(root, "test/fixtures/vod-home.json"), "utf8");
const eventosFix = readFileSync(join(root, "test/fixtures/eventos.json"), "utf8");
const marcadoresFix = readFileSync(join(root, "test/fixtures/marcadores.json"), "utf8");
const seccionFix = readFileSync(join(root, "test/fixtures/seccion.json"), "utf8");

function fakeKino() {
  const store = {};
  return {
    fetch: async (url) => {
      const u = new URL(url);
      if (u.pathname === "/api/vod/home") return new Response(homeFix, { status: 200, headers: { "content-type": "application/json" } });
      if (u.pathname === "/api/bfhd/seccion") return new Response(seccionFix, { status: 200, headers: { "content-type": "application/json" } });
      if (u.pathname === "/deportes/eventos.json") return new Response(eventosFix, { status: 200, headers: { "content-type": "application/json" } });
      if (u.pathname === "/deportes/marcadores.json") return new Response(marcadoresFix, { status: 200, headers: { "content-type": "application/json" } });
      return new Response("{}", { status: 200 });
    },
    secret: (n) => n,
    error: (c, m) => Object.assign(new Error(m), { kinoCode: c }),
    config: { get: (k) => (k === "cookieHeader" ? "bx_web=test" : undefined) }, // sesión verificada por defecto
    storage: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    log: () => {},
  };
}
globalThis.kino = fakeKino();
const plugin = await import("../plugin.js");

test("screen returns a Scaffold root (immersive context)", async () => {
  const node = await plugin.screen({ caps: ["immersive"], insets: { top: 37, bottom: 24, left: 0, right: 0 } });
  assert.equal(node.type, "Scaffold");
  assert.equal(node.immersive, true);
  assert.ok(node.body && node.body.type === "Stack");
});

test("screenEvent open loads the first section (Inicio/explorar) con filas", async () => {
  const r = await plugin.screenEvent({ name: "open", state: {} });
  assert.equal(r.state.tab, "explorar");
  assert.ok(r.state.data && Array.isArray(r.state.data.rails) && r.state.data.hero.length >= 1);
});

test("sin cookie, una pestaña pide verificación humana (needsAuth, sin fetch)", async () => {
  const saved = globalThis.kino.config;
  globalThis.kino.config = { get: () => undefined }; // sin sesión
  try {
    const r = await plugin.screenEvent({ name: "open", state: {} });
    assert.equal(r.state.needsAuth, true);
    assert.equal(r.state.data, null);
    assert.equal(r.state.error, false);
  } finally { globalThis.kino.config = saved; }
});

test("screenEvent tab series carga filas desde bfhd/seccion", async () => {
  const r = await plugin.screenEvent({ name: "tab", arg: "series", state: {} });
  assert.equal(r.state.tab, "series");
  assert.ok(r.state.data.rails.some((x) => /Recién agregados|Nuevos episodios/.test(x.title)), "filas curadas de la sección");
});

test("screenEvent deportes tab loads sports events", async () => {
  const r = await plugin.screenEvent({ name: "tab", arg: "deportes", state: {} });
  assert.equal(r.state.tab, "deportes");
  assert.ok(r.state.data && Array.isArray(r.state.data.eventos) && r.state.data.eventos.length >= 1);
});

test("screenEvent tab to envivo loads live channels", async () => {
  const r = await plugin.screenEvent({ name: "tab", arg: "envivo", state: {} });
  assert.equal(r.state.tab, "envivo");
  assert.ok(r.state.data && r.state.data.live === true);
});

test("widget returns up to 6 movie items", async () => {
  const w = await plugin.widget();
  assert.equal(w.title, "MovieBox");
  assert.ok(Array.isArray(w.items) && w.items.length >= 1 && w.items.length <= 6);
});

test("history roundtrip: add then recentRow returns a row", async () => {
  globalThis.kino = fakeKino();
  const { _t } = await import("../plugin.js");
  assert.equal(await _t.recentRow(), null, "vacío al inicio");
  _t.historyAdd({ id: "1368337", ref: "vod:movie:1368337:2026::0:", title: "La Odisea", kind: "movie", year: "2026" });
  const row = await _t.recentRow();
  assert.ok(row && row.id === "seen" && row.items.length === 1);
  assert.equal(row.items[0].title, "La Odisea");
});

test("settings default audio is L", async () => {
  const { _t } = await import("../plugin.js");
  assert.equal(_t.audioPref(), "L");
});
