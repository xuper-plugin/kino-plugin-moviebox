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

function isSeriesItem(x) { return x.type === "tv" || !!(x.seasonsData && x.seasonsData.length) || !!x.seasons; }
function vodType(x) { return isSeriesItem(x) ? "tv" : "movie"; }

function posterUrl(u) {
  if (!u) return undefined;
  return /^https?:/.test(u) ? u : "https://image.tmdb.org" + (u[0] === "/" ? u : "/" + u);
}

function overviewOf(x) {
  const t = String(x.synopsis || x.desc || "").replace(/<[^>]*>/g, "").trim();
  return t ? t.slice(0, 400) : undefined;
}

// ref VOD: lleva lo que vod/sources necesita (tmdbId, type, title, year, isAnime). Sin contentId: no existe en vod/home.
function vodRef(x) {
  return ["vod", vodType(x), x.tmdbId, x.year || "", enc(x.title || x.name || ""), enc(x.originalTitle || ""), x.type === "anime" ? 1 : 0].join(":");
}
function epRef(x, season, episode) { return vodRef(x) + ":" + season + ":" + episode; }

function decodeRef(ref) {
  const p = String(ref).split(":");
  return { scheme: p[0], type: p[1], tmdbId: p[2], year: p[3] || "", title: dec(p[4] || ""), originalTitle: dec(p[5] || ""), isAnime: p[6] === "1", season: p[7], episode: p[8] };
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

// ==================== DORAMAS (Task 5) ====================

// ==================== LIVE: canales + relay (Task 6) ====================

// ==================== SPORTS: datos para la pantalla (Task 7) ====================

// ==================== RESOLVE router (Task 4) ====================

// ==================== SCREEN: pantalla propia + historial + settings + widget (Task 8) ====================

// ==================== EXPORTS del contrato ====================
const stub = (name) => { throw kino.error("unavailable", `stub: ${name}`); };

export async function search(query) { return stub("search"); }
export async function home() { return stub("home"); }
export async function browse(ref, cursor) { return stub("browse"); }
export async function episodes(ref) { return stub("episodes"); }
export async function resolve(ref) { return stub("resolve"); }
export async function liveCategories() { return stub("liveCategories"); }
export async function liveChannels(ref) { return stub("liveChannels"); }
export async function guide() { return stub("guide"); }
export async function liveSearch(query) { return stub("liveSearch"); }
export async function screen(c) { return stub("screen"); }
export async function screenEvent(ev) { return stub("screenEvent"); }
export async function widget() { return stub("widget"); }

// Helpers expuestos solo para los tests (Kino nunca los llama).
export const _t = { apiGet, apiPost, withQuery, toItem, toRow, posterUrl, vodRef, epRef, decodeRef, isSeriesItem, overviewOf, compact };
