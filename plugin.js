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
// Stub de "Seguir viendo" hasta Task 8 (home lo antepone si no es null).
async function recentRow() { return null; }

// ==================== EXPORTS del contrato ====================
const stub = (name) => { throw kino.error("unavailable", `stub: ${name}`); };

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
    const items = (shelf.items || []).map(toItem);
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
  if (scheme === "live") return resolveLive(ref);
  return resolveVod(ref);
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
export async function screen(c) { return stub("screen"); }
export async function screenEvent(ev) { return stub("screenEvent"); }
export async function widget() { return stub("widget"); }

// Helpers expuestos solo para los tests (Kino nunca los llama).
export const _t = { apiGet, apiPost, withQuery, toItem, toRow, posterUrl, vodRef, epRef, decodeRef, isSeriesItem, overviewOf, compact, doramaItem, doramasRows, sportsData, sportsStandings };
