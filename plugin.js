// MovieBox — plugin de Kino. Fork de kinotvapp/kino-plugin-archive; capa de datos = Cinebetix.
// Un solo archivo, sin build: contrato arriba, pantalla abajo (como archive).
// API: https://api-tv.cinebetix.com (+ cinebetix.com para búsqueda/detalle y relay en vivo).

// ==================== API — CAMINO WEB (dic-2026) ====================
// La API cerró: ahora exige una sesión de INVITADO por cookie `bx_web`, acuñada al pasar el control
// humano (Cloudflare Turnstile) en una ventana visualBrowser (ajuste "Verificar"), MÁS Referer/Origin
// = cinebetix.com y un User-Agent de navegador. Todo el tráfico va por cinebetix.com. La cookie dura
// ~4 h; al caducar (401) el usuario re-verifica. Los streams van firmados por token en la URL -> sin cookie.
const WEB_BASE = "https://cinebetix.com";
const API_BASE = WEB_BASE;
const BROWSER_UA = "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

// visualBrowser guarda `bx_web=...` en el ajuste password `cookieHeader` (format:header); el usuario
// también puede pegarla a mano. Es la única credencial del camino web.
// La ventana de verificación muestra solo el reto de Turnstile (#desafio y #estado): fuera el fondo de pósters,
// la marca BETTIX y sus textos. Kino ≥ 0.9.100 aplica `hide`; uno anterior ignora la opción y muestra la página entera.
// `body > *:not(.contenido)`: tras pasar el reto la web recarga a BETTIX (#app, overlays) mientras Kino espera ver
// bx_humano; ese selector la deja oculta entera (la página del reto guarda todo en main.contenido).
const VERIFY_HIDE = ["body > *:not(.contenido)", ".fondo", ".marca", ".eyebrow", ".copia h1", ".copia > p", ".pie"];
// La cookie renovada en oculto (kino.storage, escrita desde resolve) gana sobre la del ajuste (visualBrowser / pegada).
// La renovada solo reemplaza bx_web: el resto del ajuste (bx_humano de Full FHD) se conserva.
function cookieHeader() {
  const base = (kino.config.get("cookieHeader") || "").trim();
  let renewed = "";
  try { renewed = ((kino.storage && kino.storage.get("bxWeb")) || "").trim(); } catch (e) { /* sin storage */ }
  if (!renewed) return base;
  const rest = base.split(/;\s*/).filter((c) => c && !/^bx_web=/.test(c));
  return [renewed, ...rest].join("; ");
}

// Renovar bx_web en una WebView OCULTA. Kino solo lo permite dentro de un resolve que la persona inició (play). Si
// Turnstile pasa solo, no se ve nada; si pide una persona, Kino responde blocked y la pantalla ofrece Verificar.
async function renewHidden(why) {
  const b = kino.browser;
  if (!b || typeof b.capture !== "function" || b.captureAll !== true) { log("oculto: sin kino.browser.captureAll"); return false; }
  const t0 = Date.now();
  try {
    const p = await b.capture(WEB_BASE + "/", { waitForCookie: "bx_web", returnCookiesOnTimeout: true, timeoutMs: 20000 });
    const c = (p && p.cookies) || {};
    const v = c.bx_web;
    log("oculto:", why, v ? "OK bx_web" : "SIN bx_web", (Date.now() - t0) + "ms", p && p.timedOut ? "timedOut" : "", "cookies=" + Object.keys(c).join(","));
    ocultoInfo((v ? "pasó solo, sesión renovada" : "no consiguió la cookie" + (p && p.timedOut ? " (tiempo agotado)" : "")) + ` · ${Date.now() - t0} ms`);
    if (!v) return false;
    kino.storage.set("bxWeb", "bx_web=" + v);
    return true;
  } catch (e) {
    log("oculto: falló", why, (e && (e.code || e.kinoCode)) || "", (e && e.message) || "", (Date.now() - t0) + "ms");
    ocultoInfo("falló: " + ((e && (e.code || e.kinoCode)) || (e && e.message) || "error") + ` · ${Date.now() - t0} ms`);
    return false;
  }
}

// Último resultado de la verificación oculta, para verlo en Ajustes mientras el interruptor de prueba está encendido.
function ocultoInfo(text) {
  const t = new Date();
  try { kino.storage.set("ocultoInfo", `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")} — ${text}`); } catch (e) { /* sin storage */ }
}

// Una llamada de resolve: con el interruptor de prueba renueva antes; ante un 401 intenta en oculto y reintenta una vez.
async function withRenew(fn, ref) {
  if (kino.config.get("probarOculto")) await renewHidden("forzado");
  try { return await fn(ref); } catch (e) {
    if (!isAuthError(e) || !(await renewHidden("401"))) throw e;
    return fn(ref);
  }
}

function appHeaders(extra) {
  const h = { Accept: "application/json", "User-Agent": BROWSER_UA, Referer: WEB_BASE + "/", Origin: WEB_BASE, ...(extra || {}) };
  const ck = cookieHeader();
  if (ck) h.Cookie = ck;
  return h;
}

// Headers del reproductor: nginx da 403 sin un User-Agent de navegador (VOD HLS/MP4) y el relay en vivo pide
// además la cookie. Kino los manda en cada petición del stream (playlist, segmentos, subtítulos) a cinebetix.com.
function streamHeaders() {
  const h = { "User-Agent": BROWSER_UA, Referer: WEB_BASE + "/" };
  const ck = cookieHeader();
  if (ck) h.Cookie = ck;
  return h;
}

// Filas clásicas de Kino (Inicio, búsqueda, Ver más): un póster de /api/bfhd/img necesita la cookie, que el cargador
// de imágenes de Kino no manda; con imageSource Kino le pide los bytes a image(), y kino.fetch sí la lleva.
const BFHD_IMG = WEB_BASE + "/api/bfhd/img?";
function imgRef(u) { return typeof u === "string" && u.startsWith(BFHD_IMG) ? { source: "plugin", handle: u.slice(WEB_BASE.length) } : u; }
function classic(it) { return it && it.poster ? { ...it, poster: imgRef(it.poster) } : it; }

// URL absoluta o relativa a cinebetix.com (los embedUrl/streams pueden venir de cualquiera de las dos formas).
function absUrl(u) { return !u ? u : (/^https?:/.test(u) ? u : WEB_BASE + (String(u).startsWith("/") ? u : "/" + u)); }

function withQuery(url, params) {
  if (!params) return url;
  const q = [];
  for (const k in params) {
    const v = params[k];
    if (v === undefined || v === null) continue;
    q.push(encodeURIComponent(k) + "=" + encodeURIComponent(v === true ? "true" : v === false ? "false" : v));
  }
  return q.length ? url + (url.includes("?") ? "&" : "?") + q.join("&") : url;
}

// kino.fetch NO lanza en non-2xx: hay que comprobar status y mapear a kino.error.
async function readOk(res, url) {
  if (res.status === 401 || res.status === 403) throw kino.error("auth_required", `HTTP ${res.status}: ${url}`, { userMessage: "Tu sesión de MovieBox venció. Abre los ajustes del plugin y toca «Verificar» para pasar el control humano otra vez." });
  if (res.status < 200 || res.status >= 300) throw kino.error(res.status === 404 ? "not_found" : "unavailable", `HTTP ${res.status}: ${url}`);
  return res.json();
}

async function apiGet(path, params, base) {
  const url = withQuery((base || API_BASE) + "/" + String(path).replace(/^\//, ""), params);
  return readOk(await kino.fetch(url, { headers: appHeaders() }), url);
}

async function apiPost(path, body, base) {
  const url = (base || API_BASE) + "/" + String(path).replace(/^\//, "");
  const res = await kino.fetch(url, { method: "POST", headers: appHeaders({ "Content-Type": "application/json; charset=utf-8" }), body: JSON.stringify(body || {}) });
  return readOk(res, url);
}

// ==================== MAP: respuestas API -> items Kino (Task 2) ====================
const enc = encodeURIComponent, dec = decodeURIComponent;

// Dos shapes: vod/home (type movie/tv/anime, poster tmdb absoluto, id con prefijo) y bfhd/search
// (type/kind movie/tv, isSeries/animacion bool, id = contentId hex, poster /api/bfhd/img relativo).
function isSeriesItem(x) {
  if (typeof x.isSeries === "boolean") return x.isSeries; // bfhd/search lo trae explícito (autoritativo)
  return x.type === "tv" || x.kind === "tv" || x.kind === "series" || !!(x.seasonsData && x.seasonsData.length) || !!x.seasons;
}
function isAnimeItem(x) { return x.type === "anime" || x.animacion === true; }
function vodType(x) { return isSeriesItem(x) ? "tv" : "movie"; }
function contentIdOf(x) { return x.id && /^[0-9A-Fa-f]{16,}$/.test(x.id) ? x.id : (x.contentId || ""); }

function posterUrl(u) {
  if (!u) return undefined;
  if (/^https?:/.test(u)) return u;
  if (u.startsWith("/api/")) return WEB_BASE + u; // bfhd/img sirve el poster en cinebetix.com
  return "https://image.tmdb.org" + (u[0] === "/" ? u : "/" + u);
}

function overviewOf(x) {
  const t = String(x.synopsis || x.desc || "").replace(/<[^>]*>/g, "").trim();
  return t ? t.slice(0, 400) : undefined;
}

// Poster compacto para el ref (sin el host, para no alargar): "/t/p/.." o "/api/bfhd/img..".
function posterCompact(u) { return u ? String(u).replace("https://image.tmdb.org", "").replace(WEB_BASE, "") : ""; }

// ref VOD: tmdbId, type, title, year, isAnime, contentId (de search) y poster compacto (p8) para que
// "Seguir viendo" tenga thumbnail (historyAdd en resolve lo saca del ref). episodes() usa contentId.
function vodRef(x) {
  return ["vod", vodType(x), x.tmdbId, x.year || "", enc(x.title || x.name || ""), enc(x.originalTitle || ""), isAnimeItem(x) ? 1 : 0, contentIdOf(x), enc(posterCompact(x.poster))].join(":");
}
function epRef(x, season, episode) { return vodRef(x) + ":" + season + ":" + episode; }

function decodeRef(ref) {
  const p = String(ref).split(":");
  return { scheme: p[0], type: p[1], tmdbId: p[2], year: p[3] || "", title: dec(p[4] || ""), originalTitle: dec(p[5] || ""), isAnime: p[6] === "1", contentId: p[7] || "", poster: posterUrl(dec(p[8] || "")), season: p[9], episode: p[10] };
}

function compact(o) { const r = {}; for (const k in o) if (o[k] !== undefined) r[k] = o[k]; return r; }

function toItem(x) {
  return compact({
    id: String(x.tmdbId || x.id),
    ref: vodRef(x),
    title: x.title || x.name || "",
    kind: isSeriesItem(x) ? "series" : "movie",
    year: x.year ? String(x.year) : undefined,
    poster: posterUrl(x.poster),
    overview: overviewOf(x),
  });
}

function toRow(id, title, items) { return { id, title, ref: id, items: (items || []).map(toItem) }; }

// ==================== VOD: home/browse/search/episodes/resolveVod (Task 3/4). Detalle+temporadas de serie via episodes() ====================
function shelfId(i) { return "shelf" + i; } // id de fila: sin ":" (Kino lo rechaza)

// bfhd/search vive en cinebetix.com; devuelve { items:[...] }.
async function searchRaw(q, limit) {
  const r = await apiGet("api/bfhd/search", { q, limit }, WEB_BASE);
  return r && Array.isArray(r.items) ? r.items : [];
}
async function searchItems(q, limit) {
  return (await searchRaw(q, limit)).map(toItem);
}

// expiresInSeconds a partir del token exp del embedUrl (clamp 30..86400); lazy, se re-pide al reproducir.
function expiresFrom(embedUrl) {
  const m = /[?&]exp=(\d+)/.exec(embedUrl || "");
  if (!m) return 9000;
  const left = Number(m[1]) - Math.floor(Date.now() / 1000) - 60;
  return Math.max(30, Math.min(86400, left > 0 ? left : 9000));
}

function qualityPref() { return kino.config.get("quality") || "auto"; }

// ==================== DORAMAS (Task 5) ====================
// DramaBx (api-tv). Catálogo con shelves; detalle con episodes; stream.m3u8 -> 302 a un MP4 en CDN
// (header-free, URL firmada por Expires). kind "series". refs: dorama:<bookId> y dorama:ep:<bookId>:<chapter>.
function doramaItem(x) {
  if (!x) return null;
  const id = x.id || x.bookId;
  if (!id) return null;
  return compact({ id, ref: "dorama:" + id, title: x.title || "", kind: "series", poster: x.coverUrl || x.cover, overview: (x.synopsis || x.intro || "").slice(0, 400) || undefined });
}

// Camino web: dramabx/web.json -> { dramas[], shelves[], featured }. Las shelves referencian dramas por id
// (string); hay que resolverlos contra el índice `dramas`. featured son objetos directos.
async function doramasRows() {
  const c = await apiGet("api/dramabx/web.json");
  const byId = {};
  ((c && c.dramas) || []).forEach((d) => { const id = d.id || d.bookId; if (id) byId[id] = d; });
  const toItems = (arr) => (arr || []).map((x) => doramaItem(typeof x === "string" ? byId[x] : x)).filter(Boolean);
  const rows = [];
  ((c && c.shelves) || []).forEach((s, i) => {
    const items = toItems(s.items || s.dramas);
    if (items.length) rows.push({ id: "drama" + i, title: s.title || s.name || "", items });
  });
  if (!rows.length && c) {
    const items = toItems(c.featured).concat(toItems((c.dramas || []).slice(0, 30)));
    if (items.length) rows.push({ id: "drama0", title: "Doramas", items: items.slice(0, 30) });
  }
  return rows;
}

async function doramasEpisodes(ref) {
  const p = String(ref).split(":");
  const bookId = p[1] === "ep" ? p[2] : p[1];
  if (!bookId) return { episodes: [] };
  const d = await apiGet("api/dramabx/detail", { id: bookId });
  const data = (d && d.data) || {};
  // El resolve del camino web usa chapterId (no serialNumber): el ref lleva el chapterId.
  const episodes = (data.episodes || data.chapters || []).map((e) => ({
    season: 1, number: Number(e.serialNumber), ref: "dorama:ep:" + bookId + ":" + (e.chapterId || e.id || e.serialNumber), title: e.title || "Capítulo " + e.serialNumber,
  }));
  return { series: { title: data.title }, episodes };
}

// ==================== LIVE: canales + relay (Task 6) ====================
// Fuente real: cinebetix.com/api/channels -> data.liveColumnList[] (7 columnas, ~1085 canales
// webPlayable). Cada canal trae playUrl (/api/magis/live/* y /api/relay/sports/* en cinebetix.com,
// o URL absoluta de CDN) ABIERTO (sin X-Bettix-Key). El playUrl magis lleva token con expiry, así que
// el ref lleva el channelCode y resolveLive re-pide /api/channels para un playUrl fresco (resolve lazy).
// shortcut: /api/channels pesa ~940 KB y se re-pide por cada lista y cada play; añadir caché TTL luego.
const LIVE_GENRE = { deportes: "deportes", "cine-series": "series", "canales-24-7": "otros", infantiles: "infantil", "documentales-cultura": "documentales", noticias: "noticias", "variedades-entretenimiento": "entretenimiento" };
function colId(name) { return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
async function channelsData() {
  const r = await apiPost("api/channels", {}, WEB_BASE); // el camino web pide POST (antes GET)
  return (r && r.data && r.data.liveColumnList) || [];
}
function liveChannelItem(ch, catId) {
  return compact({ id: ch.channelCode, title: ch.channelName || "", ref: "live:" + enc(ch.channelCode), logo: ch.logoUrl, categoryId: catId });
}

// ==================== SPORTS: datos para la pantalla (Task 7) ====================
// Feeds JSON en cinebetix.com: deportes/eventos.json (agenda) + deportes/marcadores.json (mapa
// matchId -> {estado,local,visitante}). Se unen por matchId. api/sports/standings para la tabla.
async function sportsData() {
  const [ev, mc] = await Promise.all([
    apiGet("deportes/eventos.json", null, WEB_BASE).catch(() => ({})),
    apiGet("deportes/marcadores.json", null, WEB_BASE).catch(() => ({})),
  ]);
  const scores = (mc && mc.marcadores) || {};
  const eventos = ((ev && ev.eventos) || []).map((e) => compact({
    id: e.id, deporte: e.deporte, liga: e.liga, inicio: e.inicio,
    local: e.local, visitante: e.visitante, matchId: e.matchId,
    localLogo: e.localLogo, visitanteLogo: e.visitanteLogo,
    ligaSlug: e.ligaSlug, enlaces: e.enlaces, marcador: scores[e.matchId] || undefined,
  }));
  return { actualizado: ev && ev.actualizado, eventos };
}

async function sportsStandings(league) {
  const r = await apiGet("api/sports/standings", { league, table: 1 }, WEB_BASE);
  return (r && r.data) || r || null;
}

// ==================== RESOLVE router (Task 4) ====================
// VOD: vod/sources -> fuentes con embedUrl. HLS (unlimplay) = GET su embedUrl -> {streams:[{url}]} (m3u8,
// arranca al instante). MP4 "direct" = embedUrl firmado por token (arranca lento, ~10s). Ambos streams van
// FIRMADOS por token en la URL -> NO llevan cookie (verificado 206 con y sin cookie): ExoPlayer los reproduce
// directo. La cookie+referer solo hace falta para la llamada a la API (vod/sources, unlimplay).
// ---- Full FHD (bfhd/play) ----
// La fuente de la web para TODO el catálogo de bfhd (incluido lo que no está en vod/sources). bfhd/play pide una
// segunda cookie, bx_humano (reto invisible "bfhd_play" que la web lanza al dar play; dura ~4 h). El video que
// devuelve (/api/bfhd/a/<token>, MP4 firmado) solo pide un UA de navegador; los subtítulos (/api/bfhd/sub, VTT) bx_web.
// El valor de las cookies bx_* lleva su vencimiento: "<id>.<exp en segundos, base 36>.<firma>".
function cookieValue(name) {
  const m = new RegExp("(?:^|;\\s*)" + name + "=([^;]+)").exec(cookieHeader());
  return m ? m[1].trim() : "";
}
function cookieAlive(name) {
  const v = cookieValue(name);
  if (!v) return false;
  const exp = /^[^.]+\.([0-9a-z]+)\./.exec(v);
  return !exp || parseInt(exp[1], 36) * 1000 > Date.now() + 60000; // sin marca legible: se intenta igual
}
const hasHumano = () => cookieAlive("bx_humano");
const QUALITY_H = { "1080p": 1080, "720p": 720, "480p": 480 };

// id de bfhd/play: el contentId del título (película) o el de su temporada (serie, de bfhd/title).
async function bfhdPlayId(d) {
  if (d.type !== "tv") return { id: d.contentId, episode: 0 };
  const t = await apiGet("api/bfhd/title", { id: d.contentId }, WEB_BASE);
  const season = ((t && t.seasons) || []).find((x) => Number(x.season) === Number(d.season || 1));
  return { id: (season && season.contentId) || d.contentId, episode: Number(d.episode || 1) };
}

// Stream de Full FHD, o null si este título no está ahí. Lanza auth_required solo si venció bx_web.
async function resolveFullFhd(d) {
  const { id, episode } = await bfhdPlayId(d);
  if (!id) return null;
  const url = withQuery(WEB_BASE + "/api/bfhd/play", { id, episode });
  const res = await kino.fetch(url, { headers: appHeaders() });
  if (res.status === 403) { log("full fhd: bfhd/play pidió bx_humano otra vez"); return null; }
  const play = await readOk(res, url);
  const qs = ((play && play.qualities) || []).filter((q) => q && q.url).sort((a, b) => Number(b.height) - Number(a.height));
  if (!qs.length) return null;
  const want = QUALITY_H[qualityPref()];
  const q = (want && qs.find((x) => Number(x.height) === want)) || qs[0];
  const subs = ((play && play.subtitles) || []).map((x) => compact({
    url: withQuery(WEB_BASE + "/api/bfhd/sub", { id: play.id || id, episode: String(x.ep ?? play.episode ?? episode), i: String(x.i) }),
    lang: x.lang || "es", label: x.name,
  }));
  const exp = /\.([0-9a-z]{6})\./.exec(q.url);
  const left = exp ? parseInt(exp[1], 36) - Math.floor(Date.now() / 1000) - 60 : 9000;
  return compact({ url: absUrl(q.url), mime: "video/mp4", headers: streamHeaders(), subtitles: subs.length ? subs : undefined,
    expiresInSeconds: Math.max(30, Math.min(86400, left > 0 ? left : 9000)) });
}

// tmdbId por título con la misma búsqueda que usa la web (vod/ficha-es: título, original y año); "" si no lo encuentra.
async function fichaInfo(d) {
  try {
    const r = await apiGet("api/vod/ficha-es", compact({ tipo: d.type === "tv" ? "tv" : "movie", respaldo: "en",
      titulo: d.title || undefined, original: d.originalTitle || undefined, anio: /^\d{4}$/.test(String(d.year || "")) ? String(d.year) : undefined }), WEB_BASE);
    if (!r || !r.encontrado || !r.tmdbId) return { tmdbId: "", logo: "" };
    return { tmdbId: String(r.tmdbId), logo: typeof r.logo === "string" && /^https:\/\/image\.tmdb\.org\//.test(r.logo) ? r.logo : "" };
  } catch (e) {
    if (isAuthError(e)) throw e;
    log("ficha-es falló", e && e.message);
    return { tmdbId: "", logo: "" };
  }
}
async function fichaTmdb(d) { return (await fichaInfo(d)).tmdbId; }

// ---- Arte del carrusel desde TMDB (kino.tmdb: la llave de Kino, su caché y sus límites) ----
// El fondo horizontal de cinebetix sale pixelado a pantalla completa: TMDB lo tiene en w1280, más el logo del título.
const TMDB_IMG = "https://image.tmdb.org/t/p/";
function pickBackdrop(list) {
  const all = (Array.isArray(list) ? list : []).filter((b) => b && typeof b.file_path === "string");
  const best = (xs) => xs.sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0) || (b.width || 0) - (a.width || 0))[0];
  const b = best(all.filter((x) => !x.iso_639_1)) || best(all); // sin texto encima primero
  return b ? TMDB_IMG + "w1280" + b.file_path : "";
}
function pickLogo(list) {
  const all = (Array.isArray(list) ? list : []).filter((l) => l && typeof l.file_path === "string");
  const l = all.find((x) => x.iso_639_1 === "es") || all.find((x) => x.iso_639_1 === "en") || all[0];
  return l ? TMDB_IMG + "w500" + l.file_path : "";
}
async function heroArtOf(x) {
  const type = isSeriesItem(x) ? "tv" : "movie";
  let id = x.tmdbId ? String(x.tmdbId) : "", logo = "";
  if (!id) { const f = await fichaInfo({ type, title: x.title || x.name, originalTitle: x.originalTitle, year: x.year }); id = f.tmdbId; logo = f.logo; }
  let backdrop = "";
  if (id && /^\d+$/.test(id) && typeof kino.tmdb === "function") {
    try {
      const im = await kino.tmdb("/" + type + "/" + id + "/images", { include_image_language: "es,en,null" });
      backdrop = pickBackdrop(im && im.backdrops);
      logo = pickLogo(im && im.logos) || logo;
    } catch (e) { log("tmdb images falló", id, e && (e.code || e.message)); }
  }
  return [backdrop, logo];
}
// Con tope de tiempo: un TMDB lento nunca frena la carga de la pestaña (queda el fondo de cinebetix).
async function heroArt(x) {
  const art = heroArtOf(x).catch(() => ["", ""]);
  if (typeof kino.sleep !== "function") return art;
  return Promise.race([art, kino.sleep(4000).then(() => ["", ""])]);
}

// ~80% de los títulos de bfhd no traen tmdbId: Kino lo busca en TMDB por título y año (kino.meta, con SU llave; nunca
// adivina: null si no hay coincidencia exacta). Con él, vod/sources reproduce con solo bx_web (bfhd/play pediría bx_humano).
async function lookupTmdb(d) {
  if (typeof kino.meta !== "function" || kino.meta.byTitle !== true) return "";
  const type = d.type === "tv" ? "series" : "movie";
  const year = /^\d{4}$/.test(d.year) ? Number(d.year) : undefined;
  for (const title of [d.title, d.originalTitle]) {
    if (!title) continue;
    try {
      const m = await kino.meta(compact({ type, title: title.slice(0, 200), year }));
      const id = m && m.ids && m.ids.tmdb;
      if (id) return String(id);
    } catch (e) { log("tmdb por título falló", title, e && e.message); }
  }
  return "";
}

// El stream del audio que pide el ajuste (Latino / Castellano / Subtitulado) cuando la fuente trae varios; si no, el primero.
const AUDIO_WORD = { L: /latino/i, E: /castellano|espa(ñ|n)ol/i, S: /sub/i };
function pickStream(list) {
  if (!list.length) return null;
  const want = AUDIO_WORD[audioPref()];
  return (want && list.find((x) => want.test((x.language || "") + " " + (x.label || "")))) || list[0];
}
function isHls(st) { return /^hls$/i.test(st.type || "") || /\.m3u8|hls-proxy/i.test(st.url || ""); }

// Sin fuente: si el título es de bfhd y falta bx_humano, lo más probable es que solo esté en Full FHD.
function noSource(d) {
  if (d.contentId && !hasHumano() && screenRefs()) return kino.error("unavailable", "sin fuente reproducible (falta bx_humano)", { userMessage: "Este título está en Full FHD: toca «Activar Full FHD» en la pantalla de MovieBox." });
  return kino.error("unavailable", "sin fuente reproducible", { userMessage: "No encontramos una fuente para este título ahora." });
}

async function resolveVod(ref) {
  const d = decodeRef(ref);
  if (d.contentId && hasHumano()) {
    try { const s = await resolveFullFhd(d); if (s) return s; }
    catch (e) { if (isAuthError(e)) throw e; log("full fhd falló, uso las otras fuentes", e && e.message); }
  }
  if (!d.tmdbId) d.tmdbId = (await fichaTmdb(d)) || (await lookupTmdb(d));
  if (!d.tmdbId) throw noSource(d);
  const body = {
    tmdbId: d.tmdbId, title: d.title, originalTitle: d.originalTitle,
    type: d.type === "tv" ? "tv" : "movie", year: d.year, quality: qualityPref(),
    season: Number(d.season || 0), episode: Number(d.episode || 0), isAnime: d.isAnime, client: "web",
  };
  const r = await apiPost("api/vod/sources", body);
  const sources = (r && r.data) || [];
  const direct = sources.find((s) => s.isDirect && s.embedUrl);
  const subs = ((direct && direct.subtitles) || []).map((s) => compact({ url: absUrl(s.url), lang: s.language || "es", label: s.label }));
  // Toda fuente que no es "direct" es un embedUrl que responde {streams:[{url,quality,label,language,type}]} (unlimplay,
  // apibettixtv, serverseries…; las series SOLO traen serverseries/apibettixtv). Se prueban en el orden del servidor hasta
  // una con stream (HLS, arranca al instante); el MP4 "direct" (lento al arrancar) queda de último recurso.
  for (const src of sources.filter((s) => s.embedUrl && !s.isDirect && !s.directIframe)) {
    try {
      const u = await readOk(await kino.fetch(absUrl(src.embedUrl), { headers: appHeaders() }), src.embedUrl);
      const st = pickStream(((u && u.streams) || []).filter((x) => x && x.url));
      if (st) return compact({ url: absUrl(st.url), mime: isHls(st) ? "application/vnd.apple.mpegurl" : "video/mp4", headers: streamHeaders(), subtitles: subs.length ? subs : undefined, expiresInSeconds: 9000 });
    } catch (e) {
      if (isAuthError(e)) throw e;
      log("fuente falló", src.id || src.name || "", e && e.message);
    }
  }
  if (!direct) throw noSource(d);
  return compact({
    url: absUrl(direct.embedUrl),
    mime: "video/mp4",
    headers: streamHeaders(),
    subtitles: subs.length ? subs : undefined,
    expiresInSeconds: expiresFrom(direct.embedUrl),
  });
}

// Doramas (Shorts): dramabx/resolve?id=<bookId>&chapter=<chapterId> -> { url } (stream firmado, sin cookie).
async function resolveDorama(ref) {
  const p = String(ref).split(":");
  const bookId = p[1] === "ep" ? p[2] : p[1];
  const chapter = p[1] === "ep" ? p[3] : "";
  if (!bookId) throw kino.error("unavailable", "dorama sin id");
  const r = await apiGet("api/dramabx/resolve", { id: bookId, chapter });
  const url = r && (r.url || (Array.isArray(r.streams) && r.streams[0] && r.streams[0].url));
  if (!url) throw kino.error("unavailable", "dorama sin stream");
  return compact({ url: absUrl(url), mime: /\.m3u8(\?|$)/.test(url) ? "application/vnd.apple.mpegurl" : "video/mp4", expiresInSeconds: 9000 });
}
async function resolveLive(ref) {
  const code = dec(String(ref).slice("live:".length));
  if (!code) throw kino.error("not_found", "canal sin código");
  const cols = await channelsData();
  let ch;
  for (const c of cols) { ch = (c.liveAddressList || []).find((x) => x.channelCode === code); if (ch) break; }
  if (!ch || !ch.playUrl) throw kino.error("not_found", "canal no encontrado");
  const url = /^https?:/.test(ch.playUrl) ? ch.playUrl : WEB_BASE + ch.playUrl; // relay/magis en cinebetix.com, abierto
  return compact({ url, mime: "application/vnd.apple.mpegurl", headers: url.startsWith(WEB_BASE) ? streamHeaders() : undefined, expiresInSeconds: 300 });
}


// ==================== SCREEN: pantalla propia + historial + settings + widget (Task 8) ====================
// Pantalla propia estilo archive (Scaffold immersive + pill/menú + carrusel + rails) adaptada a MovieBox.
// screen() es vista pura (devuelve el árbol); screenEvent() reacciona y parchea el estado; Kino re-renderiza.
// El estado guarda títulos en forma compacta (array) porque tiene tope de 64 KB.
function log() { try { kino.log.apply(null, arguments); } catch (e) { /* noop */ } }
const tw = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
// Logo horizontal del header (wordmark MovieBox, PNG transparente embebido).
// Scrim: degradado negro translúcido (transparente arriba -> oscuro abajo) para el texto del carrusel.
// Arte de los números del Top 10 (de kino-plugin-megavideo): [dataUrl, aspect].
const TOP_NUMBERS = [
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGCAYAAAAdUZTqAAAFMElEQVR42u3dPW7bSACG4U92evsCErj9Ftu7EOXKSLVl1CnVtjqAAEmAD+AjuEvKdHFljQr3W+wBGOsCXp9gC5qg1uafJP4MZ94XCAQEQezw8QxnqIiUiMidBt7+y2/vQkmhpPHba1bm7XUryWgxN0D3C3d55N9gJG21mK+Athd5dQJwVus+gQ8APinzBm79lH4O8kkFkma6vhno8cEA3Q3yRtKs0p/dRdLrS/zrn7/jee71Rbq4rPrVQtuxB44uuJYFK+kU9zmSnkpsRoE0DNLXnp63Bw4ib0qBn0yMfGhXYRVwK7EHXiE/mfIRXBX8qnDCmNi2QDtzaNFVjPz9vh7kaj8wGxZjXaysv98fN1WXnQKSc3hWli3Ozp1G3kXSzx/1I1fDDnV9s9XjQySm7pO3T8XI3+6bQ96fxndR/raLc/TJyGEpclvln6+XYtXd0B65rpX1oU1nedsuK1bgZz3cPtmHXDyqQ6ZuG/fIx5a/FhgDbeMeuY5VOCO6J3vkukd1PCN12qde75GPvWbtYZ/YPvnRGciMaPbIQHu4fWLqBhlol/bIQHuyR+YczR4ZaLZPnk7dIDs+otkjewDN9smDqRtkD6DZI3sAzR7Zg3M0e2QPoKsgs33q+dQNsgcjugyZlbUDIzq9GAKy41M3yM5Dp/ftAtnxEb0s3EKRA9Blo5mcGdH5yFwMcQp6ecDnj6iX0HmfJUru3UWOv6kBsnPQIdO2H9BjRjTvRxPQBDRZCb1V3i2PiRHdWvzA1QZtMn93aMEBns5QrQ067054xfew7vLufUDrtCfE2IE9CkBuENqOBdkokL6A3Bx03nMjhkF7ozpBpsZX3evCh4w02VUIcmvQRU+D+TJrDrv84SXUwD56Xfr4IJAdgI5Hdf6+uq6RnaysQe7wythiPsnFTqbx6QngyfmYlbVs+JDdWkW3rkhGd9VPUyZPjGMEWwa9mBvd3k1Udq+S4d6WKPkfKc/vHivEyLX8Y7PxpVFTeveh99fGj4dd2/QkGv/evYrP2esGv28jaQKfDW9Txqvx4kXa8U9gn/ThKez+3H4qncrDt6l8eQLw1tZnMwP9Hlxa7aGPC87jZu+NE8Po7eO9QFN04r8SEdAENAENNIcAaAKagCagCWgCmoAmoAlooAloApqAJqAJaAKagCagCWigCWgCmoAmoAloApqAJqCBJqAJaAKagCagCWgCmoAmoIEmoAloApqAJqAJaAKagAaagCagCWgCmoAmoAloApqABpqAJqAJaAKagCagCWgCGmgCmoAmoAloApqAJqAJaAIaaAKagCagCWgCmoAmoAlooDkEQBPQBDQBTUAT0AQ0AU1AA01AE9CdZjJ/dxh0892MAqC9PuCLuQG6iQPYxYgeBXlf1zCim5y+2x7V+T9cW6DrKftAXoXtfhf5X48RXdP0vcodYW2N6iJkC87PLi3G1p2N6lFQ9HW2YtXd0jZrOutyNK9sOUDnTjA/PkS6vhlI+njULy7j111U/9edzooWYV/1+BDZcogGTu2fb+82mdgJ9Lf7tpCNFvOJTYfm3Cno65tfkrLn6ovL+Hz6+iL9+3LaOfmveTpTZC8Qf7Pt0LgFXTSFJ9i//3Ec+CiQPv9ZZYE3sWnKdnPqTqfwlaRl6Z/bRdJzlL5mXXBJtmnVrrZNbNlO+QF9CHZ9WYvsNnSMHUratLC1W9uM7D5086N7bdNeGeh0dC9zF2qHX4kzto9iP6H/Dx5KGh+IbiRt+zKCgf6Irj3wsT5ep+7VyCUiH/oPfrThuQbJ8Q8AAAAASUVORK5CYII=", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGCAYAAAAdUZTqAAALwklEQVR42u1dPXLbyBJujJjbFxCLL3/ByxUQZMRy5NDO6BvoAKoiUaUD6AYrR7uho11F4jBQvsHmjyVewH4X8AtALLkUZjiD+fsG6K5iqWRLFMAPX3fPTPfXRGxsbGxsbGxsbMmsGMyd3j+Urf9+dysZ6DyBbL5Oz76/ZA3g27+/79FDUPQA3JUFmF1MHsDPGvgiU3AbgGNbtqAXDK4j6He3awY6D9fswyp0lhe9B3i/q7++7tr/fzypv15P/AAOyvACEOR1Jxe939VgNl+72inw40mXB0AeAJcMtC+AG1BfAn6mDdj2oEMBXmTnpmOA6xd0CHdeZMPiF+nuln2DflOaAp6c3UVCkDdGLN4f2IsCsBvgs1RgF7AgowN8bjdl/QJ15VeQIL9Iot+/Ef34TtnY/pDxv3tfv9RW0nxR0POT7CejTZKu3Fisc+efllDMvoIBOUcWq+zH9/p+xhMdu6Myu4gE8kb7M7895s/i7rFb0t3tLG9GDx3k0y3YsTIrn9B8UdLz09d8gZ4vfiGiyWBBtgM7qBu/SpJd73dEf3wbBsjmYJc0X2zp+WmXD9D1jtdSecO/PvYj6fIP9jIU2FeB4vIvWpCHbCZuPEC8FgFuZaVdQrHVn4P6sygPHhEY6PoCS+XNDSkmmx7SqMiiKk9ODrTuJGq/Yzbbe7gNHtDHnS+OyzZ26Vy9XrlAMZrjcrh4XWIAfSzF5bgcKl6DMJrjcth47YXVIiib2XzF61VqRpfaAj426rSZEoDVIkimzWyGY7VgNg+D1cJ7EsZsdmd1gAxcOOyCMZszysAFszk7VkcCWvVEMZtjsXra5e1G3pIw5E4KVb9Uyj4uU1a/7QCp3bdlx0cXoKeW2SJuq8z1Afyb8tKeczqw26+/pKO4TkRGo7ntz0v7vuamLBcJcDV5pmFjtCo+5w5ytx6qOIz2lJAJb5skCK7aFWREsFWfreUyS3iJzwiMNmtdlSevPMD2xOqR80nVPguQ2xvaLvWE3ZTp8w9PcdqG0ZjxucmuSdt8viaVDmjd91RpH6IeMFoEfOLisdlVYaB+ECrlEiw12KpVgEWcFlnHZ71ojJ2MRA221EpSZWyip2zuJgyjal9tdtYQjy6jxeiUpmazdJR7xIvVgC05ebL5ny7c5qFKmZBN4wCdOj77Z7P+PTKO1cJp6xPRbfvR8drCsXqwrjscmzEZ3Z6QeU/GSqisW/2Bb728fw8HqvSN0WwMtAf3jZl5M9BsDHT3Shq85aRXoCXUcoOrTQfP6CmFHG+I94DJ/gPtuK7s0b6+R6BV68oxYBbqZxcvj5LmQbjuUFIQupKp13w3iETW/UlhmsZXfUwARbYbCET+m8Z1Uh37vIEeUe6NaO3n0o3MolTMlKY3s6JJI+KWuhLUQ4HFyPLormyNHyk/BDXYKwNml0YeIHWLjoekVziv2XDdt7/3Tx2fPZy9C+ejO4Sqi98ew2X2uGyWIZdXEq5C0kRTE9VbuMXnKiTQuCU2vttdUeZ9jP2UTI06MHrVejEvQHIQ5wmialj4+ZDw5nskDdN2Esmwy6u7W0n3D9hFcy/S/KF7PXsAXojgVBs8lUwJLoUFNo8NCoJLYSm/JoUOxYv+GJ15y0pGnSgyzulV/TQx2OnicxXzmLJioBMpOHSsORcOBe7M6kzY7HoevWWgIzf3OwwWF47tpczqmO3AlK6UaMtranw2uwOtaxpnVsOw2VfNmDoDZ2b7yrTX6YHWXQSz2odWWkVA5b4Vu/BgWmkSaWThitEKZiuMifDzxX8pVjFAX+2vP2v3/e49tU6Iny8Ken6S6YCux95OGOTgYJc0X2zp+WmXYpLdWjuXkkEm74PDow84uzQYnEGmzkWO+orWVWxG82DwNBWtpXK4XIC5VxseDJ54cHgHFy44LmcarwMzmuMySry2dOHCefAox+V086QDKfCvOC7DxevSt7rvml02aMO/IasFjxEexphhwUPBe8BqT4xesXofOKsNMnDBsXkYrBbM5mGwWvC6eRisHlnLJKKCfFqM2HgcVQM8UX4N8eesbiskvH9Yq2r4RtbCamhAN4V1pzeuqqY8dXsmbb6flvXv/PqIx+pPSyt1Y2G1NkME+dPSvDf7enJ8kUUz+udlPvKYlkDjq9velKqnmoIoD3xeYtWpW06gFVnNik45rf364D1QwLbcKRPGetcobjsFyIhNCa92MtYCfpiZ3fR3SXe3BRHNDq/q8JInr9PCeHnyM9XJ782yiNl7c3H6URYDwc3YVP29tDiqAkiHKtfZgR2lsgMltZd73akSy/L83oWx+jxyE9opyL6sflgqbQ946ni9Nx83LLJIwvQuW3oH+S3YmPHaYpklslhW6da9d7ezoH9bBzaC4K1hnMZntJ7NsyjXgCzjoasBtzqPxmWzjDz+F5PVr2ZxWsBPbwvcID4UyS2Rqd6WTDTMu4LUQTWY6iegN0quJxhsNmE1uF5LnoxOw2aCVTc2CK8CdoSvWnNLEuKEV0RGn+RdwvtI3vBue5v0ulTu+5pdd7KZydHddypWGxxZCtg1NGZ8pj4MIS354xgG0Gy5jm802B0TkBm3x3lPbMxoBhpibWiwrcfGjA5tJdQqxWDineD4x4zG3L91kElkoPvgNuMaVqWswQxLAbOH7FDhSPEPCkrodqVOjB5P0Jq+S0iPgigOcLJdLOA7/PHi9DSbcwEFoyVcQrbfBR0/4M1tZyD3kSejaznjEma+BWalrGwHWnX8l7pywlFfKwqbM9B0EU5dEqkP1eOyegUprDc2q8QR8PVQeoXbTSQ2r2HZbDg5XsBXOF6KgfVEgNAuewUrk2k4UFxkUeEYaM6E8/C21GweT4wLI0Q2FY6X50ysA4GMOz/EolJWZDUTWs+glTc3XoO80R5HImTanRmNunFi5sIbN/7Tid317260+QKKwNy1eaXsqPWH7h/aszuEp7i5Bn0H44ruH6ZUS15IizXyytGrILC5stECla1uazzB2OozA7s8MLy5n+2ZtypP9q5Lo8wfSRv0emJVoTrSBPOy9c1RbrRJzszUA80Zi+6uL62fFR5MWNUtozV8N7OhQu41I4I8nli3K7WPFX5+2tF8UZJqZDDSIfuP7/VIXt8rg/2O6I9vmPvYHz6qxg9/Vc2ZvtIMAP+XMk4j3vx+V7/evVd9CObv89efRL9/qx8iIkzZakuFpuJCNvoz2zmUbTreOnCbihb0MRKfl6p70orqjeiyZseqndWEP3/i9fGtS28+JFN1frSHV7121u4dFAZrzJ88XTZvNptWmFQ5irP0zhzYbAa06k0Q5BGHZI56a8JJXysDIbXes9mwlUpYaGGSUreaLR2bDaU+hLNqHoJudd9BdmSzHdC6gM+sTqFsXNkI91xZ/eH5oqC23bJmJwq8/yg7kHUHNpY65cKrbjUzO9b8kFn4To36SZIcr5POD5GxWnIqjtd5zQ+56nQx9TEmx+vYcZnoCz0/7eIBXYMtlWfW4wmDTV7Pmeu47CCPKRwbrWewowWpNwcWneOy77ZZBjssyF7mel05X6QuXrMbvxyTP3y8VBzROS77BfoYr/VgjyfH2i62Y+KlL3ua+ZKtLshvv9JGWyONWFGJmV17Bdkfo4/M/qpl9rv3zOwEIPsH2sSNN2D/7ztmlSUF3vH68DE6yGGANgX73/8ZTpLWJF3NPauPHL+EGiVRUHi1gE1WPU0hWHx5iSlDT80tKI6azya7JrZ4deXBQQ7nut+us7dUb5Wq77ov7rxx0zelScdIRXe3X2JcVkFxtbo2Wbao+nXTxrXY+QJ9VBRYGfdB5QC4HcDSx941PtBdACc69kOjgN4UWdhJfkRlMQbQJso/aKB3AzcpwBhAd2V3LNAbULuBm8xN4wLtA/DzJv1T4FWdk83JWgNiW9clUdYAYwJtqxBEkKMMt6nddB5Av2X4NIPBZtVh40OiXmCRDVfwQIcHN0+gMUDPCtz8gW6P6VPPU3TkieaazH1Aef5A6x8AalEJpBaBW8nT5tnY2PKx/wODgIlP65fBfgAAAABJRU5ErkJggg==", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "240:198"]
];
// Degradado del carrusel: 512x64 (muy ancho) para que fit:"cover" recorte solo los lados y nunca el degradado vertical
// (el de 16x256 se ampliaba ~67x y quedaba la franja del medio, con borde duro). Cubre todo el carrusel (como la foto) y
// termina opaco en el color del fondo (10,14,18): se funde con la pantalla, sin tira clara ni corte abajo.
const SCRIM = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAABACAYAAABsv8+/AAABLklEQVR42u3dsRGAIBREQVAQJTCw/2ItwsThdku4xDdfZ6zzfgoAkGUzAQAIAABAAAAAAgAAEAAAgAAAAAQAACAAAAABAAAIAABAAAAAAgAAEAAAgAAAAAQAACAAAAABAAAIAAAQAACAAAAABAAAIAAAAAEAAAgAAODHWimlmgEABAAAEBAAXgMAQGAANDMAgAAAAAICoJsBAAQAABAQAIcZACAvAIYZAEAAAAABAXCaAQAEAAAgAACAFQPgMgMACAAAICAAphkAwAUAAHABAAAEAAAgAAAA3wAAAC4AAIAAAAC8AgAABAAAIAAAAAEAAPgdMADwLQCGGQDABQAACAiAwwwAIAAAAAEAAKwYAN0MAJAXAM0MAJAXALsZACAvADYzAIAAAAAW5+EPAIFeoS0B9ZsI5yMAAAAASUVORK5CYII=";
const MOVIEBOX_LOGO = "data:image/png;base64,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";

// ---- Ajustes y "Seguir viendo" (kino.storage) ----
function audioPref() { return kino.config.get("audio") || "L"; }
const MAX_SEEN = 40;
function seenList() { try { const l = JSON.parse(kino.storage.get("seen1") || "[]"); return Array.isArray(l) ? l.filter((c) => Array.isArray(c) && typeof c[0] === "string") : []; } catch (e) { return []; } }
function historyAdd(item) {
  if (!item || !item.id) return;
  const l = seenList().filter((c) => c[0] !== String(item.id));
  l.unshift(sc(item));
  try { kino.storage.set("seen1", JSON.stringify(l.slice(0, MAX_SEEN))); } catch (e) { /* storage lleno */ }
}
async function recentRow() {
  const l = seenList();
  if (!l.length) return null;
  return { id: "seen", title: "Seguir viendo", items: l.map(scard) };
}

// ---- Mi lista (favoritos) ----

// ---- Forma compacta de un título en el estado: [id,title,year,kind,ref,poster,overview] ----
// Forma compacta en el estado (tope 64 KB): [id,title,year,kind,ref,poster]. SIN overview (no se pinta).
// Pósters de la pantalla: desde Kino 0.9.100 un nodo de pantalla acepta handles imageSource (la cookie la pone image());
// uno anterior descarta el nodo Image entero si recibe un handle, así que ahí sigue la URL (que sin cookie no carga).
function screenRefs() {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(kino.appVersion || ""));
  if (!m) return String(kino.appVersion || "") === "sdk"; // el kit de Node ya entiende handles
  const [a, b, c] = m.slice(1).map(Number);
  return a > 0 || b > 9 || (b === 9 && c >= 100);
}
const screenPic = (u) => (u && screenRefs() ? imgRef(u) : u);
const sc = (it) => [String(it.id), (it.title || "").slice(0, 80), it.year || "", it.kind || "movie", it.ref || String(it.id), screenPic(it.poster) || ""];
// La imagen horizontal de un título de bfhd: la del póster con k=b (la misma que da bfhd/title como backdrop). Las
// tarjetas del Inicio son 16:9; sin backdrop Kino recorta el póster vertical. Se calcula al dibujar (no ocupa estado).
function backdropOf(p) {
  const wide = (h) => (/[?&]k=v(&|$)/.test(h) ? h.replace(/([?&]k=)v(?=&|$)/, "$1b").replace(/([?&]w=)\d+/, "$1780") : null);
  if (p && typeof p === "object" && p.source === "plugin" && typeof p.handle === "string") { const h = wide(p.handle); return h ? { source: "plugin", handle: h } : undefined; }
  if (typeof p === "string" && p.startsWith(BFHD_IMG)) return wide(p) || undefined;
  return undefined;
}
const scard = (c) => compact({ id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3], year: c[2] || undefined, poster: c[5] || undefined, backdrop: backdropOf(c[5]) });
const goTitle = (c) => ({ ref: c[4] || c[0], kind: c[3], id: c[0], title: c[1] });

// ---- Layout / escalas (como archive) ----
const dp = (v) => Math.min(400, Math.max(0, Math.round(Number(v)) || 0));
function look(c) {
  const insets = c.insets && typeof c.insets === "object" ? c.insets : {};
  const caps = Array.isArray(c.caps) ? c.caps : [];
  const tv = c.device === "tv";
  return { tv, immersive: caps.includes("immersive") && !tv, focusDetails: caps.includes("focusDetails"), focusLogo: caps.includes("focusLogo"),
    top: dp(insets.top), bottom: dp(insets.bottom), left: dp(insets.left), right: dp(insets.right) };
}
const SIZES = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const SPACES = [0, 4, 8, 12, 16, 24, 32, 48];
const snap = (n) => SIZES.find((x) => x >= n) || SIZES[SIZES.length - 1];
const sp = (n) => SPACES.find((x) => x >= n) ?? 48;
const PAD = { compact: 12, expanded: 24 };
const GRID = { compact: 3, medium: 4, expanded: 6 };
const HERO_H = { compact: 480, expanded: 400 };
const PILL_H = 48;
const NAV_H = 64; // barra de navegación inferior
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };
const iconButton = (key, icon, es, en, onPressed) => ({ type: "IconButton", key, icon, ...tw(es, en, "labelText"), onPressed });
const heading = (key, es, en) => ({ type: "Text", key, style: "h5", bold: true, ...tw(es, en) });
const safeKey = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");

// ---- Secciones (tabs) ----
const SECTIONS = [
  { id: "explorar", es: "Inicio", en: "Home", icon: "home", seccion: "explorar", recent: true },
  { id: "peliculas", es: "Películas", en: "Movies", icon: "movie", seccion: "peliculas", bar: true },
  { id: "series", es: "Series", en: "Series", icon: "tv", seccion: "series", bar: true },
  { id: "anime", es: "Anime", en: "Anime", icon: "star", seccion: "anime", bar: true },
  { id: "animacion", es: "Animación", en: "Animation", icon: "magic", seccion: "animacion" },
  { id: "doramas", es: "Doramas", en: "Doramas", icon: "heart", kind: "doramas", bar: true },
  { id: "envivo", es: "TV en vivo", en: "Live TV", nav: "En vivo", navEn: "Live", icon: "bolt", kind: "live" },
  { id: "deportes", es: "Deportes", en: "Sports", icon: "sports", kind: "sports" },
];
const sectionOf = (id) => SECTIONS.find((s) => s.id === id) || SECTIONS[0];

// ---- Carga de datos por sección (solo en screenEvent) ----
let _homeCache = null;
async function vodHomeRaw() {
  return apiPost("api/vod/home", {}, WEB_BASE);
}
async function vodHomeData() { if (!_homeCache) { const r = await vodHomeRaw(); _homeCache = (r && r.data) || {}; } return _homeCache; }

// El estado tiene tope de 64 KB: capamos ítems por fila y nº de filas (como archive, RAIL_SIZE 20).
const RAIL_SIZE = 14, MAX_RAILS = 10, LIVE_PER_COL = 18, MAX_EVENTS = 30;
// Carga una sección VOD desde cinebetix.com/api/bfhd/seccion?id= : destacados -> hero/Top 10,
// la fila "Top 10 en X hoy" -> Top 10 numerado, el resto de filas -> rails. Items shape bfhd.
async function loadSeccion(sec) {
  const s = await apiGet("api/bfhd/seccion", { id: sec.seccion }, WEB_BASE);
  const dest = (s && s.destacados) || [];
  const filas = (s && s.filas) || [];
  const hero = await Promise.all(dest.slice(0, 5).map(async (it) => [...sc(toItem(it)), ...(await heroArt(it))]));
  const topFila = filas.find((f) => /top\s*10/i.test(f.titulo || ""));
  const top = (((topFila && topFila.items) || dest)).slice(0, 10).map((it) => sc(toItem(it)));
  const featured = new Set(hero.map((c) => c[0])); // solo no repetir el hero en las filas
  const rails = [];
  if (sec.recent) { const r = await recentRow(); if (r) rails.push({ id: "seen", title: r.title, items: r.items.slice(0, RAIL_SIZE).map((card) => [card.id, card.title, card.year || "", card.kind, card.ref, card.poster || ""]) }); }
  filas.forEach((f, i) => {
    if (f === topFila) return; // esa fila se pinta como Top 10
    const items = [];
    for (const it of f.items || []) { const m = sc(toItem(it)); if (featured.has(m[0])) continue; items.push(m); if (items.length >= RAIL_SIZE) break; }
    // «Ver más» (la TV): la fila entera de la sección, cuando trae más de lo que se muestra
    const more = (f.items || []).length > items.length + (f.items || []).filter((it) => featured.has(sc(toItem(it))[0])).length;
    if (items.length >= 4) rails.push({ id: "f" + i, title: f.titulo || "", items, ...(more ? { ref: "fila:" + sec.seccion + ":" + i } : {}) });
  });
  return { hero, top, rails: rails.slice(0, MAX_RAILS) };
}
async function loadDoramas() {
  const rows = await doramasRows();
  const hero = (rows[0] ? rows[0].items : []).slice(0, 5).map(sc);
  const featured = new Set(hero.map((c) => c[0])); // solo no repetir el hero; filas completas
  const rails = [];
  rows.forEach((r, i) => {
    const items = [];
    for (const it of r.items) { const c = sc(it); if (featured.has(c[0])) continue; items.push(c); if (items.length >= RAIL_SIZE) break; }
    if (items.length >= 4) rails.push({ id: "dr" + i, title: r.title, items });
  });
  return { hero, rails: rails.slice(0, MAX_RAILS) };
}
async function loadLive() {
  const cols = await channelsData();
  const groups = cols.filter((c) => (c.liveAddressList || []).some((x) => x.webPlayable)).map((c, i) => ({
    id: "lv" + i, title: c.columnName,
    items: (c.liveAddressList || []).filter((x) => x.webPlayable).slice(0, LIVE_PER_COL).map((x) => [x.channelCode, x.channelName || "", "", "live", "live:" + enc(x.channelCode), x.logoUrl || ""]),
  }));
  return { live: true, groups };
}
async function loadSports() {
  const { eventos } = await sportsData();
  // Guardo los NOMBRES de canal de cada evento (enlaces[].canal/nombre) para buscarlos en /api/channels
  // al tocar. Los enlaces "web" (tvf90) no se reproducen directo; se intenta por nombre.
  const slim = (eventos || []).slice(0, MAX_EVENTS).map((e) => {
    const canales = [];
    for (const x of e.enlaces || []) {
      for (const n of [x.canal, x.nombre]) if (n && !canales.includes(n)) canales.push(n);
      if (x.web) { const m = /stream=([^&]+)/.exec(x.web); if (m && !canales.includes(m[1])) canales.push(m[1]); } // slug tvf90, suele igualar el nombre normalizado
    }
    return compact({ deporte: e.deporte, liga: e.liga, inicio: e.inicio, local: e.local, visitante: e.visitante, matchId: e.matchId, localLogo: e.localLogo, visitanteLogo: e.visitanteLogo, marcador: e.marcador, canales: canales.slice(0, 8) });
  });
  return { sports: true, eventos: slim };
}

// Busca un canal reproducible por nombre (normaliza y compara en ambos sentidos: "TNT Sports Chile HD"
// del evento calza con "TNT Sports Chile" de /api/channels).
async function findChannelByName(name) {
  const cols = await channelsData();
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const t = norm(name);
  if (t.length < 3) return null;
  for (const c of cols) for (const x of c.liveAddressList || []) {
    if (!x.webPlayable) continue;
    const cn = norm(x.channelName);
    if (cn && (cn === t || cn.includes(t) || t.includes(cn))) return x;
  }
  return null;
}

async function loadSection(id) {
  const sec = sectionOf(id);
  if (sec.kind === "doramas") return loadDoramas();
  if (sec.kind === "live") return loadLive();
  if (sec.kind === "sports") return loadSports();
  return loadSeccion(sec);
}

const LOADED = [{ hide: "tabLoading" }, { show: "homeScroll" }];
const LOADING = [{ show: "tabLoading" }, { hide: "homeScroll" }];
async function tabPatch(id) {
  if (!cookieHeader()) return { state: { tab: id, data: null, error: false, needsAuth: true, slide: 0 }, ui: LOADED };
  try { return { state: { tab: id, data: { tab: id, ...(await loadSection(id)) }, error: false, needsAuth: false, slide: 0 }, ui: LOADED }; }
  catch (e) {
    log("tab failed", id, e.message);
    const needsAuth = isAuthError(e);
    return { state: { tab: id, data: null, error: !needsAuth, needsAuth }, ui: LOADED };
  }
}

// La ventana de verificación (Verificar y Activar Full FHD): bx_web (Path=/, 24 h) y bx_humano (Path=/api/bfhd, 4 h)
// llegan juntas al pasar el control de entrada; Kino guarda las dos en cookieHeader y luego envía thenEvent.
async function verifyWindow(thenEvent) {
  if (!kino.visualBrowser || !kino.visualBrowser.available)
    return { toast: { text: "Este aparato no puede abrir la ventana. Pega la cookie en los ajustes.", textEn: "This device can't open the window. Paste the cookie in settings." } };
  try {
    const r = await kino.visualBrowser.open({
      url: WEB_BASE + "/",
      title: "Verificación",
      // Kino 0.9.100+ ve bx_humano (Path=/api/bfhd) gracias a cookiePaths: la ventana se cierra en cuanto llegan las dos.
      // Uno anterior nunca la ve: esperarla dejaría la ventana abierta hasta el tiempo límite.
      doneWhen: { cookies: screenRefs() ? ["bx_web", "bx_humano"] : ["bx_web"] },
      // thenEvent: Kino guarda las cookies DESPUÉS de esta llamada (reinicia el runtime) y luego envía el evento.
      collect: { cookies: ["bx_web", "bx_humano"], cookiePaths: ["/api/bfhd"], storeAs: { setting: "cookieHeader", format: "header", thenEvent } },
      userAgent: "browser",
      hide: VERIFY_HIDE,
      timeoutMs: 300000,
    });
    if (r.status === "done" && r.stored) return { toast: { text: "Verificando…", textEn: "Verifying…" } };
    if (r.status === "timeout") return { toast: { text: "Se agotó el tiempo. Intenta de nuevo.", textEn: "Timed out. Try again." } };
    return { toast: { text: "No se completó la verificación.", textEn: "Verification not completed." } };
  } catch (err) { log("verificar falló", err.message); return { toast: { text: "No se pudo verificar.", textEn: "Couldn't verify." } }; }
}

// ---- TV: como MegaVideo ----
// El fondo del título con foco a pantalla completa, su logo (o nombre) y su línea arriba a la izquierda, y las filas debajo.
// Con focusDetails de Kino (caps), fondo, nombre, línea y logo son HUECOS que Kino llena del focusData de la tarjeta con foco,
// sin llamar al plugin; sin él quedan los del primer destacado. Un titleRail no lleva focusData por elemento: en la TV cada
// fila es un scroll de titleCard (cada una con el suyo). Los degradados son PNG con la forma justa para fit:"cover".
const SCRIM_RIGHT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAEACAYAAAADRnAGAAABZ0lEQVR42u3QIQ6AMAxA0YJEILj/IXFjsBAEI6nAonhNfpaabXnDNC9r3HOmWu/o7b2a2lIlneVl316q6c7njZbK//lsxvj5AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAiIgLbYQpKucNH4MAAAAASUVORK5CYII="; // 64x256: oscuro a la izquierda
const SCRIM_TOP = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAABACAYAAABsv8+/AAABJElEQVR42u3asRGAIBBFwZMxMjCw/4LoSQHb4GC3hIvefDiu+6kBAGylOAEA7OeMiOEMAGABAAAsAADAigHQnQEALAAAgAUAABAAAIAAAAByBkBzBgCwAAAAFgAAQAAAAAIAAMgZAJ8zAIAFAACwAAAAAgAAEAAAgAAAAAQAACAAAIBpAuB1BgCwAAAAAgAA8AQAAAgAAMATAABgAQAABAAAIAAAAH8AAAALAAAgAAAAAQAA+AMAAFgAAAABAAB4AgAAASAAAMATAABgAQAABAAAIAAAAAEAAAgAAEAAAAAzBUBzBgCwAAAAFgAAQAAAAAIAAMgZAN0ZAMACAABYAAAAAQAACAAAIGcADGcAAAsAAGABAABWU5wAACwAAIAFAABY0Q9K5jwgvEBQGgAAAABJRU5ErkJggg=="; // 512x64: detrás de la barra de TV
const TV_INFO_H = 240; // el bloque de arriba a la izquierda (deja libre la barra)
const KIND_WORD = { series: ["Serie", "Series"], movie: ["Película", "Film"] };
function tvFocusOf(c, L) {
  const [kes, ken] = KIND_WORD[c[3]] || KIND_WORD.movie;
  return compact({
    backdrop: c[6] || backdropOf(c[5]) || undefined, title: c[1], titleEn: c[1],
    subtitle: [kes, c[2]].filter(Boolean).join(" · "), subtitleEn: [ken, c[2]].filter(Boolean).join(" · "),
    ref: c[4] || c[0], kind: c[3], id: c[0], ...(L.focusLogo && c[7] ? { logo: c[7] } : {}),
  });
}
const MORE_ART = "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-moviebox/main/assets/";
function tvRail(r, focus, size = "medium") {
  const key = "tvRail-" + safeKey(r.id);
  return { type: "Column", key, gap: 8, children: [
    { type: "Text", key: key + "-t", style: "h5", bold: true, text: r.title, textEn: r.title },
    { type: "SingleChildScrollView", key: key + "-row", direction: "horizontal", gap: 12, children: [
      ...r.items.map((c) => ({ type: "titleCard", key: key + "-" + safeKey(c[0]), item: scard(c), size, ...(focus ? { focusData: focus(c) } : {}) })),
      // al final de la fila, no en su encabezado: desde la última tarjeta se llega con la flecha derecha, sin subir
      // un titleCard de Kino con arte propio (assets/ de este repo): toma el tamaño y la forma de las demás (póster u horizontal)
      ...(r.ref ? [{ type: "titleCard", key: key + "-more", size, onTap: { go: { browse: { ref: r.ref, title: r.title, titleEn: r.title } } },
        item: { id: key + "-more", ref: key + "-more", title: "Ver más", kind: "movie", poster: MORE_ART + "more-poster.png", backdrop: MORE_ART + "more-backdrop.png" } }] : []),
    ] },
  ] };
}
function tvHome(data, L) {
  const fd = L.focusDetails;
  const focus = fd ? (c) => tvFocusOf(c, L) : null;
  const hero = data.hero || [];
  const lead = hero[0] || (data.top || [])[0] || ((data.rails || [])[0] || { items: [] }).items[0];
  const f = lead ? tvFocusOf(lead, { focusLogo: true }) : null;
  const slot = (name) => (fd ? { focusSlot: name } : {});
  const side = sp(48 + L.left);
  const back = [
    ...(f && f.backdrop ? [{ type: "Image", key: "tvBackdrop", url: f.backdrop, fit: "cover", alt: f.title, positioned: FILL, ...slot("backdrop") }] : []),
    { type: "Image", key: "tvScrimRight", url: SCRIM_RIGHT, fit: "cover", alt: "", positioned: FILL },
    { type: "Image", key: "tvScrimDown", url: SCRIM, fit: "cover", h: 320, alt: "", positioned: { left: 0, right: 0, bottom: 0 } },
    { type: "Image", key: "tvScrimTop", url: SCRIM_TOP, fit: "cover", h: 120, alt: "", positioned: { top: 0, left: 0, right: 0 } },
  ];
  const head = { type: "Column", key: "tvHead", padding: { top: 0, bottom: 0, start: side, end: 0 }, positioned: { top: 0, left: 0, right: 0, height: TV_INFO_H }, children: [
    { type: "Spacer", key: "tvHeadTop", h: 64 },
    ...(f ? [{ type: "Column", key: "tvHeadText", w: 560, gap: 8, children: [
      // con focusLogo, un hueco de logo (Kino lo muestra y oculta el nombre mientras el título con foco tiene uno)
      ...(fd && L.focusLogo && f.logo ? [{ type: "Image", key: "tvLogoSlot", url: f.logo, fit: "contain", w: 320, h: 120, alignSelf: "start", alt: f.title, focusSlot: "logo" }] : []),
      !fd && f.logo ? { type: "Image", key: "tvLogo", url: f.logo, fit: "contain", w: 320, h: 120, alignSelf: "start", alt: f.title }
        : { type: "Text", key: "tvTitle", style: "h1", bold: true, maxLines: 1, text: f.title, textEn: f.title, ...slot("title") },
      { type: "Text", key: "tvSub", style: "caption", color: "muted", maxLines: 2, text: f.subtitle, textEn: f.subtitleEn, ...slot("subtitle") },
    ] }] : []),
  ] };
  const rows = [];
  if (hero.length) rows.push(tvRail({ id: "hero", title: "Destacados", items: hero }, focus, "large"));
  if (data.top && data.top.length === 10) rows.push(top10Node(data.top, focus));
  for (const r of data.rails || []) rows.push(tvRail(r, focus));
  const list = { type: "SingleChildScrollView", key: "tvRows", gap: 24, padding: { top: 0, bottom: 24, start: side, end: sp(16 + L.right) },
    positioned: { top: TV_INFO_H, left: 0, right: 0, bottom: 0 }, children: rows };
  return [...back, head, list];
}

// ---- Bienvenida (sin sesión) ----
// Como el muro de MegaVideo: apoyo voluntario (Ko-fi / Cafecito, los de xuper-plugin) y «Ingresar», que abre la ventana
// de verificación (Turnstile) y deja las cookies de la sesión. Sale al instalar y cada vez que la sesión vence.
const KOFI = "https://ko-fi.com/xuperplugins";
const CAFECITO = "https://cafecito.app/xuperpluginx";
const PW = {
  support: ["¿Quieres apoyar?", "Want to support?"],
  pitch: ["Apoyar es voluntario: si MovieBox te sirve, con lo que quieras, desde 1 dólar, nos ayudas a mantenerlo vivo para ti y para todos.",
    "Support is voluntary: if MovieBox is useful to you, any amount from 1 dollar helps keep it alive for you and everyone."],
  kofi: ["☕ Apoyar en Ko-fi", "☕ Support on Ko-fi"],
  cafecito: ["☕ Apoyar en Cafecito", "☕ Support on Cafecito"],
  scan: ["O escanea el código con tu celular:", "Or scan the code with your phone:"],
  enter: ["Ingresar", "Enter"],
  hint: ["Al ingresar pasas una verificación de seguridad de unos segundos, apoyes o no.", "Entering runs a security check of a few seconds, whether you support or not."],
};
const pw = (k, prop = "text") => tw(PW[k][0], PW[k][1], prop);
function paywallView(c) {
  const tv = c && c.device === "tv";
  const qr = (key, href, label) => ({ type: "Column", key: key + "Col", crossAxisAlignment: "center", gap: 4, children: [
    { type: "QrImage", key, value: href, size: "medium" },
    { type: "Text", key: key + "L", style: "caption", color: "muted", text: label },
  ] });
  const enter = { type: "ElevatedButton", key: "pwEnter", icon: "lock", ...(tv ? { autofocus: true } : {}), ...pw("enter", "labelText"), onPressed: { event: "verificar" } };
  const children = [
    tv
      ? { type: "Column", key: "pwSupportIn", gap: 12, crossAxisAlignment: "center", children: [
          { type: "Text", key: "pwSupport", style: "h4", bold: true, textAlign: "center", ...pw("support") },
          { type: "Text", key: "pwPitch", style: "p", textAlign: "center", ...pw("pitch") },
          { type: "Text", key: "pwScan", style: "caption", color: "muted", textAlign: "center", ...pw("scan") },
          { type: "Row", key: "pwQrs", mainAxisAlignment: "center", gap: 24, children: [qr("pwQrK", KOFI, "Ko-fi"), qr("pwQrC", CAFECITO, "Cafecito")] },
        ] }
      : { type: "Card", key: "pwSupportCard", variant: "outlined", children: [{ type: "Column", key: "pwSupportIn", padding: 16, gap: 12, crossAxisAlignment: "center", children: [
          { type: "Text", key: "pwSupport", style: "h4", bold: true, textAlign: "center", ...pw("support") },
          { type: "Text", key: "pwPitch", style: "p", textAlign: "center", ...pw("pitch") },
          { type: "ElevatedButton", key: "pwKofi", ...pw("kofi", "labelText"), onPressed: { go: { url: { href: KOFI, title: "MovieBox" } } } },
          { type: "ElevatedButton", key: "pwCafecito", ...pw("cafecito", "labelText"), onPressed: { go: { url: { href: CAFECITO, title: "MovieBox" } } } },
        ] }] },
    enter,
    { type: "Text", key: "pwHint", style: "caption", color: "muted", textAlign: "center", ...pw("hint") },
  ];
  return {
    type: "Scaffold",
    appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("close", "close", "Cerrar", "Close", { go: { close: true } }), title: { type: "Image", key: "brand", url: MOVIEBOX_LOGO, h: 24, w: 120, fit: "contain", alt: "MovieBox" } },
    body: { type: "SingleChildScrollView", key: "paywall", children: [{ type: "Column", key: "pwCol", crossAxisAlignment: "center", padding: 24, gap: 16, children }] },
  };
}

// ---- Piezas del árbol ----
const railSkeleton = (n) => ({ type: "Column", key: "skel" + n, gap: 8, children: [
  { type: "Skeleton", shape: "line", width: 120 },
  { type: "Row", gap: 12, sizes: ["compact"], children: [1, 2, 3].map((i) => ({ type: "Skeleton", shape: "card", key: "sk" + n + "c" + i, flex: 1 })) },
  { type: "Row", gap: 12, sizes: ["medium", "expanded"], children: [1, 2, 3, 4, 5, 6].map((i) => ({ type: "Skeleton", shape: "card", key: "sk" + n + "w" + i, flex: 1 })) },
] });
const heroSkeleton = (key) => ({ type: "Skeleton", key, shape: "block", height: HERO_H });
const failure = (key, retryEvent) => ({ type: "Column", key, gap: 12, crossAxisAlignment: "center", padding: 16, children: [
  { type: "errorState", key: key + "S", icon: "warning", ...tw("No pudimos cargar", "We could not load this", "title"), ...tw("Revisa tu conexión e inténtalo otra vez.", "Check your connection and try again.") },
  { type: "ElevatedButton", key: key + "R", icon: "refresh", ...tw("Reintentar", "Try again", "labelText"), onPressed: { event: retryEvent } },
] });

// ¿El error es por sesión (hay que pasar el control humano)?
function isAuthError(e) { return !!(e && (e.kinoCode === "auth_required" || e.code === "auth_required" || /auth_required|HTTP 40[13]/.test(e.message || ""))); }

// Panel que invita a pasar la verificación humana (en vez del error genérico), con un botón que abre visualBrowser.
const verifyPrompt = (key) => ({ type: "Column", key, gap: 12, crossAxisAlignment: "center", padding: 16, children: [
  { type: "errorState", key: key + "S", icon: "lock", ...tw("Verifica que eres humano", "Verify you're human", "title"), ...tw("MovieBox necesita que pases una verificación rápida para cargar el contenido.", "MovieBox needs a quick human check to load content.") },
  { type: "ElevatedButton", key: key + "B", icon: "lock", ...tw("Verificar", "Verify", "labelText"), onPressed: { event: "verificar" } },
] });
// Sin bx_humano, buena parte del catálogo no reproduce: un botón para activar Full FHD (dura ~4 h).
const fullFhdBanner = () => ({ type: "Row", key: "fullFhd", gap: 12, crossAxisAlignment: "center", padding: 12, radius: "medium", background: "surfaceVariant", children: [
  { type: "Icon", key: "fullFhdI", name: "bolt", color: "primary" },
  { type: "Text", key: "fullFhdT", flex: 1, style: "body", maxLines: 3, ...tw("Activa Full FHD para ver todo el catálogo: una verificación rápida (dura unas 4 horas).", "Turn on Full FHD to watch the whole catalogue: a quick check (lasts about 4 hours).") },
  { type: "ElevatedButton", key: "fullFhdB", ...tw("Activar Full FHD", "Turn on Full FHD", "labelText"), onPressed: { event: "fullfhd" } },
] });
const emptyTile = (key, icon, es, en, tEs, tEn) => ({ type: "emptyState", key, icon, ...tw(es, en, "title"), ...tw(tEs, tEn) });

const rail = (r) => ({ type: "titleRail", size: { compact: "small", medium: "medium", expanded: "medium" }, key: "rail-" + safeKey(r.id), title: r.title, titleEn: r.title, items: r.items.map(scard) });

// Top 10 de la semana: número grande (arte de megavideo) superpuesto al poster.
function top10Node(items, focus) {
  const h = 160, numH = 120, posterW = Math.round((h * 2) / 3);
  const cell = (c, i) => {
    const na = TOP_NUMBERS[i];
    if (!na) return null;
    const [url, aspect] = na;
    const [aw, ah] = aspect.split(":").map(Number);
    const numW = Math.round((numH * aw) / ah), lap = Math.round(numW * 0.45);
    return { type: "Stack", key: "top-" + safeKey(c[0]), w: snap(numW - lap + posterW), h, onTap: { go: { title: goTitle(c) } }, ...(focus ? { focusData: focus(c) } : {}), children: [
      { type: "Image", key: "topPoster-" + safeKey(c[0]), url: c[5] || undefined, aspect: "2:3", fit: "cover", h, w: snap(posterW), radius: "medium", alt: c[1], positioned: { left: numW - lap, top: 0 } },
      { type: "Image", key: "topN-" + safeKey(c[0]), url, aspect, fit: "contain", h: numH, w: snap(numW), alt: String(i + 1), positioned: { left: 0, bottom: 0 } },
    ] };
  };
  return { type: "Column", key: "top10", gap: 8, children: [
    heading("top10Title", "Top 10 de la semana", "Top 10 this week"),
    { type: "SingleChildScrollView", key: "top10Row", direction: "horizontal", gap: 16, children: items.slice(0, 10).map(cell).filter(Boolean) },
  ] };
}

function slide(c, i, L) {
  const kind = c[3] === "series" ? ["Serie", "Series"] : ["Película", "Film"];
  const sideL = sp(20 + L.left), sideR = sp(20 + L.right);
  return { type: "Stack", key: "slide-" + safeKey(c[0]), h: HERO_H, onTap: { go: { title: goTitle(c) } }, children: [
    { type: "Image", key: "slideImg-" + safeKey(c[0]), url: c[6] || backdropOf(c[5]) || c[5], fit: "cover", h: HERO_H, alt: c[1], positioned: FILL }, // TMDB w1280, si no el horizontal de cinebetix
    { type: "Image", key: "slideScrim-" + safeKey(c[0]), url: SCRIM, fit: "cover", h: HERO_H, alt: "", positioned: { top: 0, left: 0, right: 0 } }, // un Image no toma el alto de positioned: va con el de la foto
    { type: "Column", key: "slideText-" + safeKey(c[0]), gap: 12, positioned: { left: sideL, right: sideR, bottom: 16 }, children: [
      { type: "Row", key: "slideTagBox-" + safeKey(c[0]), alignSelf: "start", padding: { x: 8, y: 4 }, radius: "small", background: "primary", children: [{ type: "Text", key: "slideTag-" + safeKey(c[0]), style: "label", bold: true, ...tw("DESTACADO #" + (i + 1), "FEATURED #" + (i + 1)) }] },
      c[7] // el logo del título donde va su nombre (el nombre queda como texto para el lector de pantalla)
        ? { type: "Image", key: "slideLogo-" + safeKey(c[0]), url: c[7], fit: "contain", h: 80, w: 320, alignSelf: "start", alt: c[1] }
        : { type: "Text", key: "slideTitle-" + safeKey(c[0]), style: "h1", bold: true, maxLines: 2, text: c[1] },
      { type: "Text", key: "slideSub-" + safeKey(c[0]), style: "caption", color: "muted", maxLines: 1, text: [kind[0], c[2]].filter(Boolean).join(" · "), textEn: [kind[1], c[2]].filter(Boolean).join(" · ") },
      { type: "Row", key: "slideButtons-" + safeKey(c[0]), gap: 8, crossAxisAlignment: "center", children: [
        { type: "ElevatedButton", key: "watch-" + safeKey(c[0]), flex: 1, icon: "play", ...tw("Ver ahora", "Watch now", "labelText"), onPressed: { go: { play: goTitle(c) } } },
        { type: "TextButton", key: "info-" + safeKey(c[0]), ...tw("Más info", "More info", "labelText"), onPressed: { go: { title: goTitle(c) } } },
      ] },
    ] },
  ] };
}
function heroNode(hero, state, L) {
  const pages = hero.map((c, i) => slide(c, i, L));
  return [hero.length === 1 ? pages[0] : { type: "PageView", key: "hero" + hero.length, h: HERO_H, autoPlayMs: 6000, onPageChanged: "slide", children: pages }];
}

// Una tarjeta de canal (logo); al tocar, reproduce vía resolve(live:<code>).
function liveCell(c) {
  return { type: "Column", key: "ch-" + safeKey(c[0]), gap: 4, onTap: { go: { play: { ref: c[4], kind: "live", id: c[0], title: c[1] } } }, children: [
    { type: "Image", key: "chImg-" + safeKey(c[0]), url: c[5] || undefined, aspect: "16:9", fit: "contain", radius: "medium", background: "surfaceVariant", alt: c[1] },
    { type: "Text", key: "chName-" + safeKey(c[0]), style: "caption", maxLines: 1, textAlign: "center", text: c[1] },
  ] };
}
// Canales en vivo: un grid por columna/categoría.
function liveGrid(groups) {
  return groups.map((g, i) => ({ type: "Column", key: "lvcol" + i, gap: 8, children: [heading("lvh" + i, g.title, g.title), { type: "GridView", key: "lvgrid" + i, columns: GRID, gap: 12, children: g.items.map(liveCell) }] }));
}
// Búsqueda de canales (para el buscador cuando estás en TV en vivo): filtra webPlayable por nombre.
async function channelSearchCompact(q) {
  const cols = await channelsData();
  const needle = (q || "").toLowerCase();
  const out = [];
  for (const c of cols) for (const x of c.liveAddressList || []) {
    if (x.webPlayable && (x.channelName || "").toLowerCase().includes(needle)) out.push([x.channelCode, x.channelName || "", "", "live", "live:" + enc(x.channelCode), x.logoUrl || ""]);
    if (out.length >= 50) return out;
  }
  return out;
}

// Deportes: tarjetas por evento (logos de equipos, marcador/VS, hora, EN VIVO), agrupadas por deporte.
function teamBlock(logo, name, i, side) {
  return { type: "Column", key: "tm" + side + i, flex: 1, gap: 4, crossAxisAlignment: "center", children: [
    logo ? { type: "Image", key: "tl" + side + i, url: logo, width: 48, aspect: "1:1", fit: "contain", alt: name || "" } : { type: "Spacer", key: "ts" + side + i, h: 48 },
    { type: "Text", key: "tn" + side + i, style: "caption", bold: true, maxLines: 2, textAlign: "center", text: name || "" },
  ] };
}
function eventCard(e, i) {
  const m = e.marcador;
  const live = m && m.estado === "live";
  const hora = (/T(\d\d:\d\d)/.exec(e.inicio || "") || [])[1] || "";
  const canWatch = Array.isArray(e.canales) && e.canales.length;
  const center = { type: "Column", key: "ecc" + i, gap: 4, crossAxisAlignment: "center", children: [
    m ? { type: "Text", key: "es" + i, style: "h3", bold: true, text: m.local + "  -  " + m.visitante, ...(live ? { color: "primary" } : {}) }
      : { type: "Text", key: "evs" + i, style: "h5", bold: true, color: "muted", ...tw("VS", "VS") },
    live ? { type: "Row", key: "eb" + i, alignSelf: "center", padding: { x: 8, y: 4 }, radius: "small", background: "primary", children: [{ type: "Text", key: "et" + i, style: "label", bold: true, ...tw("● EN VIVO", "● LIVE") }] }
         : hora ? { type: "Text", key: "eh" + i, style: "caption", color: "muted", text: hora } : { type: "Spacer", key: "esp" + i, h: 16 },
  ] };
  return { type: "Column", key: "evcard" + i, background: "surface", radius: "medium", padding: 12, gap: 8, ...(canWatch ? { onTap: { event: "sportsWatch", arg: String(i) } } : {}), children: [
    { type: "Row", key: "evrow" + i, crossAxisAlignment: "center", gap: 8, children: [teamBlock(e.localLogo, e.local, i, "L"), center, teamBlock(e.visitanteLogo, e.visitante, i, "V")] },
    { type: "Text", key: "evlg" + i, style: "caption", color: "muted", maxLines: 1, textAlign: "center", text: [e.liga, canWatch ? null : "sin canal"].filter(Boolean).join(" · ") },
  ] };
}
function sportsNodes(data) {
  const evs = (data.eventos || []).slice(0, 40);
  if (!evs.length) return [emptyTile("noSports", "sports_soccer", "Sin eventos", "No events", "No hay eventos deportivos ahora.", "No sports events right now.")];
  const groups = {}, order = [];
  evs.forEach((e, i) => { const d = e.deporte || "Otros"; if (!groups[d]) { groups[d] = []; order.push(d); } groups[d].push(eventCard(e, i)); });
  const out = [heading("sportsH", "Agenda deportiva", "Sports schedule")];
  for (const d of order) {
    out.push({ type: "Text", key: "sph-" + safeKey(d), style: "h5", bold: true, text: d });
    out.push({ type: "GridView", key: "spg-" + safeKey(d), columns: { compact: 1, medium: 2, expanded: 2 }, gap: 12, children: groups[d] });
  }
  return out;
}

function pageNodes(state, tab, L) {
  const side = { top: 0, bottom: 0, start: sp(16 + L.left), end: sp(16 + L.right) };
  const gapTop = { type: "Spacer", key: "heroGap", h: snap(L.immersive ? L.top + 64 : 8) };
  const rows = (children) => ({ type: "Column", key: "homeRows", gap: 24, padding: side, crossAxisAlignment: "stretch", children });
  // Deja aire abajo para la barra de navegación inferior (NAV_H) + insets.
  const end = { type: "Spacer", key: "homeEnd", h: snap(L.bottom + (L.tv ? 16 : NAV_H + 16)) };
  const sec = sectionOf(tab);
  // Chips arriba = las secciones que NO van en la barra inferior (Inicio, Animación, En vivo, Deportes). En TV las da la TabBar.
  // Una sola fila: en scroll horizontal (si no caben, se deslizan en vez de saltar a otra fila) y con el nombre corto
  // de la barra inferior ("En vivo") cuando la sección lo tiene.
  const chips = L.tv ? [] : [{ type: "SingleChildScrollView", key: "chipsScroll", direction: "horizontal", children: [
    { type: "Chips", key: "sectionChips", value: tab, onChanged: { ui: LOADING, event: "tab" }, options: SECTIONS.filter((s) => !s.bar).map((s) => ({ value: s.id, ...tw(s.nav || s.es, s.navEn || s.en, "label") })) },
  ] }];
  if (state.needsAuth) return [gapTop, rows([verifyPrompt("tabVerify")]), end]; // sin sesión: solo el panel (ni chips, ni buscar, ni barra inferior)
  if (state.error) return [gapTop, rows([...chips, failure("tabError", "retry")]), end];
  const data = state.data && state.data.tab === tab ? state.data : null;
  if (!data) return [heroSkeleton("heroSkeleton"), rows([...chips, railSkeleton(1), railSkeleton(2)]), end];
  if (sec.kind === "live") return [gapTop, rows([...chips, ...(data.groups && data.groups.length ? liveGrid(data.groups) : [emptyTile("noLive", "bolt", "Sin canales", "No channels", "No hay canales disponibles ahora.", "No channels available now.")])]), end];
  if (sec.kind === "sports") return [gapTop, rows([...chips, ...sportsNodes(data)]), end];
  const out = [];
  if (data.hero && data.hero.length) out.push(...heroNode(data.hero, state, L)); else out.push(gapTop);
  const body = [...(hasHumano() || !screenRefs() ? [] : [fullFhdBanner()]), ...chips];
  if (data.top && data.top.length === 10) body.push(top10Node(data.top));
  body.push(...(data.rails || []).map(rail));
  if (!body.length) body.push(emptyTile("emptyTab", "info", "Nada por aquí", "Nothing here", "Esta sección no tiene títulos todavía.", "This section has no titles yet."));
  return [...out, rows(body), end];
}

// ---- Búsqueda ----
const searchOpenOps = (L) => [...(L.tv ? [{ hide: "tvNav" }] : [{ hide: "bottomNav" }, ...(L.immersive ? [{ hide: "topBar" }] : [])]), { show: "searchBar" }, { show: "found" }, { focus: "q" }];
const searchCloseOps = (L) => [{ hide: "searchBar" }, { hide: "found" }, { clear: "q" }, ...(L.tv ? [{ show: "tvNav" }] : [{ show: "bottomNav" }, ...(L.immersive ? [{ show: "topBar" }] : [])])];
const SEARCHING = { ui: [{ show: "searchLoading" }, { hide: "foundBody" }], event: "search" };
const SEARCHED = [{ hide: "searchLoading" }, { show: "foundBody" }];
function foundBody(state) {
  if (state.searchError) return failure("searchError", "search");
  if (!Array.isArray(state.found)) return { type: "Text", key: "searchHint", color: "muted", padding: 16, ...tw("Escribe y pulsa buscar.", "Type and press search.") };
  if (!state.found.length) return emptyTile("noResults", "search", "Sin resultados", "No results", "Prueba con otro nombre.", "Try another name.");
  if (state.foundLive) return { type: "GridView", key: "foundLiveGrid", columns: GRID, gap: 12, children: state.found.map(liveCell) };
  return { type: "titleGrid", key: "foundGrid", columns: GRID, items: state.found.map(scard) };
}

function mainView(c) {
  const state = c.state || {};
  if (state.needsAuth) return paywallView(c); // sin sesión: la bienvenida; «Ingresar» abre la verificación
  const L = look(c);
  const tabs = SECTIONS.map((s) => s.id);
  const tab = tabs.includes(state.tab) ? state.tab : tabs[0];
  const headH = snap(L.tv ? 64 : L.immersive ? L.top + 8 + PILL_H + 8 : 64);
  const topPad = L.immersive ? L.top + 8 : 8;
  const close = { ui: searchCloseOps(L), event: "searchClosed" };
  const search = { ui: searchOpenOps(L), event: "searchOpened" };
  // Barra superior flotante (immersive): logo a la izquierda, buscar a la derecha. Las pills de
  // categorías NO van aquí (sobre el hero) sino dentro del contenido, encima del Top 10 (pageNodes).
  const locked = !!state.needsAuth; // sin sesión nada navega ni busca: solo el panel Verificar
  const searchBtn = { type: "Stack", key: "searchHolder", w: PILL_H, h: PILL_H, radius: "full", background: "surface", children: [iconButton("searchButton", "search", "Buscar", "Search", search)] };
  // right: +56 deja libre la X (Cerrar) que Kino dibuja arriba a la derecha, para que no se superponga con Buscar.
  const topBar = { type: "Row", key: "topBar", gap: 8, crossAxisAlignment: "center", positioned: { top: topPad, left: L.left + 12, right: L.right + 56 }, children: [
    { type: "Image", key: "brandTop", url: MOVIEBOX_LOGO, h: 24, w: 120, fit: "contain", alt: "MovieBox" },
    { type: "Spacer", key: "topSpacer", flex: 1 },
    ...(locked ? [] : [searchBtn]),
  ] };
  const tvNav = { type: "Row", key: "tvNav", gap: 8, crossAxisAlignment: "center", positioned: { top: 8, left: 48, right: 48 }, children: [
    { type: "Image", key: "tvName", url: MOVIEBOX_LOGO, h: 32, w: 160, fit: "contain", alt: "MovieBox" },
    ...(locked ? [] : [
      { type: "TabBar", key: "tvTabs", flex: 1, divider: false, value: tab, onChanged: { ui: LOADING, event: "tab" }, tabs: SECTIONS.map((s) => ({ value: s.id, ...tw(s.es, s.en, "label") })) },
      iconButton("tvSearch", "search", "Buscar", "Search", search),
    ]),
  ] };
  const searchBar = { type: "Row", key: "searchBar", hidden: true, gap: 4, crossAxisAlignment: "center", h: PILL_H, radius: "full", background: "surface", padding: { top: 0, bottom: 0, start: 4, end: 8 }, positioned: { top: L.tv ? 8 : topPad, left: L.tv ? 48 : L.left + 12, right: L.tv ? 48 : L.right + 64 }, children: [
    iconButton("closeSearch", "arrow_back", "Cerrar búsqueda", "Close search", close),
    { type: "TextField", key: "q", flex: 1, kind: "search", maxLength: 200, ...tw("Buscar en MovieBox", "Search MovieBox", "hintText"), onSubmitted: SEARCHING, trailingIcon: "search", ...tw("Buscar", "Search", "trailingLabel"), onTrailingTap: SEARCHING },
  ] };
  const tvData = L.tv && !state.error && state.data && state.data.tab === tab && !["live", "sports"].includes(sectionOf(tab).kind) ? state.data : null;
  const page = tvData ? { type: "Stack", key: "homeScroll", positioned: FILL, children: tvHome(tvData, L) }
    : { type: "SingleChildScrollView", key: "homeScroll", positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: pageNodes(state, tab, L) };
  const loading = { type: "SingleChildScrollView", key: "tabLoading", hidden: true, positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: [heroSkeleton("loadingHero"), { type: "Column", key: "loadingRows", gap: 24, padding: PAD, children: [railSkeleton(7), railSkeleton(8)] }] };
  const found = { type: "Column", key: "found", hidden: true, background: "surface", positioned: FILL, children: [
    { type: "Spacer", key: "foundTop", h: headH },
    { type: "SingleChildScrollView", key: "foundScroll", flex: 1, padding: PAD, children: [{ type: "Column", key: "searchLoading", hidden: true, children: [railSkeleton(9)] }, { type: "Column", key: "foundBody", children: [foundBody(state)] }] },
  ] };
  // Barra de navegación inferior (fija, icono + etiqueta, activo resaltado) — reemplaza los chips de arriba.
  const navItem = (s) => { const col = s.id === tab ? "primary" : "muted"; return { type: "Column", key: "nav-" + s.id, flex: 1, gap: 4, crossAxisAlignment: "center", onTap: { ui: LOADING, event: "tab", arg: s.id }, children: [
    { type: "Icon", key: "navi-" + s.id, name: s.icon, color: col },
    { type: "Text", key: "navt-" + s.id, style: "label", maxLines: 1, textAlign: "center", color: col, ...tw(s.nav || s.es, s.navEn || s.en) },
  ] }; };
  const bottomNav = { type: "Row", key: "bottomNav", background: "surface", crossAxisAlignment: "center", padding: { top: 8, bottom: sp(8 + L.bottom), start: sp(4 + L.left), end: sp(4 + L.right) }, positioned: { left: 0, right: 0, bottom: 0 }, children: SECTIONS.filter((s) => s.bar).map(navItem) };
  const floating = L.tv ? [tvNav] : [...(L.immersive ? [topBar] : []), ...(locked ? [] : [bottomNav])];
  const appBar = { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("close", "close", "Cerrar", "Close", { go: { close: true } }), title: { type: "Image", key: "brand", url: MOVIEBOX_LOGO, h: 24, w: 120, fit: "contain", alt: "MovieBox" }, actions: [...(locked ? [] : [iconButton("searchButton2", "search", "Buscar", "Search", search)]), iconButton("settingsButton", "settings", "Ajustes", "Settings", "openSettings")] };
  // Recién verificado: la pantalla ya se ve (esqueleto) y un tic carga la pestaña sin hacer esperar a la persona.
  const every = state.pendingLoad && !state.data ? { every: { ms: 1000, event: "loadTab" } } : {};
  return { type: "Scaffold", ...every, ...(L.immersive ? { immersive: true } : {}), ...(state.searching ? { onBack: close } : {}), ...(L.immersive || L.tv ? {} : { appBar }), body: { type: "Stack", key: "cine", children: [page, loading, found, ...floating, searchBar] } };
}

function safeStorage(k) { try { return (kino.storage && kino.storage.get(k)) || ""; } catch (e) { return ""; } }
function settingsView() {
  return { type: "Scaffold", appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("back", "arrow_back", "Volver", "Back", "back"), ...tw("Ajustes", "Settings", "title") },
    body: { type: "SingleChildScrollView", key: "settings-page", padding: PAD, gap: 12, children: [
      { type: "Text", key: "settingsHint", color: "muted", ...tw("Idioma de audio y calidad preferidos.", "Preferred audio language and quality.") },
      ...(kino.config.get("probarOculto") ? [{ type: "Text", key: "ocultoInfo", style: "caption", ...tw("Verificación oculta: " + (safeStorage("ocultoInfo") || "todavía no se ha probado (dale Reproducir a algo)"), "Hidden verification: " + (safeStorage("ocultoInfo") || "not tried yet (play something)")) }] : []),
      { type: "settings", key: "form" },
    ] } };
}

// ==================== EXPORTS del contrato ====================
export async function search(query) {
  const q = typeof query === "string" ? query : (query && query.q) || "";
  if (!q.trim()) return [];
  return quietWithoutSession(async () => (await searchItems(q, 30)).map(classic));
}

// Sin sesión (recién instalado, o la cookie venció) el Inicio y la búsqueda global quedan vacíos en silencio: el aviso
// «Verificar» vive en la pantalla de MovieBox; un error aquí sale como «El Inicio no cargó» antes de que la persona pueda verificar.
async function quietWithoutSession(fn) {
  if (!cookieHeader()) return [];
  try { return await fn(); } catch (e) { if (isAuthError(e)) return []; throw e; }
}

export async function home() { return quietWithoutSession(homeRows); }

async function homeRows() {
  const r = await vodHomeRaw();
  const data = (r && r.data) || {};
  const rows = [];
  const recent = await recentRow();
  const seen = new Set(); // dedupe: cada título en una sola fila (las shelves se solapan mucho)
  if (recent) { rows.push({ ...recent, items: recent.items.map(classic) }); recent.items.forEach((it) => seen.add(it.id)); }
  (data.shelves || []).forEach((shelf, i) => {
    const items = [];
    for (const it of shelf.items || []) {
      const m = toItem(it);
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      items.push(classic(m));
      if (items.length >= 30) break;
    }
    if (items.length) rows.push({ id: shelfId(i), title: shelf.title || shelf.name || "", items });
  });
  return rows.slice(0, 20);
}

// browse pagina un ref "q:<texto>" sobre bfhd/search (limit creciente). shortcut: bfhd/search no
// tiene offset; se re-pide con limit mayor y se corta la página. Migrar si aparece endpoint con page.
export async function browse(ref, cursor) {
  await null; // los checks de abajo pueden lanzar: nunca antes del primer await
  const f = /^fila:([a-z]{1,20}):(\d{1,3})$/.exec(ref || "");
  if (f) { // «Ver más» de una fila de la pantalla: todos sus títulos (la sección no pagina)
    if (cursor) return { items: [] };
    const s = await apiGet("api/bfhd/seccion", { id: f[1] }, WEB_BASE);
    const fila = ((s && s.filas) || [])[Number(f[2])];
    if (!fila) throw kino.error("not_found", "fila no encontrada");
    return { items: (fila.items || []).map(toItem).map(classic) };
  }
  const m = /^q:(.+)$/.exec(ref || "");
  if (!m) throw kino.error("not_found", "fila no encontrada");
  const q = dec(m[1]);
  const page = cursor ? Number(cursor) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 100) throw kino.error("not_found", "página inválida");
  const all = await searchItems(q, page * 30);
  const items = all.slice((page - 1) * 30, page * 30).map(classic);
  return { items, next: all.length >= page * 30 ? String(page + 1) : undefined };
}
// Arte y datos de la ficha de Kino desde bfhd/title (póster y fondo con cookie → handles imageSource). Kino no toma el
// fondo de TMDB: sin esto, una ficha abierta desde la pantalla (go.title, sin tarjeta) queda sin imagen grande.
function titleArt(t) {
  if (!t || typeof t !== "object") return {};
  const pic = (u) => (u ? imgRef(posterUrl(u)) : undefined);
  const genres = Array.isArray(t.genres) ? t.genres.map((g) => (typeof g === "string" ? g : g && (g.name || g.nombre))).filter((g) => typeof g === "string" && g).slice(0, 5) : undefined;
  const rating = Number(t.rating);
  return compact({
    title: t.title || undefined, poster: pic(t.poster), backdrop: pic(t.backdrop), overview: overviewOf(t) || (typeof t.overview === "string" ? t.overview.slice(0, 400) : undefined),
    year: /^\d{4}$/.test(String(t.year || "")) ? String(t.year) : undefined, genres: genres && genres.length ? genres : undefined,
    rating: rating > 0 && rating <= 10 ? rating : undefined,
  });
}

// La ficha de una PELÍCULA (Kino pregunta details; la de una serie lee episodes().series). Solo llena lo que falta.
export async function details(ref) {
  const r = String(ref || "");
  if (!r.startsWith("vod:") || !cookieHeader()) return null;
  const d = decodeRef(r);
  if (!d.contentId) return d.poster ? { poster: imgRef(d.poster) } : null;
  try {
    const t = await apiGet("api/bfhd/title", { id: d.contentId }, WEB_BASE);
    const out = titleArt(t);
    log("details", d.contentId.slice(0, 8), "bfhd/title:", Object.keys(t || {}).join(","), "→", Object.keys(out).join(","));
    return out;
  }
  catch (e) { log("details falló", e && e.message); return d.poster ? { poster: imgRef(d.poster) } : null; }
}

export async function episodes(ref) {
  if (String(ref).startsWith("dorama:")) return doramasEpisodes(ref);
  const d = decodeRef(ref);
  if (d.type !== "tv") return { episodes: [] };
  let cid = d.contentId;
  if (!cid) {
    const res = await searchRaw(d.title, 10);
    const m = res.find((x) => String(x.tmdbId) === String(d.tmdbId) && x.isSeries) || res.find((x) => x.isSeries);
    cid = m && m.id;
  }
  if (!cid) return { episodes: [] };
  const t = await apiGet("api/bfhd/title", { id: cid }, WEB_BASE);
  const seasons = (t && t.seasons) || [];
  const out = [];
  for (const s of seasons) for (const e of s.episodes || []) {
    if (e.ok === false) continue;
    out.push({ season: Number(s.season), number: Number(e.n), ref: ref + ":" + s.season + ":" + e.n, title: "T" + s.season + " · E" + e.n });
  }
  return { series: compact({ ...titleArt(t), title: d.title || (t && t.title) || undefined }), episodes: out };
}

export async function resolve(ref) {
  const scheme = String(ref).split(":")[0];
  if (scheme === "dorama") return withRenew(resolveDorama, ref);
  if (scheme === "live") return withRenew(resolveLive, ref); // los canales no van a "Seguir viendo"
  const s = await withRenew(resolveVod, ref);
  try { const d = decodeRef(ref); if (d.tmdbId) historyAdd({ id: d.tmdbId, ref, title: d.title, kind: d.type === "tv" ? "series" : "movie", year: d.year, poster: d.poster }); } catch (e) { /* best-effort */ }
  return s;
}

export async function liveCategories() {
  const cols = await channelsData();
  return cols
    .filter((c) => (c.liveAddressList || []).some((x) => x.webPlayable))
    .map((c) => { const id = colId(c.columnName); return compact({ id, title: c.columnName, genre: LIVE_GENRE[id] }); });
}
export async function liveChannels(arg) {
  const catId = arg && arg.categoryId;
  const page = arg && arg.cursor ? Number(arg.cursor) : 1;
  const cols = await channelsData();
  const col = cols.find((c) => colId(c.columnName) === catId) || cols[0];
  if (!col) return { items: [], next: null };
  const all = (col.liveAddressList || []).filter((x) => x.webPlayable).map((x) => liveChannelItem(x, colId(col.columnName)));
  const size = 100;
  const items = all.slice((page - 1) * size, page * size);
  return { items, next: all.length > page * size ? String(page + 1) : null };
}
export async function guide(arg) {
  await null;
  return []; // sin EPG en v1
}
export async function liveSearch(arg) {
  const q = (typeof arg === "string" ? arg : (arg && arg.query) || "").toLowerCase();
  const cols = await channelsData();
  const out = [];
  for (const c of cols) for (const x of c.liveAddressList || []) {
    if (x.webPlayable && (x.channelName || "").toLowerCase().includes(q)) out.push(liveChannelItem(x, colId(c.columnName)));
  }
  return out.slice(0, 60);
}
// ==================== Telegram (telegram.js 1.2.0, copia dorada de _standard/src/std) ====================
// Interruptor remoto del dueño: bienvenida una vez por aparato y botón flotante en el inicio. Va en un cierre porque este
// plugin es un solo archivo sin build (sus nombres no chocan con los del plugin).
const { tgOpen, tgPlainHome, tgDecorate, tgHandle } = (() => {
  // telegram 1.2.0 — the Telegram welcome and floating button of the xuper-plugin plugins (owner request 2026-12-19; spec:
  // C:\dev\xuper-plugin\_standard\TELEGRAM-WELCOME.md; golden copy: C:\dev\xuper-plugin\_standard\src\std\telegram.js).
  // Self-contained (no imports): std plugins get it inside src/std; any other plugin copies this file as it is.
  //
  // Everything is behind the owner's remote switch (CONFIG_URL, key `telegram`), read from the answer to the reserved `open`
  // event and kept 15 minutes in kino.storage; a failed read uses the last one kept, and with none ever read nothing shows.
  // - Welcome, once per device and welcomeVersion: drawn IN PLACE of the home (1.2.0; the 1.1.0 pop-up opened through `ui` never
  //   showed on a phone: Kino drops it when std's background tab tick supersedes the render it waits for). TV: the picture (a QR
  //   to scan) and Close; phone: the picture (a tap or "Unirme" opens the group) and Close. Marked seen on Close or Join.
  // - The floating button on the home: opens the group through Kino's own link sheet (a QR on a TV).
  // screen() stays pure: both come from `state.tg`, which the `open` answer sets (tgOpen) and `tgJoin` updates (tgHandle).

  const CONFIG_URL = "https://raw.githubusercontent.com/xuper-plugin/kino-assets/main/config.json";
  // Shape defaults only: nothing is ever drawn without a valid config, which gives the real url and pictures.
  const TG_URL = "https://t.me/Kinoapptv";
  const IMG_TV = "https://raw.githubusercontent.com/xuper-plugin/kino-assets/main/telegram/welcome-tv.jpg";
  const IMG_PHONE = "https://raw.githubusercontent.com/xuper-plugin/kino-assets/main/telegram/welcome-phone.jpg";
  /** kino.storage key of the welcome shown on this device: JSON `{ at, v }` (v: the config's welcomeVersion then). */
  const KEY = "tgSeen"; // 1.2.0: not "tgWelcome", which 1.1.0 marked at open even when Kino dropped the pop-up
  /** kino.storage key of the last config read: JSON `{ at, cfg }` (cfg null: read but switched off or not valid). */
  const CFG_KEY = "tgConfig";
  const CFG_TTL_MS = 5 * 60 * 1000; // a change to the switch reaches people within ~10 min (GitHub raw ~5 + this)
  const CFG_TIMEOUT_MS = 8000; // mobile data on a first connection can take a few seconds
  const CFG_RETRY_MS = 60 * 1000; // after a failed read, try again a minute later (not 15: one bad moment must not hide it for long)

  // `k` defaults to the runtime's global `kino`; std passes its own (tests give a fake one).
  const host = (k) => k || globalThis.kino;
  const isHttps = (s) => typeof s === "string" && s.length <= 2048 && /^https:\/\/[^\s/]+\.[^\s/]+\/\S*$/.test(s);
  const isTgUrl = (s) => isHttps(s) && (s.startsWith("https://t.me/") || s.startsWith("https://telegram.me/"));

  /**
   * The config's `telegram` object, checked strictly: the normalized config, or null (= off) when anything is not valid.
   * Booleans are true only when `true`; url must be a t.me / telegram.me https link, the pictures https; welcomeVersion an
   * integer >= 1; exclude (optional) a list of plugin ids.
   */
  function tgParse(t) {
    if (!t || typeof t !== "object" || Array.isArray(t)) return null;
    if (!isTgUrl(t.url) || !isHttps(t.imageTv) || !isHttps(t.imagePhone)) return null;
    if (!Number.isInteger(t.welcomeVersion) || t.welcomeVersion < 1) return null;
    const exclude = t.exclude === undefined ? [] : t.exclude;
    if (!Array.isArray(exclude) || !exclude.every((x) => typeof x === "string")) return null;
    return { enabled: t.enabled === true, welcome: t.welcome === true, button: t.button === true, welcomeVersion: t.welcomeVersion,
      url: t.url, imageTv: t.imageTv, imagePhone: t.imagePhone, exclude };
  }

  const readCache = (k) => {
    try { const o = JSON.parse(host(k).storage.get(CFG_KEY) || "null"); return o && typeof o === "object" && Number.isFinite(o.at) ? o : null; } catch (_) { return null; }
  };

  /**
   * The switch: the kept copy within 15 minutes, else a fresh read; a failed read gives the last copy kept whatever its age
   * (none ever = null, off) and is not tried again for 15 minutes.
   */
  async function tgLoad(k) {
    const now = Date.now();
    const kept = readCache(k);
    if (kept && kept.cfg && now - kept.at >= 0 && now - kept.at < CFG_TTL_MS) return tgParse(kept.cfg);
    // A read failed a moment ago: the last good copy (none: off) without waiting on the network again.
    if (kept && Number.isFinite(kept.failAt) && now - kept.failAt >= 0 && now - kept.failAt < CFG_RETRY_MS) return kept.cfg ? tgParse(kept.cfg) : null;
    try {
      const r = await host(k).fetch(CONFIG_URL, { timeoutMs: CFG_TIMEOUT_MS });
      if (!r || !r.ok) throw new Error("config " + (r && r.status));
      let o = null;
      try { o = JSON.parse(await r.text()); } catch (_) { o = null; } // read but broken: off (kept, so it is not asked every opening)
      const cfg = tgParse(o && o.telegram);
      try { host(k).storage.set(CFG_KEY, JSON.stringify({ at: now, cfg })); } catch (_) { /* full storage: asked again next time */ }
      return cfg;
    } catch (_) {
      // The last good copy (none: off), its age kept, so the next opening after CFG_RETRY_MS asks again.
      const cfg = kept && kept.cfg ? tgParse(kept.cfg) : null;
      try { host(k).storage.set(CFG_KEY, JSON.stringify({ at: kept && kept.cfg ? kept.at : 0, cfg, failAt: now })); } catch (_) { /* full storage */ }
      return cfg;
    }
  }

  /** Whether this device has not seen the welcome of this config's welcomeVersion. A storage that fails reads as seen. */
  function tgShouldWelcome(cfg, k) {
    if (!cfg) return false;
    try {
      const o = JSON.parse(host(k).storage.get(KEY) || "null");
      const v = o && Number.isInteger(o.v) ? o.v : o ? 0 : -1;
      return v < cfg.welcomeVersion;
    } catch (_) { return false; }
  }

  /** Notes the welcome as seen (on its Close or Join: tgHandle). */
  function tgMarkWelcomed(v, k) {
    try { host(k).storage.set(KEY, JSON.stringify({ at: Date.now(), v })); } catch (_) { /* full storage: it may show once more */ }
  }

  /** The opening is the plain home: route "main" (or none) with no deep link's args. */
  function tgPlainHome(ev) {
    const r = ev && ev.route;
    return !r || ((r.name == null || r.name === "main") && !(r.args && typeof r.args === "object" && Object.keys(r.args).length));
  }

  /**
   * The `open` answer with the switch applied: `state.tg` = { fab, welcome, url, img } (or null: nothing shows). `welcome` is
   * true when the welcome is due and `allowWelcome` (the plain home, no gate or paywall on show); it is marked seen only when
   * the person closes or joins (tgHandle), so the home is drawn as the welcome until then. `id`: this plugin's manifest id (the
   * config's `exclude`); without one nothing shows. Never throws.
   */
  async function tgOpen(answer, ev, { id, allowWelcome = true, kino: k } = {}) {
    const base = answer && typeof answer === "object" ? answer : {};
    let tg = null;
    try {
      const cfg = typeof id === "string" && id ? await tgLoad(k) : null; // no id: nothing to show, nothing to read
      if (cfg && cfg.enabled && !cfg.exclude.includes(id)) {
        const welcome = !!allowWelcome && cfg.welcome && tgShouldWelcome(cfg, k);
        const tv = !!ev && ev.device === "tv";
        tg = { fab: cfg.button, welcome, url: cfg.url, img: tv ? cfg.imageTv : cfg.imagePhone };
      }
    } catch (_) { tg = null; }
    return { ...base, state: { ...(base.state || {}), tg } };
  }

  /** `state.tg` when it is one the `open` answer made (urls checked again), else null. */
  const tgOf = (ctx) => {
    const t = ctx && ctx.state && ctx.state.tg;
    return t && typeof t === "object" && isTgUrl(t.url) && isHttps(t.img) ? t : null;
  };
  // Kino's own «Abrir un enlace» sheet shows this under «Texto del plugin:» (at most 60 characters): say where the person goes.
  const LINK_TITLE = { es: "Vas a salir al grupo de Telegram oficial de Kino", en: "You will go to Kino's official Telegram group" };
  const goUrl = (url, lang) => ({ go: { url: { href: url, title: lang === "en" ? LINK_TITLE.en : LINK_TITLE.es } } });
  const JOIN = { event: "tgJoin", arg: "join" };
  const CLOSE = { event: "tgJoin", arg: "close" };

  /**
   * The welcome's body, drawn in place of the home while `state.tg.welcome` (no pop-up: Kino drops a pending `ui` open when a
   * background tick supersedes the render it waits for). TV: the 16:9 picture (its QR is scanned with the phone) and Close,
   * focused. Phone: the 3:4 picture (a tap joins), Join and Close. Centered and scrollable.
   */
  function tgWelcomeView(ctx) {
    const tv = !!ctx && ctx.device === "tv";
    const t = tgOf(ctx);
    const image = { type: "Image", key: "tgWelcomeImage", url: t ? t.img : tv ? IMG_TV : IMG_PHONE, aspect: tv ? "16:9" : "3:4", fit: "contain",
      alt: "Únete a Kino en Telegram", altEn: "Join Kino on Telegram" };
    const picture = tv ? { ...image, maxWidth: 560 } : { type: "Card", key: "tgWelcomeCard", flush: true, maxWidth: 400, onTap: JOIN, children: [image] };
    // Joining is optional: Close is a full button as visible as Join (owner, 2026-12-19), plus the usual X in the top right corner.
    // "Continuar", not "Cerrar": it goes on into the plugin, so nobody reads it as closing the plugin (owner, 2026-12-19).
    const close = { type: tv ? "ElevatedButton" : "Button", ...(tv ? {} : { variant: "secondary" }), key: "tgClose", icon: "arrow_forward",
      labelText: "Continuar", labelTextEn: "Continue", onPressed: CLOSE, ...(tv ? { autofocus: true } : {}) };
    const corner = { type: "IconButton", key: "tgCloseX", icon: "close", labelText: "Cerrar", labelTextEn: "Close", onPressed: CLOSE,
      positioned: { top: 8, right: 8 } };
    const framed = { type: "Stack", key: "tgWelcomeFrame", children: [picture, corner] };
    const buttons = tv ? [close] : [{ type: "ElevatedButton", key: "tgJoinButton", icon: "send", labelText: "Unirme", labelTextEn: "Join", onPressed: JOIN }, close];
    return { type: "SingleChildScrollView", key: "tgWelcome", flex: 1, children: [{ type: "Column", key: "tgWelcomeColumn", fill: true,
      padding: { compact: 16, expanded: 24 }, gap: 16, crossAxisAlignment: "center", children: [
        framed, { type: "Row", key: "tgWelcomeButtons", gap: 12, mainAxisAlignment: "center", children: buttons }] }] };
  }

  /** The floating "Telegram" button of the home: Kino's own link sheet (a QR on a TV), no plugin call. */
  function tgFab(ctx) {
    const t = tgOf(ctx);
    return { type: "FloatingActionButton", key: "tgFab", icon: "send", labelText: "Telegram", labelTextEn: "Telegram", onPressed: goUrl(t ? t.url : TG_URL, ctx && ctx.lang) };
  }

  /**
   * The answer to `tgJoin`: arg "close" (the welcome's Close) marks the welcome seen and draws the home again; anything else (the
   * welcome's picture or Join, or none) opens the link, marking a showing welcome seen. Null for any other event, or without a
   * `state.tg`. `k`: as tgOpen's (the welcomeVersion comes from the config kept by tgLoad).
   */
  function tgHandle(event, k) {
    const name = event && (event.name != null ? event.name : event.event);
    if (name !== "tgJoin") return null;
    const t = tgOf(event);
    if (!t) return null;
    const closing = event.arg === "close";
    if (!closing && !t.welcome) return goUrl(t.url, event.lang);
    const kept = readCache(k);
    const cfg = kept && tgParse(kept.cfg);
    if (cfg) tgMarkWelcomed(cfg.welcomeVersion, k);
    const state = { state: { tg: { ...t, welcome: false } } };
    return closing ? state : { ...goUrl(t.url, event.lang), ...state };
  }

  /**
   * A home tree with what `state.tg` allows. While the welcome is due: the welcome in place of the home, on a Scaffold that keeps
   * the home's `appBar` (a Scaffold's) and `every` (the background loading goes on); no FAB. Else the floating button (unless the
   * tree has one: Kino draws one per screen): a Scaffold gets it in its slot, any other root with children as a child, a root with
   * neither is wrapped in a Scaffold. Without a `state.tg` the tree comes back as it was. Never mutates the tree.
   */
  function tgDecorate(tree, ctx) {
    const t = tgOf(ctx);
    if (!t || (!t.fab && !t.welcome) || !tree || typeof tree !== "object") return tree;
    if (!t.welcome && ctx && ctx.device === "tv") return tree; // no floating button on a TV (owner, 2026-12-26)
    if (t.welcome) {
      // Back is left to Kino (it closes the screen; the welcome shows again on the next opening).
      return { type: "Scaffold", ...(tree.type === "Scaffold" && tree.appBar ? { appBar: tree.appBar } : {}),
        ...(tree.every ? { every: tree.every } : {}), body: tgWelcomeView(ctx) };
    }
    if (tree.type !== "Scaffold") {
      if (Array.isArray(tree.children)) {
        return tree.children.some((n) => n && n.type === "FloatingActionButton") ? tree : { ...tree, children: [...tree.children, tgFab(ctx)] };
      }
      return tgDecorate({ type: "Scaffold", body: tree }, ctx);
    }
    return tree.floatingActionButton ? tree : { ...tree, floatingActionButton: tgFab(ctx) };
  }
  return { tgOpen, tgPlainHome, tgDecorate, tgHandle };
})();

export async function screen(c) {
  const ctx = c && typeof c === "object" ? c : {};
  const name = ctx.route && ctx.route.name;
  if (name === "settings") return settingsView();
  const tree = mainView(ctx);
  return (ctx.state || {}).needsAuth ? tree : tgDecorate(tree, ctx); // Telegram: solo sobre el inicio dibujado, nunca sobre el panel Verificar
}

export async function screenEvent(ev) {
  const e = ev && typeof ev === "object" ? ev : {};
  const state = e.state || {};
  const tabs = SECTIONS.map((s) => s.id);
  switch (e.name) {
    case "open": {
      const p = await tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
      // Telegram: sin leer el interruptor mientras el panel Verificar tapa el inicio; la bienvenida solo sobre el inicio cargado
      return p.state.needsAuth ? p : tgOpen(p, e, { id: "moviebox", allowWelcome: !!p.state.data && tgPlainHome(e) });
    }
    case "tgJoin":
      return tgHandle(e);
    case "tab": { const id = e.arg || e.value; return tabs.includes(id) ? tabPatch(id) : null; }
    case "retry":
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
    case "verificar":
      return verifyWindow("verificado");
    case "fullfhd": // bx_humano llega en la MISMA respuesta que bx_web (POST /api/humano/web, Path=/api/bfhd):
      return verifyWindow("fullfhdListo"); // Kino 0.9.100+ la lee porque la página pidió /api/bfhd/…
    case "fullfhdListo": // el inicio ya estaba cargado: bx_humano solo cambia la reproducción, no hace falta recargar
      try { kino.storage.set("bxWeb", ""); } catch (e) { /* sin storage */ } // la ventana trajo un bx_web nuevo
      return { state: { needsAuth: false }, toast: { text: "Full FHD activo por unas 4 horas.", textEn: "Full FHD on for about 4 hours." } };
    case "verificado": // Kino ya guardó las cookies: el inicio (esqueleto) en el acto; el temporizador de la raíz lo carga
      try { kino.storage.set("bxWeb", ""); } catch (e) { /* sin storage */ } // la renovada en oculto queda vieja
      return { state: { needsAuth: false, error: false, data: null, slide: 0, pendingLoad: true } };
    case "loadTab": { // tic del temporizador que sigue a verificado: carga la pestaña y se apaga
      if (!state.pendingLoad) return null;
      const p = await tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
      return { ...p, state: { ...p.state, pendingLoad: null } };
    }
    case "slide":
      return { state: { slide: Number(e.value) || 0 } };
    case "searchOpened":
      return { state: { searching: true } };
    case "searchClosed":
      return { state: { searching: false, found: null, searchQ: null, searchError: false } };
    case "search": {
      const text = String(e.arg || e.value || (state.inputs && state.inputs.q) || "").trim();
      if (!text) return { toast: { text: "Escribe qué buscar", textEn: "Type what to look for" }, ui: SEARCHED };
      const live = state.tab === "envivo"; // en TV en vivo, el buscador filtra canales
      try {
        if (live) { const chans = await channelSearchCompact(text); return { state: { found: chans, foundLive: true, searchQ: text, searchError: false }, ui: SEARCHED }; }
        const found = await searchItems(text, 30); // URLs (no handles): la pantalla no acepta imageSource
        return { state: { found: found.slice(0, 60).map(sc), foundLive: false, searchQ: text, searchError: false }, ui: SEARCHED };
      } catch (err) { log("screen search failed", err.message); return { state: { found: null, foundLive: live, searchQ: text, searchError: true }, ui: SEARCHED }; }
    }
    case "sportsWatch": {
      const ev = (state.data && state.data.eventos || [])[Number(e.arg)];
      if (!ev) return null;
      for (const name of ev.canales || []) {
        const ch = await findChannelByName(name);
        if (ch) return { go: { play: { ref: "live:" + enc(ch.channelCode), kind: "live", id: ch.channelCode, title: ch.channelName } } };
      }
      // Sin match directo: abre el buscador de canales con el primer nombre, para que la persona elija.
      const first = (ev.canales || [])[0];
      if (first) { const chans = await channelSearchCompact(first); if (chans.length) return { state: { searching: true, found: chans, foundLive: true, searchQ: first }, ui: [{ show: "searchBar" }, { show: "found" }] }; }
      return { toast: { text: "No encontramos el canal de este evento", textEn: "Couldn't find this event's channel" } };
    }
    case "openSettings":
      return { route: { push: "settings" } };
    case "back":
      return { route: { pop: true } };
    default:
      return null;
  }
}

export async function widget() {
  try {
    const d = await vodHomeData();
    const recs = (d.recommends || []).filter((it) => it.type === "movie").slice(0, 6);
    return { title: "MovieBox", items: recs.map((it) => { const t = toItem(it); return compact({ title: (t.title || "").slice(0, 60), subtitle: t.year ? String(t.year).slice(0, 60) : undefined, image: t.poster, ref: t.ref, kind: "movie" }); }) };
  } catch (e) { return { title: "MovieBox", items: [] }; }
}

// imageSource: Kino pide aquí los pósters de las filas clásicas que llevan { source: "plugin", handle }.
// Solo acepta handles /api/bfhd/img?... (los que arma imgRef); el ancho se limita para no pasar de 256 KB.
const IMG_MIMES = ["image/jpeg", "image/png", "image/webp"];
export async function image(arg) {
  const handle = String((arg && arg.handle) || "");
  if (!/^\/api\/bfhd\/img\?[A-Za-z0-9=&%._-]{1,400}$/.test(handle)) throw kino.error("not_found", "handle de imagen desconocido");
  const cap = /[?&]k=b(&|$)/.test(handle) ? 780 : 500; // el fondo de la ficha se ve grande; los pósters bastan con 500
  const url = WEB_BASE + handle.replace(/([?&]w=)(\d+)/, (_, p, w) => p + Math.min(Number(w), cap));
  const r = await kino.fetch(url, { headers: appHeaders({ Accept: "image/webp,image/jpeg,image/png" }) });
  if (r.status === 401 || r.status === 403) throw kino.error("auth_required", "imagen " + r.status);
  if (r.status < 200 || r.status >= 300) throw kino.error("not_found", "imagen " + r.status);
  const mime = String((r.headers && r.headers["content-type"]) || "").split(";")[0].trim();
  if (!IMG_MIMES.includes(mime)) throw kino.error("not_found", "no es una imagen: " + mime);
  return { bytes: r.base64(), mime };
}

// Ajuste-acción "Verificar": abre una ventana visualBrowser en cinebetix.com para que la persona pase el
// control humano (Cloudflare Turnstile); Kino guarda la cookie `bx_web` en el ajuste password `cookieHeader`
// y la ventana se cierra sola al tenerla. Sin visualBrowser (escritorio / aparato sin WebView): pegar a mano.
export async function action(key) {
  if (key !== "verificar") return;
  if (!kino.visualBrowser || !kino.visualBrowser.available) {
    return { message: "Este aparato no puede abrir la ventana. Entra a cinebetix.com en un navegador, copia la cookie bx_web y pégala en el campo de abajo." };
  }
  try {
    const r = await kino.visualBrowser.open({
      url: WEB_BASE + "/",
      title: "Verificación",
      doneWhen: { cookies: screenRefs() ? ["bx_web", "bx_humano"] : ["bx_web"] }, // ver verifyWindow
      collect: { cookies: ["bx_web", "bx_humano"], cookiePaths: ["/api/bfhd"], storeAs: { setting: "cookieHeader", format: "header" } },
      userAgent: "browser",
      hide: VERIFY_HIDE,
      timeoutMs: 300000,
    });
    if (r.status === "done" && r.stored) { try { kino.storage.set("bxWeb", ""); } catch (e) { /* sin storage */ } }
    if (r.status === "done" && r.stored) return { message: "Verificado ✓ Ya puedes usar MovieBox." };
    if (r.status === "timeout") return { message: "Se agotó el tiempo. Intenta de nuevo." };
    return { message: "No se completó la verificación." };
  } catch (e) {
    return { message: "No se pudo abrir la verificación: " + (e && e.message || "error") };
  }
}

// Helpers expuestos solo para los tests (Kino nunca los llama).
export const _t = { apiGet, apiPost, withQuery, toItem, toRow, posterUrl, vodRef, epRef, decodeRef, isSeriesItem, overviewOf, compact, doramaItem, doramasRows, sportsData, sportsStandings, historyAdd, recentRow, audioPref, sc, scard, appHeaders, cookieHeader, absUrl };
