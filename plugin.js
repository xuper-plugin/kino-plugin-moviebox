// MovieBox — plugin de Kino. Fork de kinotvapp/kino-plugin-archive; capa de datos = Cinebetix.
// Un solo archivo, sin build: contrato arriba, pantalla abajo (como archive).
// API: https://api-tv.cinebetix.com (+ cinebetix.com para búsqueda/detalle y relay en vivo).

// ==================== API (Task 2) ====================
const API_BASE = "https://api-tv.cinebetix.com";
const WEB_BASE = "https://cinebetix.com"; // búsqueda y detalle de serie (bfhd) + relay en vivo

function appHeaders(extra) {
  return { "X-Bettix-Key": kino.secret("apiKey"), "X-Bettix-App": "play/8", Accept: "application/json", ...(extra || {}) };
}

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

// ref VOD: lleva lo que vod/sources necesita (tmdbId, type, title, year, isAnime) + contentId hex si lo
// conocemos (items de search; en vod/home no viene). episodes() usa el contentId para bfhd/title.
function vodRef(x) {
  return ["vod", vodType(x), x.tmdbId, x.year || "", enc(x.title || x.name || ""), enc(x.originalTitle || ""), isAnimeItem(x) ? 1 : 0, contentIdOf(x)].join(":");
}
function epRef(x, season, episode) { return vodRef(x) + ":" + season + ":" + episode; }

function decodeRef(ref) {
  const p = String(ref).split(":");
  return { scheme: p[0], type: p[1], tmdbId: p[2], year: p[3] || "", title: dec(p[4] || ""), originalTitle: dec(p[5] || ""), isAnime: p[6] === "1", contentId: p[7] || "", season: p[8], episode: p[9] };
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

function subUrl(u) { return /^https?:/.test(u) ? u : API_BASE + u; }

function qualityPref() { return kino.config.get("quality") || "auto"; }

// ==================== DORAMAS (Task 5) ====================
// DramaBx (api-tv). Catálogo con shelves; detalle con episodes; stream.m3u8 -> 302 a un MP4 en CDN
// (header-free, URL firmada por Expires). kind "series". refs: dorama:<bookId> y dorama:ep:<bookId>:<chapter>.
function doramaItem(x) {
  return compact({ id: x.id, ref: "dorama:" + x.id, title: x.title || "", kind: "series", poster: x.coverUrl, overview: (x.synopsis || "").slice(0, 400) || undefined });
}

async function doramasRows() {
  const c = await apiGet("api/dramabx/catalog.json");
  const rows = [];
  ((c && c.shelves) || []).forEach((s, i) => {
    const items = (s.items || []).map(doramaItem);
    if (items.length) rows.push({ id: "drama" + i, title: s.title || "", items });
  });
  return rows;
}

async function doramasEpisodes(ref) {
  const p = String(ref).split(":");
  const bookId = p[1] === "ep" ? p[2] : p[1];
  if (!bookId) return { episodes: [] };
  const d = await apiGet("api/dramabx/detail", { id: bookId });
  const data = (d && d.data) || {};
  const episodes = (data.episodes || []).map((e) => ({
    season: 1, number: Number(e.serialNumber), ref: "dorama:ep:" + bookId + ":" + e.serialNumber, title: e.title || "Capítulo " + e.serialNumber,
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
  const r = await apiGet("api/channels", null, WEB_BASE);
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
// VOD: vod/sources (tmdbId+title+type+year[+season+episode]) -> fuente "direct" = MP4 progresivo en
// api-tv (host declarado) que EXIGE el header X-Bettix-Key -> signing:"request" + sign() (el marker de
// secreto no vale en Stream.headers; sign() sí puede llamar kino.secret). Subtítulos no piden header.
async function resolveVod(ref) {
  const d = decodeRef(ref);
  if (!d.tmdbId) throw kino.error("unavailable", "no se puede resolver sin tmdbId");
  const body = {
    tmdbId: d.tmdbId, title: d.title, originalTitle: d.originalTitle,
    type: d.type === "tv" ? "tv" : "movie", year: d.year, quality: qualityPref(),
    season: Number(d.season || 0), episode: Number(d.episode || 0), isAnime: d.isAnime,
  };
  const r = await apiPost("api/vod/sources", body);
  const sources = (r && r.data) || [];
  // Video por HLS (unlimplay): el MP4 "direct" exige X-Bettix-Key y signing solo vale para HLS; el
  // relay HLS pasa por sign(). Subtítulos del source "direct" (no piden header, van sueltos).
  const hls = sources.find((s) => (s.id === "unlimplay" || s.type === "hls") && s.embedUrl);
  if (!hls) throw kino.error("unavailable", "sin fuente HLS reproducible");
  const u = await apiGet(hls.embedUrl, null);
  const m3u8 = u && Array.isArray(u.streams) && u.streams[0] && u.streams[0].url;
  if (!m3u8) throw kino.error("unavailable", "sin playlist HLS");
  const direct = sources.find((s) => s.isDirect);
  const subs = ((direct && direct.subtitles) || []).map((s) => compact({ url: subUrl(s.url), lang: s.language || "es", label: s.label }));
  return compact({
    url: API_BASE + m3u8,
    mime: "application/vnd.apple.mpegurl",
    signing: "request",
    signContext: "1",
    subtitles: subs.length ? subs : undefined,
    expiresInSeconds: 9000,
  });
}

async function resolveDorama(ref) {
  const p = String(ref).split(":");
  const bookId = p[1] === "ep" ? p[2] : p[1];
  const chapter = p[1] === "ep" ? p[3] : "1";
  if (!bookId) throw kino.error("unavailable", "dorama sin id");
  const streamUrl = withQuery(API_BASE + "/api/dramabx/stream.m3u8", { id: bookId, chapter });
  const res = await kino.fetch(streamUrl, { headers: appHeaders(), redirect: "manual" });
  const h = res.headers || {};
  const loc = typeof h.get === "function" ? h.get("location") : (h.location || h.Location);
  if (res.status >= 300 && res.status < 400 && loc) return { url: loc, mime: "video/mp4" }; // CDN firmado, sin header
  throw kino.error(res.status === 404 ? "not_found" : "unavailable", "dorama HTTP " + res.status);
}
async function resolveLive(ref) {
  const code = dec(String(ref).slice("live:".length));
  if (!code) throw kino.error("not_found", "canal sin código");
  const cols = await channelsData();
  let ch;
  for (const c of cols) { ch = (c.liveAddressList || []).find((x) => x.channelCode === code); if (ch) break; }
  if (!ch || !ch.playUrl) throw kino.error("not_found", "canal no encontrado");
  const url = /^https?:/.test(ch.playUrl) ? ch.playUrl : WEB_BASE + ch.playUrl; // relay/magis en cinebetix.com, abierto
  return { url, mime: "application/vnd.apple.mpegurl", expiresInSeconds: 300 };
}


// ==================== SCREEN: pantalla propia + historial + settings + widget (Task 8) ====================
// Pantalla propia estilo archive (Scaffold immersive + pill/menú + carrusel + rails) adaptada a MovieBox.
// screen() es vista pura (devuelve el árbol); screenEvent() reacciona y parchea el estado; Kino re-renderiza.
// El estado guarda títulos en forma compacta (array) porque tiene tope de 64 KB.
function log() { try { kino.log.apply(null, arguments); } catch (e) { /* noop */ } }
const tw = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });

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
const MAX_FAVS = 60;
function favs() { try { const l = JSON.parse(kino.storage.get("favs") || "[]"); return Array.isArray(l) ? l.filter((c) => Array.isArray(c) && typeof c[0] === "string") : []; } catch (e) { return []; } }
const saveFavs = (l) => { try { kino.storage.set("favs", JSON.stringify(l.slice(0, MAX_FAVS))); } catch (e) { /* lleno */ } };

// ---- Forma compacta de un título en el estado: [id,title,year,kind,ref,poster,overview] ----
const sc = (it) => [String(it.id), (it.title || "").slice(0, 80), it.year || "", it.kind || "movie", it.ref || String(it.id), it.poster || "", (it.overview || "").slice(0, 140)];
const scard = (c) => compact({ id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3], year: c[2] || undefined, poster: c[5] || undefined });
const goTitle = (c) => ({ ref: c[4] || c[0], kind: c[3], id: c[0], title: c[1] });

// ---- Layout / escalas (como archive) ----
const dp = (v) => Math.min(400, Math.max(0, Math.round(Number(v)) || 0));
function look(c) {
  const insets = c.insets && typeof c.insets === "object" ? c.insets : {};
  const caps = Array.isArray(c.caps) ? c.caps : [];
  const tv = c.device === "tv";
  return { tv, immersive: caps.includes("immersive") && !tv, top: dp(insets.top), bottom: dp(insets.bottom), left: dp(insets.left), right: dp(insets.right) };
}
const SIZES = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const SPACES = [0, 4, 8, 12, 16, 24, 32, 48];
const snap = (n) => SIZES.find((x) => x >= n) || SIZES[SIZES.length - 1];
const sp = (n) => SPACES.find((x) => x >= n) ?? 48;
const PAD = { compact: 12, expanded: 24 };
const GRID = { compact: 3, medium: 4, expanded: 6 };
const HERO_H = { compact: 480, expanded: 400 };
const PILL_H = 48;
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };
const iconButton = (key, icon, es, en, onPressed) => ({ type: "IconButton", key, icon, ...tw(es, en, "labelText"), onPressed });
const heading = (key, es, en) => ({ type: "Text", key, style: "h5", bold: true, ...tw(es, en) });
const safeKey = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");

// ---- Secciones (tabs) ----
const SECTIONS = [
  { id: "peliculas", es: "Películas", en: "Movies", icon: "movie", pick: (it) => it.type === "movie" },
  { id: "series", es: "Series", en: "Series", icon: "tv", pick: (it) => it.type === "tv" },
  { id: "anime", es: "Anime", en: "Anime", icon: "star", pick: (it) => it.type === "anime" },
  { id: "doramas", es: "Doramas", en: "Doramas", icon: "favorite", kind: "doramas" },
  { id: "envivo", es: "TV en vivo", en: "Live TV", icon: "live_tv", kind: "live" },
  { id: "deportes", es: "Deportes", en: "Sports", icon: "sports_soccer", kind: "sports" },
  { id: "list", es: "Mi lista", en: "My list", icon: "heart", kind: "list" },
];
const sectionOf = (id) => SECTIONS.find((s) => s.id === id) || SECTIONS[0];

// ---- Carga de datos por sección (solo en screenEvent) ----
let _homeCache = null;
async function vodHomeData() { if (!_homeCache) { const r = await apiPost("api/vod/home", {}); _homeCache = (r && r.data) || {}; } return _homeCache; }

// El estado tiene tope de 64 KB: capamos ítems por fila y nº de filas (como archive, RAIL_SIZE 20).
const RAIL_SIZE = 20, MAX_RAILS = 12, LIVE_PER_COL = 18, MAX_EVENTS = 30;
async function loadVod(sec) {
  const d = await vodHomeData();
  const hero = (d.recommends || []).filter(sec.pick).slice(0, 5).map((it) => sc(toItem(it)));
  const rails = [];
  if (sec.id === "peliculas") { const r = await recentRow(); if (r) rails.push({ id: "seen", title: r.title, items: r.items.slice(0, RAIL_SIZE).map((card) => [card.id, card.title, card.year || "", card.kind, card.ref, card.poster || "", ""]) }); }
  (d.shelves || []).forEach((s, i) => {
    const items = (s.items || []).filter(sec.pick).slice(0, RAIL_SIZE).map((it) => sc(toItem(it)));
    if (items.length) rails.push({ id: "r" + i, title: s.title || s.name || "", items });
  });
  return { hero, rails: rails.slice(0, MAX_RAILS) };
}
async function loadDoramas() {
  const rows = await doramasRows();
  const hero = (rows[0] ? rows[0].items : []).slice(0, 5).map(sc);
  return { hero, rails: rows.slice(0, MAX_RAILS).map((r, i) => ({ id: "dr" + i, title: r.title, items: r.items.slice(0, RAIL_SIZE).map(sc) })) };
}
async function loadLive() {
  const cols = await channelsData();
  const groups = cols.filter((c) => (c.liveAddressList || []).some((x) => x.webPlayable)).map((c, i) => ({
    id: "lv" + i, title: c.columnName,
    items: (c.liveAddressList || []).filter((x) => x.webPlayable).slice(0, LIVE_PER_COL).map((x) => [x.channelCode, x.channelName || "", "", "live", "live:" + enc(x.channelCode), x.logoUrl || "", ""]),
  }));
  return { live: true, groups };
}
async function loadSports() {
  const { eventos } = await sportsData();
  // Solo lo que la pantalla pinta (sin enlaces/campos grandes): cabe en el estado.
  const slim = (eventos || []).slice(0, MAX_EVENTS).map((e) => compact({ local: e.local, visitante: e.visitante, liga: e.liga, matchId: e.matchId, localLogo: e.localLogo, visitanteLogo: e.visitanteLogo, marcador: e.marcador }));
  return { sports: true, eventos: slim };
}

async function loadSection(id) {
  const sec = sectionOf(id);
  if (sec.kind === "list") return { list: true };
  if (sec.kind === "doramas") return loadDoramas();
  if (sec.kind === "live") return loadLive();
  if (sec.kind === "sports") return loadSports();
  return loadVod(sec);
}

const LOADED = [{ hide: "tabLoading" }, { show: "homeScroll" }];
const LOADING = [{ show: "tabLoading" }, { hide: "homeScroll" }];
async function tabPatch(id) {
  try { return { state: { tab: id, data: { tab: id, ...(await loadSection(id)) }, error: false, slide: 0 }, ui: LOADED }; }
  catch (e) { log("tab failed", id, e.message); return { state: { tab: id, data: null, error: true }, ui: LOADED }; }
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
const emptyTile = (key, icon, es, en, tEs, tEn) => ({ type: "emptyState", key, icon, ...tw(es, en, "title"), ...tw(tEs, tEn) });

const rail = (r) => ({ type: "titleRail", size: { compact: "small", medium: "medium", expanded: "medium" }, key: "rail-" + safeKey(r.id), title: r.title, titleEn: r.title, items: r.items.map(scard) });

function slide(c, i, L) {
  const kind = c[3] === "series" ? ["Serie", "Series"] : ["Película", "Film"];
  const sideL = sp(20 + L.left), sideR = sp(20 + L.right);
  return { type: "Stack", key: "slide-" + safeKey(c[0]), h: HERO_H, onTap: { go: { title: goTitle(c) } }, children: [
    { type: "Image", key: "slideImg-" + safeKey(c[0]), url: c[5], fit: "cover", h: HERO_H, alt: c[1], positioned: FILL },
    { type: "Column", key: "slideText-" + safeKey(c[0]), gap: 12, padding: 16, radius: "large", background: "surface", positioned: { left: sideL, right: sideR, bottom: 16 }, children: [
      { type: "Row", key: "slideTagBox-" + safeKey(c[0]), alignSelf: "start", padding: { x: 8, y: 4 }, radius: "small", background: "primary", children: [{ type: "Text", key: "slideTag-" + safeKey(c[0]), style: "label", bold: true, ...tw("DESTACADO #" + (i + 1), "FEATURED #" + (i + 1)) }] },
      { type: "Text", key: "slideTitle-" + safeKey(c[0]), style: "h1", bold: true, maxLines: 2, text: c[1] },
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
  const at = Math.min(Math.max(Number(state.slide) || 0, 0), hero.length - 1);
  const inList = favs().some((f) => f[0] === hero[at][0]);
  return [
    hero.length === 1 ? pages[0] : { type: "PageView", key: "hero" + hero.length, h: HERO_H, autoPlayMs: 6000, onPageChanged: "slide", children: pages },
    { type: "Row", key: "heroActions", mainAxisAlignment: "end", children: [
      { type: "TextButton", key: "fav", icon: inList ? "check" : "add", ...(inList ? tw("En Mi lista", "In My list", "labelText") : tw("Añadir a Mi lista", "Add to My list", "labelText")), onPressed: { event: "fav", arg: hero[at][0] } },
    ] },
  ];
}

// Canales en vivo: grid de logos; al tocar, reproduce vía resolve(live:<code>).
function liveGrid(groups) {
  const cell = (c) => ({ type: "Column", key: "ch-" + safeKey(c[0]), gap: 4, onTap: { go: { play: { ref: c[4], kind: "live", id: c[0], title: c[1] } } }, children: [
    { type: "Image", key: "chImg-" + safeKey(c[0]), url: c[5] || undefined, aspect: "16:9", fit: "contain", radius: "medium", background: "surfaceVariant", alt: c[1] },
    { type: "Text", key: "chName-" + safeKey(c[0]), style: "caption", maxLines: 1, textAlign: "center", text: c[1] },
  ] });
  return groups.map((g, i) => ({ type: "Column", key: "lvcol" + i, gap: 8, children: [heading("lvh" + i, g.title, g.title), { type: "GridView", key: "lvgrid" + i, columns: GRID, gap: 12, children: g.items.map(cell) }] }));
}

// Deportes: lista de eventos con marcador en vivo (info; sin reproducir en v1).
function sportsNodes(data) {
  const evs = (data.eventos || []).slice(0, 40);
  if (!evs.length) return [emptyTile("noSports", "sports_soccer", "Sin eventos", "No events", "No hay eventos deportivos ahora.", "No sports events right now.")];
  const row = (e, i) => {
    const m = e.marcador;
    const score = m ? m.local + " - " + m.visitante : "";
    const sub = [e.liga, m && m.estado === "live" ? "EN VIVO" : null].filter(Boolean).join(" · ");
    return { type: "ListTile", key: "ev" + i, title: e.local + " vs " + e.visitante + (score ? "  (" + score + ")" : ""), subtitle: sub || undefined,
      leading: e.localLogo ? { type: "Image", key: "evl" + i, url: e.localLogo, width: 40, aspect: "1:1", fit: "contain", alt: "" } : undefined };
  };
  return [heading("sportsH", "Agenda deportiva", "Sports schedule"), ...evs.map(row)];
}

function pageNodes(state, tab, L) {
  const side = { top: 0, bottom: 0, start: sp(16 + L.left), end: sp(16 + L.right) };
  const gapTop = { type: "Spacer", key: "heroGap", h: snap(L.immersive ? L.top + 64 : 8) };
  const rows = (children) => ({ type: "Column", key: "homeRows", gap: 24, padding: side, crossAxisAlignment: "stretch", children });
  const end = { type: "Spacer", key: "homeEnd", h: snap(L.bottom + 16) };
  const sec = sectionOf(tab);
  if (sec.kind === "list") {
    const mine = favs();
    if (!mine.length) return [gapTop, rows([emptyTile("emptyList", "heart", "Tu lista está vacía", "Your list is empty", "Pulsa «Añadir a Mi lista» en el carrusel.", "Press “Add to My list” in the carousel.")]), end];
    return [gapTop, rows([heading("listTitle", "Mi lista", "My list"), ...mine.map((c) => ({ type: "Row", key: "favRow-" + safeKey(c[0]), crossAxisAlignment: "center", children: [
      { type: "ListTile", key: "fav-" + safeKey(c[0]), flex: 1, title: c[1], subtitle: c[2] || undefined, leading: { type: "Image", key: "favImg-" + safeKey(c[0]), url: c[5] || undefined, width: 48, aspect: "2:3", alt: c[1] }, onTap: { go: { title: goTitle(c) } } },
      iconButton("unfav-" + safeKey(c[0]), "delete", "Quitar de Mi lista", "Remove from My list", { event: "unfav", arg: c[0] }),
    ] }))]), end];
  }
  if (state.error) return [gapTop, rows([failure("tabError", "retry")]), end];
  const data = state.data && state.data.tab === tab ? state.data : null;
  if (!data) return [heroSkeleton("heroSkeleton"), rows([railSkeleton(1), railSkeleton(2)]), end];
  if (sec.kind === "live") return [gapTop, rows(data.groups && data.groups.length ? liveGrid(data.groups) : [emptyTile("noLive", "live_tv", "Sin canales", "No channels", "No hay canales disponibles ahora.", "No channels available now.")]), end];
  if (sec.kind === "sports") return [gapTop, rows(sportsNodes(data)), end];
  const out = [];
  if (data.hero && data.hero.length) out.push(...heroNode(data.hero, state, L)); else out.push(gapTop);
  const body = (data.rails || []).map(rail);
  if (!body.length) body.push(emptyTile("emptyTab", "info", "Nada por aquí", "Nothing here", "Esta sección no tiene títulos todavía.", "This section has no titles yet."));
  return [...out, rows(body), end];
}

// ---- Búsqueda ----
const searchOpenOps = (L) => [...(L.tv ? [{ hide: "tvNav" }] : L.immersive ? [{ hide: "menuPill" }, { hide: "searchHolder" }] : []), { show: "searchBar" }, { show: "found" }, { focus: "q" }];
const searchCloseOps = (L) => [{ hide: "searchBar" }, { hide: "found" }, { clear: "q" }, ...(L.tv ? [{ show: "tvNav" }] : L.immersive ? [{ show: "menuPill" }, { show: "searchHolder" }] : [])];
const SEARCHING = { ui: [{ show: "searchLoading" }, { hide: "foundBody" }], event: "search" };
const SEARCHED = [{ hide: "searchLoading" }, { show: "foundBody" }];
function foundBody(state) {
  if (state.searchError) return failure("searchError", "search");
  if (!Array.isArray(state.found)) return { type: "Text", key: "searchHint", color: "muted", padding: 16, ...tw("Escribe un título y pulsa buscar.", "Type a title and press search.") };
  if (!state.found.length) return emptyTile("noResults", "search", "Sin resultados", "No results", "Prueba con otro título.", "Try another title.");
  return { type: "titleGrid", key: "foundGrid", columns: GRID, items: state.found.map(scard) };
}

function mainView(c) {
  const state = c.state || {};
  const L = look(c);
  const tabs = SECTIONS.map((s) => s.id);
  const tab = tabs.includes(state.tab) ? state.tab : tabs[0];
  const headH = snap(L.tv ? 64 : L.immersive ? L.top + 8 + PILL_H + 8 : 64);
  const topPad = L.immersive ? L.top + 8 : 8;
  const close = { ui: searchCloseOps(L), event: "searchClosed" };
  const search = { ui: searchOpenOps(L), event: "searchOpened" };
  const pill = { type: "Row", key: "menuPill", gap: 4, crossAxisAlignment: "center", padding: { top: 0, bottom: 0, start: 16, end: 8 }, h: PILL_H, radius: "full", background: "surface", onTap: "menu", ...tw("Menú", "Menu", "tooltip"), positioned: { top: topPad, left: L.left + 12 }, children: [
    { type: "Text", key: "pillName", style: "h5", bold: true, maxLines: 1, text: "MovieBox" }, { type: "Icon", key: "pillChevron", name: "expand_more" },
  ] };
  const searchHolder = { type: "Stack", key: "searchHolder", w: PILL_H, h: PILL_H, radius: "full", background: "surface", positioned: { top: topPad, right: L.right + 56 }, children: [iconButton("searchButton", "search", "Buscar", "Search", search)] };
  const tvNav = { type: "Row", key: "tvNav", gap: 8, crossAxisAlignment: "center", positioned: { top: 8, left: 48, right: 48 }, children: [
    { type: "Text", key: "tvName", style: "h4", maxLines: 1, text: "MovieBox" },
    { type: "TabBar", key: "tvTabs", flex: 1, divider: false, value: tab, onChanged: { ui: LOADING, event: "tab" }, tabs: SECTIONS.map((s) => ({ value: s.id, ...tw(s.es, s.en, "label") })) },
    iconButton("tvSearch", "search", "Buscar", "Search", search),
  ] };
  const searchBar = { type: "Row", key: "searchBar", hidden: true, gap: 4, crossAxisAlignment: "center", h: PILL_H, radius: "full", background: "surface", padding: { top: 0, bottom: 0, start: 4, end: 8 }, positioned: { top: L.tv ? 8 : topPad, left: L.tv ? 48 : L.left + 12, right: L.tv ? 48 : L.right + 64 }, children: [
    iconButton("closeSearch", "arrow_back", "Cerrar búsqueda", "Close search", close),
    { type: "TextField", key: "q", flex: 1, kind: "search", maxLength: 200, ...tw("Buscar en MovieBox", "Search MovieBox", "hintText"), onSubmitted: SEARCHING, trailingIcon: "search", ...tw("Buscar", "Search", "trailingLabel"), onTrailingTap: SEARCHING },
  ] };
  const page = { type: "SingleChildScrollView", key: "homeScroll", positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: pageNodes(state, tab, L) };
  const loading = { type: "SingleChildScrollView", key: "tabLoading", hidden: true, positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: [heroSkeleton("loadingHero"), { type: "Column", key: "loadingRows", gap: 24, padding: PAD, children: [railSkeleton(7), railSkeleton(8)] }] };
  const found = { type: "Column", key: "found", hidden: true, background: "surface", positioned: FILL, children: [
    { type: "Spacer", key: "foundTop", h: headH },
    { type: "SingleChildScrollView", key: "foundScroll", flex: 1, padding: PAD, children: [{ type: "Column", key: "searchLoading", hidden: true, children: [railSkeleton(9)] }, { type: "Column", key: "foundBody", children: [foundBody(state)] }] },
  ] };
  const floating = L.tv ? [tvNav] : L.immersive ? [pill, searchHolder] : [];
  const appBar = { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("close", "close", "Cerrar", "Close", { go: { close: true } }), title: { type: "Text", key: "brand", style: "h4", maxLines: 1, text: "MovieBox" }, actions: [iconButton("menuButton", "list", "Menú", "Menu", "menu"), iconButton("searchButton2", "search", "Buscar", "Search", search), iconButton("settingsButton", "settings", "Ajustes", "Settings", "openSettings")] };
  return { type: "Scaffold", ...(L.immersive ? { immersive: true } : {}), ...(state.searching ? { onBack: close } : {}), ...(L.immersive || L.tv ? {} : { appBar }), body: { type: "Stack", key: "cine", children: [page, loading, found, ...floating, searchBar] } };
}

function settingsView() {
  return { type: "Scaffold", appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("back", "arrow_back", "Volver", "Back", "back"), ...tw("Ajustes", "Settings", "title") },
    body: { type: "SingleChildScrollView", key: "settings-page", padding: PAD, gap: 12, children: [
      { type: "Text", key: "settingsHint", color: "muted", ...tw("Idioma de audio y calidad preferidos.", "Preferred audio language and quality.") },
      { type: "settings", key: "form" },
    ] } };
}

// ==================== EXPORTS del contrato ====================
export async function search(query) {
  const q = typeof query === "string" ? query : (query && query.q) || "";
  if (!q.trim()) return [];
  return searchItems(q, 30);
}

export async function home() {
  const r = await apiPost("api/vod/home", {});
  const data = (r && r.data) || {};
  const rows = [];
  const recent = await recentRow();
  if (recent) rows.push(recent);
  (data.shelves || []).forEach((shelf, i) => {
    const items = (shelf.items || []).slice(0, 30).map(toItem); // cap por fila: el catálogo real trae cientos de ítems por shelf
    if (items.length) rows.push({ id: shelfId(i), title: shelf.title || shelf.name || "", items });
  });
  return rows.slice(0, 20);
}

// browse pagina un ref "q:<texto>" sobre bfhd/search (limit creciente). shortcut: bfhd/search no
// tiene offset; se re-pide con limit mayor y se corta la página. Migrar si aparece endpoint con page.
export async function browse(ref, cursor) {
  await null; // los checks de abajo pueden lanzar: nunca antes del primer await
  const m = /^q:(.+)$/.exec(ref || "");
  if (!m) throw kino.error("not_found", "fila no encontrada");
  const q = dec(m[1]);
  const page = cursor ? Number(cursor) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 100) throw kino.error("not_found", "página inválida");
  const all = await searchItems(q, page * 30);
  const items = all.slice((page - 1) * 30, page * 30);
  return { items, next: all.length >= page * 30 ? String(page + 1) : undefined };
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
  return { series: { title: d.title }, episodes: out };
}

export async function resolve(ref) {
  const scheme = String(ref).split(":")[0];
  if (scheme === "dorama") return resolveDorama(ref);
  if (scheme === "live") return resolveLive(ref); // los canales no van a "Seguir viendo"
  const s = await resolveVod(ref);
  try { const d = decodeRef(ref); if (d.tmdbId) historyAdd({ id: d.tmdbId, ref, title: d.title, kind: d.type === "tv" ? "series" : "movie", year: d.year }); } catch (e) { /* best-effort */ }
  return s;
}

// El reproductor pide los headers del stream firmado; aquí sí vale kino.secret (va aparte de los demás exports).
export async function sign({ url, kind, ref, context }) {
  return { headers: { "X-Bettix-Key": kino.secret("apiKey"), "X-Bettix-App": "play/8" } };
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
export async function screen(c) {
  const ctx = c && typeof c === "object" ? c : {};
  const name = ctx.route && ctx.route.name;
  if (name === "settings") return settingsView();
  return mainView(ctx);
}

export async function screenEvent(ev) {
  const e = ev && typeof ev === "object" ? ev : {};
  const state = e.state || {};
  const tabs = SECTIONS.map((s) => s.id);
  switch (e.name) {
    case "open":
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
    case "tab": { const id = e.arg || e.value; return tabs.includes(id) ? tabPatch(id) : null; }
    case "menu":
      return { menu: { title: "MovieBox", items: [
        ...SECTIONS.map((s) => ({ label: s.es, labelEn: s.en, icon: s.icon, onTap: { ui: LOADING, event: "tab", arg: s.id } })),
        { label: "Ajustes", labelEn: "Settings", icon: "settings", onTap: "openSettings" },
      ] } };
    case "retry":
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
    case "slide":
      return { state: { slide: Number(e.value) || 0 } };
    case "fav":
    case "unfav": {
      const list = favs();
      const has = list.some((f) => f[0] === e.arg);
      const hero = state.data && Array.isArray(state.data.hero) ? state.data.hero : [];
      const item = hero.find((c) => c[0] === e.arg);
      if (e.name === "unfav" || has) saveFavs(list.filter((f) => f[0] !== e.arg));
      else if (item) saveFavs([item.slice(0, 7), ...list]);
      return { state: { favs: (Number(state.favs) || 0) + 1 }, toast: has || e.name === "unfav" ? { text: "Quitado de Mi lista", textEn: "Removed from My list" } : { text: "Añadido a Mi lista", textEn: "Added to My list" } };
    }
    case "searchOpened":
      return { state: { searching: true } };
    case "searchClosed":
      return { state: { searching: false, found: null, searchQ: null, searchError: false } };
    case "search": {
      const text = String(e.arg || e.value || (state.inputs && state.inputs.q) || "").trim();
      if (!text) return { toast: { text: "Escribe qué buscar", textEn: "Type what to look for" }, ui: SEARCHED };
      try { const found = await search({ q: text }); return { state: { found: found.slice(0, 60).map(sc), searchQ: text, searchError: false }, ui: SEARCHED }; }
      catch (err) { log("screen search failed", err.message); return { state: { found: null, searchQ: text, searchError: true }, ui: SEARCHED }; }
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

// Helpers expuestos solo para los tests (Kino nunca los llama).
export const _t = { apiGet, apiPost, withQuery, toItem, toRow, posterUrl, vodRef, epRef, decodeRef, isSeriesItem, overviewOf, compact, doramaItem, doramasRows, sportsData, sportsStandings, historyAdd, recentRow, audioPref, sc, scard };
