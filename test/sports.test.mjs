// Task 7 — datos de Deportes (eventos + marcadores en vivo) para la pantalla. Helpers internos (_t).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const eventosFix = readFileSync(join(root, "test/fixtures/eventos.json"), "utf8");
const marcadoresFix = readFileSync(join(root, "test/fixtures/marcadores.json"), "utf8");

globalThis.kino = {
  fetch: async (url) => {
    const u = new URL(url);
    if (u.pathname === "/deportes/eventos.json") return new Response(eventosFix, { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/deportes/marcadores.json") return new Response(marcadoresFix, { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  },
  secret: (n) => n,
  error: (c, m) => Object.assign(new Error(m), { kinoCode: c }),
  config: { get: () => undefined },
};
const { _t } = await import("../plugin.js");

test("sportsData parses events with teams, league and links", async () => {
  const d = await _t.sportsData();
  assert.ok(Array.isArray(d.eventos) && d.eventos.length >= 1);
  const e = d.eventos[0];
  assert.equal(e.matchId, "Y9982BGG");
  assert.equal(e.local, "U. Católica");
  assert.ok(e.deporte && e.liga);
  assert.ok(Array.isArray(e.enlaces) && e.enlaces.length >= 1, "trae enlaces a canales");
});

test("sportsData merges the live score by matchId", async () => {
  const d = await _t.sportsData();
  const e = d.eventos.find((x) => x.matchId === "Y9982BGG");
  assert.ok(e.marcador, "evento con marcador");
  assert.equal(e.marcador.local, 2);
  assert.equal(e.marcador.visitante, 1);
});
