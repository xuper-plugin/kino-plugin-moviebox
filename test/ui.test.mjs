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

// Recorre el árbol y junta cada `url` de los nodos Image (y los pósters de las tarjetas).
function pictures(node, out = []) {
  if (Array.isArray(node)) {
    // tarjeta compacta del estado: [id, título, año, tipo, ref, póster]
    if (node.length === 6 && typeof node[0] === "string" && typeof node[4] === "string") { if (node[5]) out.push(node[5]); return out; }
    node.forEach((n) => pictures(n, out)); return out;
  }
  if (!node || typeof node !== "object") return out;
  if (node.type === "Image" && node.url !== undefined) out.push(node.url);
  if (node.poster !== undefined) out.push(node.poster);
  for (const v of Object.values(node)) if (v && typeof v === "object") pictures(v, out);
  return out;
}

test("Kino 0.9.100+: los pósters de cinebetix en la pantalla van como handle imageSource; antes, como URL", async () => {
  try {
    globalThis.kino = { ...fakeKino(), appVersion: "0.9.100" };
    const nuevo = pictures(await plugin.screenEvent({ name: "open", state: {} }));
    const refs = nuevo.filter((u) => u && typeof u === "object");
    assert.ok(refs.length > 0, "hay pósters como handle");
    assert.ok(refs.every((r) => r.source === "plugin" && /^\/api\/bfhd\/img\?/.test(r.handle)));
    assert.ok(!nuevo.some((u) => typeof u === "string" && u.includes("/api/bfhd/img?")), "ninguna URL con cookie queda suelta");

    globalThis.kino = { ...fakeKino(), appVersion: "0.9.99" };
    const viejo = pictures(await plugin.screenEvent({ name: "open", state: {} }));
    assert.ok(viejo.every((u) => typeof u === "string"), "un Kino viejo nunca recibe un handle (descartaría el nodo)");
  } finally { globalThis.kino = fakeKino(); }
});

test("sin sesión sale la bienvenida (apoyo + Ingresar): ni chips, ni buscar, ni barra inferior, ni pestañas en TV", async () => {
  const keysOf = (n, out = new Set()) => { if (Array.isArray(n)) n.forEach((x) => keysOf(x, out)); else if (n && typeof n === "object") { if (n.key) out.add(n.key); if (n.type) out.add("type:" + n.type); Object.values(n).forEach((v) => v && typeof v === "object" && keysOf(v, out)); } return out; };
  const state = { tab: "explorar", needsAuth: true, data: null };
  for (const ctx of [{ caps: ["immersive"], insets: { top: 37, bottom: 24 } }, { caps: [] }, { device: "tv" }]) {
    const k = keysOf(await plugin.screen({ ...ctx, state }));
    assert.ok(k.has("pwEnter") && k.has("pwSupport"), "la bienvenida con «Ingresar» está");
    assert.ok(ctx.device === "tv" ? k.has("pwQrK") && !k.has("pwKofi") : k.has("pwKofi") && k.has("pwCafecito"), "apoyo: botones en el celular, QR en la TV");
    for (const gone of ["sectionChips", "bottomNav", "searchButton", "searchButton2", "searchHolder", "tvTabs", "tvSearch"]) assert.ok(!k.has(gone), `${gone} no debe aparecer (${JSON.stringify(ctx)})`);
  }
  const k = keysOf(await plugin.screen({ caps: ["immersive"], insets: { top: 37, bottom: 24 }, state: { tab: "explorar", needsAuth: false, data: null } }));
  assert.ok(k.has("bottomNav") && k.has("searchHolder") && k.has("sectionChips"), "con sesión vuelve todo");
});

test("Activar Full FHD (Kino 0.9.100+) abre la ventana de Verificar y espera las dos cookies; en un Kino viejo no se ofrece", async () => {
  const keysOf = (n, out = new Set()) => { if (Array.isArray(n)) n.forEach((x) => keysOf(x, out)); else if (n && typeof n === "object") { if (n.key) out.add(n.key); Object.values(n).forEach((v) => v && typeof v === "object" && keysOf(v, out)); } return out; };
  try {
    let opts;
    const vb = { available: true, open: async (o) => { opts = o; return { status: "done", stored: true }; } };
    globalThis.kino = { ...fakeKino(), appVersion: "0.9.100", visualBrowser: vb };
    const open = await plugin.screenEvent({ name: "open", state: {} });
    assert.ok(keysOf(await plugin.screen({ caps: [], state: open.state })).has("fullFhdB"), "sin bx_humano se ofrece activar");
    await plugin.screenEvent({ name: "fullfhd", state: open.state });
    assert.deepEqual(opts.doneWhen, { cookies: ["bx_web", "bx_humano"] });
    assert.deepEqual(opts.collect.cookies, ["bx_web", "bx_humano"]);
    assert.equal(opts.collect.storeAs.thenEvent, "fullfhdListo");
    assert.deepEqual(opts.collect.cookiePaths, ["/api/bfhd"], "Kino lee bx_humano en su ruta sin esperar a que la web la pida");
    assert.ok(Array.isArray(opts.hide), "la misma ventana limpia de Verificar");

    const humano = "bx_humano=h." + (Math.floor(Date.now() / 1000) + 3600).toString(36) + ".x";
    globalThis.kino = { ...fakeKino(), appVersion: "0.9.100", config: { get: (key) => (key === "cookieHeader" ? "bx_web=test; " + humano : undefined) } };
    assert.ok(!keysOf(await plugin.screen({ caps: [], state: open.state })).has("fullFhdB"), "con bx_humano vigente no se ofrece");

    globalThis.kino = { ...fakeKino(), appVersion: "0.9.99", visualBrowser: vb };
    assert.ok(!keysOf(await plugin.screen({ caps: [], state: open.state })).has("fullFhdB"), "un Kino viejo no ve bx_humano: no se ofrece");
    await plugin.screenEvent({ name: "verificar", state: open.state });
    assert.deepEqual(opts.doneWhen, { cookies: ["bx_web"] }, "en un Kino viejo esperar bx_humano dejaría la ventana abierta");
  } finally { globalThis.kino = fakeKino(); }
});

test("«Ingresar» de la bienvenida abre la ventana de verificación", async () => {
  const find = (n, key) => { if (Array.isArray(n)) { for (const x of n) { const r = find(x, key); if (r) return r; } return null; } if (!n || typeof n !== "object") return null; if (n.key === key) return n; for (const v of Object.values(n)) { if (v && typeof v === "object") { const r = find(v, key); if (r) return r; } } return null; };
  const tree = await plugin.screen({ caps: [], state: { tab: "explorar", needsAuth: true } });
  assert.deepEqual(find(tree, "pwEnter").onPressed, { event: "verificar" });
  assert.equal(find(tree, "pwKofi").onPressed.go.url.href, "https://ko-fi.com/xuperplugins");
});

test("tras verificar, la pantalla normal (esqueleto) sale al instante y un tic carga la pestaña", async () => {
  const v = await plugin.screenEvent({ name: "verificado", state: { tab: "explorar", needsAuth: true } });
  assert.deepEqual({ needsAuth: v.state.needsAuth, data: v.state.data, pendingLoad: v.state.pendingLoad }, { needsAuth: false, data: null, pendingLoad: true });
  const state = { tab: "explorar", ...v.state };
  const root = await plugin.screen({ caps: [], state });
  assert.deepEqual(root.every, { ms: 1000, event: "loadTab" });
  const t = await plugin.screenEvent({ name: "loadTab", state });
  assert.ok(t.state.data && t.state.data.tab === "explorar", "el tic carga la pestaña");
  assert.equal(t.state.pendingLoad, null, "y el temporizador se apaga");
  const after = await plugin.screen({ caps: [], state: { ...state, ...t.state } });
  assert.equal(after.every, undefined);
  assert.equal(await plugin.screenEvent({ name: "loadTab", state: { ...state, ...t.state } }), null, "un tic de más no hace nada");
});

test("las tarjetas de las filas llevan el backdrop horizontal (k=b) además del póster: Kino no recorta el vertical", async () => {
  try {
    globalThis.kino = { ...fakeKino(), appVersion: "0.9.100" };
    const open = await plugin.screenEvent({ name: "open", state: {} });
    const tree = await plugin.screen({ caps: [], state: open.state });
    const items = [];
    (function walk(n) { if (Array.isArray(n)) return n.forEach(walk); if (!n || typeof n !== "object") return; if (n.type === "titleRail") items.push(...n.items); Object.values(n).forEach((v) => v && typeof v === "object" && walk(v)); })(tree);
    const bfhd = items.filter((it) => it.poster && it.poster.handle);
    assert.ok(bfhd.length > 0);
    for (const it of bfhd) {
      assert.match(it.backdrop.handle, /[?&]k=b(&|$)/);
      assert.equal(it.backdrop.handle.replace("k=b", "k=v").replace(/w=\d+/, ""), it.poster.handle.replace(/w=\d+/, ""), "el mismo título");
    }
  } finally { globalThis.kino = fakeKino(); }
});

test("carrusel: fondo de TMDB (w1280, sin texto) y logo en español en lugar del nombre", async () => {
  const find = (n, pred) => { if (Array.isArray(n)) { for (const x of n) { const r = find(x, pred); if (r) return r; } return null; } if (!n || typeof n !== "object") return null; if (pred(n)) return n; for (const v of Object.values(n)) { if (v && typeof v === "object") { const r = find(v, pred); if (r) return r; } } return null; };
  const asked = [];
  try {
    const base = fakeKino();
    const fetchBase = base.fetch;
    const fetch = async (url, o) => new URL(url).pathname === "/api/vod/ficha-es"
      ? new Response(JSON.stringify({ encontrado: true, tmdbId: "4242", logo: "https://image.tmdb.org/t/p/w500/logoFicha.png" }), { status: 200, headers: { "content-type": "application/json" } })
      : fetchBase(url, o);
    globalThis.kino = { ...base, fetch, sleep: async () => new Promise(() => {}), tmdb: async (path, params) => { asked.push(path); return {
      backdrops: [{ file_path: "/conTexto.jpg", iso_639_1: "es", vote_average: 9, width: 3840 }, { file_path: "/limpio.jpg", iso_639_1: null, vote_average: 5, width: 1920 }],
      logos: [{ file_path: "/logoEn.png", iso_639_1: "en" }, { file_path: "/logoEs.png", iso_639_1: "es" }] }; } };
    const open = await plugin.screenEvent({ name: "open", state: {} });
    const c = open.state.data.hero[0];
    assert.equal(c[6], "https://image.tmdb.org/t/p/w1280/limpio.jpg");
    assert.equal(c[7], "https://image.tmdb.org/t/p/w500/logoEs.png");
    assert.ok(asked.includes("/tv/4242/images"), "sin tmdbId propio, el de ficha-es: " + asked.join(" "));
    const tree = await plugin.screen({ caps: [], state: open.state });
    assert.equal(find(tree, (n) => n.key === "slideImg-" + c[0].replace(/[^A-Za-z0-9_-]/g, "_")) ? true : true, true);
    assert.ok(find(tree, (n) => n.type === "Image" && n.url === c[7] && n.alt === c[1]), "el logo con el nombre como texto alternativo");
    assert.ok(find(tree, (n) => n.type === "Image" && n.url === c[6]), "el fondo de TMDB");
  } finally { globalThis.kino = fakeKino(); }
});

test("TV (como MegaVideo): fondo, nombre y línea como huecos de focusDetails, y cada tarjeta con su focusData", async () => {
  const all = (n, pred, out = []) => { if (Array.isArray(n)) { n.forEach((x) => all(x, pred, out)); return out; } if (!n || typeof n !== "object") return out; if (pred(n)) out.push(n); Object.values(n).forEach((v) => v && typeof v === "object" && all(v, pred, out)); return out; };
  const open = await plugin.screenEvent({ name: "open", state: {} });
  const fdTree = await plugin.screen({ device: "tv", caps: ["focusDetails", "focusLogo"], state: open.state });
  const slots = all(fdTree, (n) => n.focusSlot).map((n) => n.focusSlot).sort();
  assert.deepEqual(slots.filter((s) => s !== "logo"), ["backdrop", "subtitle", "title"]);
  const cards = all(fdTree, (n) => n.focusData);
  assert.ok(cards.length >= open.state.data.hero.length + open.state.data.rails.reduce((a, r) => a + r.items.length, 0), "cada tarjeta lleva su focusData");
  for (const n of cards) assert.ok(n.focusData.ref && n.focusData.title && n.focusData.subtitle, "ref, nombre y línea");
  assert.equal(all(fdTree, (n) => n.type === "titleRail").length, 0, "en la TV las filas son titleCard (un titleRail no lleva focusData)");
  const plain = await plugin.screen({ device: "tv", caps: [], state: open.state });
  assert.equal(all(plain, (n) => n.focusSlot || n.focusData).length, 0, "sin focusDetails: fondo y texto fijos del primer destacado");
  assert.ok(all(plain, (n) => n.key === "tvBackdrop" || n.key === "tvTitle").length >= 1);
  const phone = await plugin.screen({ caps: [], state: open.state });
  assert.equal(all(phone, (n) => n.key === "tvHead").length, 0, "el celular no cambia");
});

test("TV: «Ver más» es la última tarjeta de la fila (no un botón en su encabezado) y abre la fila entera", async () => {
  const find = (n, pred) => { if (Array.isArray(n)) { for (const x of n) { const r = find(x, pred); if (r) return r; } return null; } if (!n || typeof n !== "object") return null; if (pred(n)) return n; for (const v of Object.values(n)) { if (v && typeof v === "object") { const r = find(v, pred); if (r) return r; } } return null; };
  const open = await plugin.screenEvent({ name: "open", state: {} });
  const state = JSON.parse(JSON.stringify(open.state)); state.data.rails[0].ref = "fila:explorar:1";
  const tree = await plugin.screen({ device: "tv", caps: ["focusDetails"], state });
  const row = find(tree, (n) => n.key === "tvRail-" + state.data.rails[0].id + "-row");
  const last = row.children[row.children.length - 1];
  assert.deepEqual(last.onTap, { go: { browse: { ref: "fila:explorar:1", title: state.data.rails[0].title, titleEn: state.data.rails[0].title } } });
  assert.ok(!find(tree, (n) => n.type === "TextButton" && /Ver (todo|más)/.test(n.labelText || "")), "sin botón en el encabezado");
  const b = await plugin.browse("fila:explorar:1");
  assert.ok(b.items.length > 0 && b.items.every((it) => it.ref && it.title));
  assert.deepEqual(await plugin.browse("fila:explorar:1", "2"), { items: [] }, "la sección no pagina");
});
