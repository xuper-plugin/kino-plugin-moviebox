// MovieBox — plugin de Kino. Fork de kinotvapp/kino-plugin-archive; capa de datos = Cinebetix.
// Un solo archivo, sin build: contrato arriba, pantalla abajo (como archive).
// API: https://api-tv.cinebetix.com (+ cinebetix.com para búsqueda/detalle y relay en vivo).

// ==================== API (Task 2) ====================
const API_BASE = "https://api-tv.cinebetix.com";
const WEB_BASE = "https://cinebetix.com"; // búsqueda y detalle de serie (bfhd) + relay en vivo
// Key de app (NO de usuario): ya es extraíble del APK. En texto plano porque el reproductor de Kino
// necesita el header X-Bettix-Key en el stream directo, y un secreto sellado no puede llegar ahí
// (sign() rechaza devolver el marcador: "sign can't return sealed data").
const APP_KEY = "btx_sec_7a81c4e92d05f3b148c2e680dae4b219";
const APP_HEADERS_STREAM = { "X-Bettix-Key": APP_KEY, "X-Bettix-App": "play/8" };

function appHeaders(extra) {
  return { "X-Bettix-Key": APP_KEY, "X-Bettix-App": "play/8", Accept: "application/json", ...(extra || {}) };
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
  // Fuente "direct" = MP4 progresivo en api-tv (host declarado). Exige X-Bettix-Key: va en Stream.headers
  // como literal (APP_KEY). Los subtítulos no piden header. (El relay HLS/sign quedó descartado: un
  // secreto sellado no puede llegar al reproductor; usamos la key en texto plano, que ya es pública.)
  const direct = sources.find((s) => s.isDirect && s.embedUrl) || sources.find((s) => s.embedUrl && !/^hls$/i.test(s.type || ""));
  if (!direct) throw kino.error("unavailable", "sin fuente reproducible");
  const subs = (direct.subtitles || []).map((s) => compact({ url: subUrl(s.url), lang: s.language || "es", label: s.label }));
  return compact({
    url: API_BASE + direct.embedUrl,
    mime: "video/mp4",
    headers: APP_HEADERS_STREAM,
    subtitles: subs.length ? subs : undefined,
    expiresInSeconds: expiresFrom(direct.embedUrl),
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
// Logo horizontal del header (wordmark MovieBox, PNG transparente embebido).
// Scrim: degradado negro translúcido (transparente arriba -> oscuro abajo) para el texto del carrusel.
// Arte de los números del Top 10 (de kino-plugin-megavideo): [dataUrl, aspect].
const TOP_NUMBERS = [
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGBAMAAADvf4nZAAAAG1BMVEUAAABuZpBuZpBuZpBuZpBVT3A9OFAkITALChApzJBKAAAACXRSTlMAQIC///////8trPVxAAACc0lEQVR42u3aa1LCMBAH8D48AIM9AKMcwAcHEFnAA1ThADh6AHwcQCXHdpoWaNMm2X+q44yz+cxvNs1uOg3ZKOozkug3x3BCNLsaBNl4THrMRiG6wkQ06oNpBk8+odq4RfWkUPP7xzxk7qeFeVBKqdccDh4XeKX0+MrR4BkRLVQ1vohoii7Z+16rDRGB2VoesA4+gkLPj6F18CmUrXUNq09g1dMidB2rHf/B4yL0c0OrnGgQkK1qbLnLpgvFCK0+iC5CsnVYtpuAQjlmfMoNvVKBup0tRLcKBdGnHdli685ssXVmCc3S3dni6s5C4erWtoa0JVs8bSkUnu7a1nxtzRZHWwuFpe3ZYmh7oXB097Zm6sSRLb8e2wvFrxNXtrw6c2XLqyee0E4d+0I7depecI/OXGXm1WPfxJ3aWaQ+HXsf26MX4TrxLppLp0R3AbrfyeIv9Y+sWpfe9cr3CqpU8wtrydcTc5fs8iW0x9bGhyWgT4wH3xGiE2OLbiAdtQ8SiB43Pjk2oE7rv38hUOtPltVx3qDODme/V8J1XB5aH6pDK6j1kx8PzKhuHNaHsC7nXv7PkMC6/idFgK79QRKkHS+b//VGFi1atGjRokWLFi1atGjRokWLFi1atGjRokX/J20b7QvST+C+pH0Zz+1A06N1vbrldr9F5VVds41ggzQstq5Xid31V16vLo1rohmQSmPZtlCPaWw0y+TIoukHXzTyRUhrbtoInkOPXU79cLe7JaRWqqnvub7ZxXqKdXfU/Empt0cCG2uj5v0oHLrqCtuPS3zz92iF3jc0axzUQz4sL3evQt8xw/Prs8GvvL56vhW/AZveFvYaNvu/AAAAAElFTkSuQmCC", "122:198"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGBAMAAADvf4nZAAAAG1BMVEUAAABuZpBuZpBuZpBuZpBVT3A9OFAkITALChApzJBKAAAACXRSTlMAQIC///////8trPVxAAAEc0lEQVR42u1aa3LiMAwmYQ+QQg6QbnMASnOALjHQA4S2B0gLB6AdDkAex97Jw8QPyZFDO9PZjf4m31j6JEuWrcnkGnEn3yPO7wfGGIuXt541dlZDW1na4Z2QyWKDn0VMlfiWCr5jkNzTwJ3Wu91ul9jB+crP+7KW4vONDm/Bz6eykyIlwuf1b+t9KctnY0DQE3r1T5tTqUpRw2Oz42pXbUpAGvjKBPZRMDf+vkdvBMxX94x6r0tUcqPu0+rrAUeXmYF3p1r6pTRJii8+NxktmB6gS5/M6Fr3GPPWtuyTSvcFQvipF53Dlk9JSzeLB9CuXp8I6GrxP1CYvZQlcXGIsxMJnQO8RTSrK0k03qY9Mar63NM4I4LLQlOdMfZKRZdHRXWXzBnnzZMZ35R0UVSPbBRXVXesFG9Yl/y1tgDXrAeiv7Y26CpaH0WzD1boTDC8MtsKXPksFsyGy8f7ju32mM+4x38x9gQt0FQ+cNenncdD0Ns5r/prgJNzlyIiyNt5d+YAVu9oc0Bvp8KRZQN63EBa1pyU2lPbAUoRHk5awk9ZM3jxlEebD5CWdQcFF1z8yEkPgY9ivQLrW8ZjNdQpl5N2yMA/VtxhgF5C9nCBvFXwWAXQiVwvQkB17jIdnSu1asrABTwYfVbzPcB6iqKlzd+q/qRTE8CcJ2qRBcLx3Dpc83ehVUlX3wocrcVarh8PdI/zcJmqOfGs13c9HvP2J02tVC/Q+l7gaLUWFMBpVN+HhRCqT7JFMXAmwtC+rHoKH2u2CFreBdC5pPplg6Ar1bvMl0CHcMeA9oX9n0LnMQBdilm1bWWa9iGwQjf9CHt+f8NaFxAdC3WwE88S3TQVhobR0Su8GBXzC3iFdEuYvyX4Emt4jOimZceadD3Oc9Wxzo1naBJfe9Dmjv4wHB2huYVyB6LnNQu0IacSxMfzOc3sV6z8UxTXSnBiasVVf6E1tP8WzVS/KZzhZ4degTrUjBpqYK92pgYL2KulxGBxwV6N6jCwvy2oDgO7eirlcH97JlIO97dHGmkwZ/q5yIIzMmnwTUhGIw25E0hpkYbcCTCS2QhnOc1s5B7lSDMbuT1KSN5GOMsZaYsgnKWkrIRwVjBSkCOcZSR/OThnq6s4W4yc/T+ceSNn/x5nm5/F2fnHcxaNnI2cjZyNnOmcwW9KI2cjZyNnBs4AUQeMDJyBckvljPUOGBk4wyQgcYZJ3MvZOyw7WXeX2T1/y0M2vu07cA1fmDnreQCP7WcduHxcaA/tRgYuiz8OGRmQLy5cy5EB+dJkOkDx7p7Kh9/OCYMDC+QhlyDtpWY0xOzL3X1kO3AgvVlYzll8Dbp9qxnmsAZ97YzotZpfw9pAj7X+DodFS3v97g/ZoPUWfWwer7bDdkkAv20Tk4s3YKBIeSyOhqh+eSz2iVNzcGF37fN5Xdi9blrQLr18CC+fU2R4B5VPsQY377h7qu3Fm/zoOmf2EigDtVay0oZ5LUQe73WvAU8mro3yK/3wObt7oMny5ovm46/LqX8B2uy51b0NBmsAAAAASUVORK5CYII=", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGBAMAAADvf4nZAAAAG1BMVEUAAABuZpBuZpBuZpBuZpBVT3A9OFAkITALChApzJBKAAAACXRSTlMAQIC///////8trPVxAAAD50lEQVR42u2aW1bbQAyGkzgLSNssIBQvgIsXQIgCLMBcFhAoCzA0CyjOLLvHNo4vkUa/xvSlJ/PUh35n5h/9UoRHo9GQNRn98zU+TYhWJ4HnS6hc17MBMNHKjo/3MNG1mZ5Ta51Zz11S64fnNOTscQH9cs65t+JfS5vqAnl1rsZXZtWP7nNlVuUJ0U0Nu11qu/ZJc+56cwM9JVo3sNsR0cJ047ct2m2IrnC6e3DnPizCC9lt2OWWmE3bN14uy7XFRE9dekM0Mxht26Uz/NKjbryM9LwXL+fcH9yryYFsA83INtCMbAPNyDbQSc+mJvrApib60KYWOia6C6eJkQ3TEyZeOD3nZMM0Y1Oc5myK0xErG6U5m+I0LxukBdkgHbHxQmnWpjDN2hSl2eyE6akgG6Ml2RgtyYZoPjtRWrApSAs2xWjJphgdibIRWpaN0LJsgPbIBmgpOzFatClEizZFaDE7IXrqka3TsRwvnR77ZKu0x6YA7bEpQCc+2Rrts6lO+2VrtF+2Rie+eGm016Yq7bWpSvuyU6fJL9tPa7L9tCbbT3uzU6MVmyq0YlOFVmyq0Ikm20frsn20LttH67J9tJKdfpq16StKszaFaS47c5jmsjNDabbF26A09wfYjlCas+kHSrM2zVCatWmK0pxNd4TSvGyQZmVvUJpt8VKUZm1KKE385xGMZrNzg9JsdhJKS7Ixms1OlJ7wNgVpwaYgLdgUo4XsBGkhOymBaEn2HKIF2St274tvWHbyuvuPNpFkU4HuPnyINpXoDi5lp0y3vsGL2emhm2/RaovXC+VzZ3O1xeuv99bmY9Jbht56azYHeh32VmZor+O4eJ6BLR6/+RJs8Zj18flwMgmQXWXgrIr2rZ0ujr6oLu0pgM6q96Y4RHYpfFldeQBcxGxZJtg6hN5VbgukXRUyW4J16aHv30NPPuTWAiPW0NvweMfmylKXx6vK53dhWXKmfMnzrLTKsUlQdcjrh9GgypTVRTUOOHpRWq7qimy+9bf9z0FRFtdb89ar1tu+6ezFC/6+ASlHGm62Nrh5TC5nGuj+hVu9G8lfXu7L/33eHWoQlvD73X5D/2GmOw/Rp0b6vFthTk30wZjN90uYvgDf7qdKpzmsph7pI32kj/SR/j9o9bfkKXgSi6ENU2BFO3UXPL9WdDS3Bw0mTI/7rf/ONLDY72Fz07Bk/6NCZpoS7f9ln5rGPKPu0XMyXFrVyT124mUaUI3bm+fW4dio1QGX/enCZPVinvihgjf2meJyoPjmt3PvKZm37gwzB4wzR216YU7yuIHPA2pEPATeN9CBA+ij8c/Ly5PZV9e9YTX1L3BFm7pGbht/AAAAAElFTkSuQmCC", "122:198"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGBAMAAADvf4nZAAAAG1BMVEUAAABuZpBuZpBuZpBuZpBVT3A9OFAkITALChApzJBKAAAACXRSTlMAQIC///////8trPVxAAAFHElEQVR42uVa7XniMAwmpQPAlQEozQBcywCFCNoB0pYBAscAlGaAkmTsezBfiSTbkuHufpz/wvtIcmzp1Su3Wpesm/8UjVfUdS8n9gE8K7m3hzEC/5p0LJYlYIAJj5aBAcYcuAfS1Wf8Nj+8Ld0rtfhuTP+qfOuTNW5Mr6pKBCfG2wDwUUlWBgD4q8UAUxG4KgBgSB2fy9A748j1GwAQgo3xJvoW4EWKrlK867HcceP6EJ/SXIze4tMq3vFD4BO05TM5ugRI0JbLN62qLkOnzU/WBnj9a+jsyrbn4ejbv4lGX0yHxmdNh8bnvCfLaYe1BngOR+P7rUIXOC2q0Guc12JFcigBha1CZ8CktVz+uXBClqM3QItBTLL5F7s2C0M/aOFnorOt4SXoScuLTu20qUPRUymagpliYEM/MoSLRQ/oumfJGodOxPSUokGOZsqYCH0Nhs3anoSjSwWallAZ+t/3JdTzwkLDLejXcHQ7EH2NuKntLc7ZbvQ8HH0biL5G3KztYTj6W4GmBViGvkbcrO1+OHoN0O8OHp4sOdhTgNe1AvB0fwna3rHL0AD3KnQmFQxY6kDLd2L9Bmzxf1t+VdXXZvFmL7029KLWx5cLN5yim9tQpG61w9cJLhxwQR9ZGPjPQPQB3g9E79WOSSh6Dx9KyreVHSfB6DLlNk7cfZud64SizdUbewuwq6vAxhW9O2NcgTYb1wlFm7ZkGIze0d9J4J4fjHfC1Ra4SOlZ4+OqUpkKfFFjbQONm/dXletYMFEEXiLXI1C5niHXRyqVaosOzE7IzVWud5CkOVPteh+r3yrl4RkLwbPgwI1xLPeUm10ZtQROVOgpk7+nv6R6bEPELo8E4F0QuNn2+lc7s4cPQeDmm8+abh/WnLtniUO9L+qUZcqmCJTW787w4jCY6Q5GvO8ZLcbmn+/5kaiYihXFwJ3iNa2mbVYYibnIv5nOI+ZUlYiLfMv0a7VJUY1e9Zg7UHA04jSlqjPDiLn9Jass7DcJsdIe4zr9ZGZ1B0+DLh1o5PSkd4S9w4jueiZvPXo08LW85WIytqJhi+gkR9Pm0kKnQdNCp5EWemTTNejbS2UNKgZpJBVOSrruDPqPiGAC8e/Hk7Xf9aKPeYVtOH3oc1LiWj6Gizbijp0Dbo/4d+dSuDkhqkRZdze/frP47pbQesd6sy8jY9UtiWqz70+u6aI3tHa/G+PrjNf27dmhMb4uCfu3ZKYhO75ek8alTQ/LOSuilFkS15mMfEbjHzOGjs1pPu+fflzhxsVXibJTdPhH7DpXBU9jyYj8iFwHVwWmV2DbYP93zurPXoHzefMwD2YInNUOu431DK3DUMPXHs8Xn2NcffsoNfOwvTN14NBypsmOcessd+V6N8CPzqUMu802Yyd2/+Fm9zeWhkbWWUTWLtTV1XRq51jeCJLGItbN7U3Y4/oNnKnQjYaqrXhYQx/XaB71MP1UrHskkjWZns71y5SDb8zs44uUJo3oQd9SKZ9SJbTEzuR7NmbawJX0Y3OyptB4ytGiWGh8y7IiqeKS8uNlmfFPy4tDkXFOjXVUHCbRTmz835ehCqvpvfGZb8v40cHR+ItHEkxcPZtr3z9tY4c6R8+1U4eG79PcDnZ37IamT1e6aQtuET74JzXeHurQnrw3vd+kIvAhdIDpMhdPuBpd2YlvLPOq/NosFyAHW98VJ0KBhH1ZLAW3Wi36JPpR0/P+GHmf47jxD6Ng7ElxGnS7Qdg//0rkN3gCwtjrUSyOAAAAAElFTkSuQmCC", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGBAMAAADvf4nZAAAAG1BMVEUAAABuZpBuZpBuZpBuZpBVT3A9OFAkITALChApzJBKAAAACXRSTlMAQIC///////8trPVxAAACLElEQVR42u2aXVLCMBRGg7AAZFgAYBeAyAKEfhUXwCgLQGEBjHYBYLNsJ00rqfQn93bUB+/33DNJTm6SPlyl2uTqn9JOrn1Twg7m8E04/sZ2AlAyK9I0GLh14SGomTriQU+/OO/o1TMva/P5ojD0s/ZOsnUHD2iw1np7HrwD4IEE62QNhJbuAtjTaH0CMMonThxaa73Op84YWusjsMyMR2RYJwCyZdMnnk59ZKt0w6APtloDzrJT6/dKqTkQM+gPK30OMGCjbZluWPT7tLa1ytuwMx39Cd3eGnPHsv3m19qidZ33gBWD3tozxjvf5oT2s0txz1Ee5vfaiqM8vZnMwuln9JTfildglPrh6yE0b8mGpzx7DrBjKVe2WIGn3XtNqpTng9fmoUq514/Hqkp5+ow2/TBtKpX74PtK5Ra/qaXjauUZP5hU5PIYucqbfmUblNen26C8PsMm5bUJGpXXZe6hvDIdUS7KRbkoF+WiXJSLclEuykW5KBflolyUi3JRLspFuSgX5aJclItyUS7KRbkoP6fXSvmwlfIS2l+52e6YrbyEJigvoQnKS2iC8hJrBOUlR4yg3FTLI1v5ZaVSlF+26RwJytMWwPibtKk/HRS1JSAoT6VHxVrxl2bbdPYlTY3+F1tUaKicUuih0zBqVg0K7Darmk5Q2sSzPpunWCdv62IHrf/gXyEOXWwQDvtU2u0RGpFhp8lnrBjJmnzCkeLlenI3G6sfTrvu9U+nZ59JxlcgsQAAAABJRU5ErkJggg==", "122:198"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHoAAADGBAMAAADvf4nZAAAAG1BMVEUAAABuZpBuZpBuZpBuZpBVT3A9OFAkITALChApzJBKAAAACXRSTlMAQIC///////8trPVxAAAFSUlEQVR42uVa63niOhDlVQCwFACJCyCBAi5Yhi3ASSgACAVwEwoAW2Xfzw/A9pyRRmizf65+hhzmKc2ZYVotn9P5n6LNZzAYPIp8mqnszJ76ztj2XN3PqyN+qGonnLgIDlTzvD6m9fUs+67gt/1+/3aDy9Cl2u8nXZzvXfGHFzk4Ouj7+Yql8F+FYF07aSF+bM3c/N8+dfP8mwfO5rncYx9aY/jCDO5yYK23dt0z0SsI1mlsC1vmsuikGbhFeJ4nB82di1n4SCm11vzJTJ+yojPVTgZ0kkXN5HCT6EL4mHd4dDKiEz7mWZpttLYK73M+iyzgXPiUU3xtQ2fCl5ziByv6wqgeCBQvEu4fHOyNHZ2pHuJgnwToBKo+Yi9X48TI63OZ4lofQcK0hYrnqocgXpEInHu9T81ey9CZ16c02hshGhguNjtPt/BRs5HhPbnZecTHTadtxOhj020BvF9fcb0a3g1fNDPthIsP+NakeceR0y5l2T8At4WNPF0h5+SHfqKUagRsjfWGwuN6yLpK/UaiwxkUvq2HDAQsKYpWXtpO5pCBgB3LjEKv/Ln+tgX0++NrUAOqelIP+FwpNpm7NJoEHdFgL9nrl9bThX79+f719Opb0ZWg9Gg468lGHVNJiC5NpRoaJGolGTvoUxs6rHwaUc1MaV7zC4/+Ax2VRTbNpe1fk23xGvS5Hzo0fBpb4h3LswXnuTRTAbry+Izc71jlhs7Js9VA03y484u29XWg6OySTYbPs9fJyPoygVdxW+lg1+YyOKIv8rmCPphf5B59s9M7OLIUcBDSiuroo379mqwQIS3OSZvSHD4+Wu/2nyedfu0+QAUOm4RLTFua4WaYh4GpLgSshznnZnswAuVfTlS7Um4PiEdxFRzMVrQ1kBp+oS1ZIDf8SHsqB8Nj2ge7dRakIiip4RfUiQZShr5FrWRPqHoK2/+OUPUL10mK0VPkNXEfukQtsNjnRPVAnC0pnXtIe/cyU8PHevfrHRs3r5jT/V48Euw78X8k0XC6BS5taJ7qi0cuGLpmHSfFmz10z03xxvMSuPTP5GlzNLtuuKvZ9bet55JoxPDApYgRw3Ed2b1/ZvcGlv+K4biG5e13VMz9N5pv/xFpqVIm6NOb2xBhqpE9NBO/0SbQKVYIE0ObjlenA6LYEA0sv7EPQFIzq8P28HmmZk+TAbL8RlUBQb7U7v8vkMnXiQ1ievWJbRtMea8hAwFLG9UGTZjLkIGAJXSYg6YafRywIxhibXDIADcndA7MLM/F/4BwkzrXhU0TRqekUIGLdCnShSZLQkeelEOz6AvlNZRDJze0beqIuslSQTgXGFNq8VuO7kunA3NzZ29Bq59Hs7MF21zAhPadt/hq7uO1uSfaL1t8MtXvlnjfUI/Xwe9l8nsV/V5kv2rgV4n8qqBfBfar/izzqAabZx4c61lWli941sMyrpf7tgrPuHi2F04GT3ML2/NjmgaWy3G96kXCDHtrYKnV1gKz+/T6+9i7md1znUVB0T8tnQXb1aTf+2/7xMaro/Ls5vw6Sb8u1q+D9uze/SYHflMLv4mJ57TGb1LkN6XynJD5Tec8J4MdmfD8xenjjbuNKFMWzCZVJHE4XmiSCD+yy1QdJdrEYnapcuErq8teTBtoH+Z7zW+g5TE3wPP3fWrZ0DyYwEvbwiHjucS+Lhmw8ESyqhkwm5Y70ZZpuZy6qotPYuGKaqesuxXx5YaofcmzAldv5a9r1+3YULRbO1TwhGNZf9fx2epttVrPBOyykNwUv3Rdph7ObtjZ5JH+dpD/itxv/dTx67//A4PQhxCh1koOAAAAAElFTkSuQmCC", "122:198"],
  ["data:image/png;base64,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", "122:198"],
  ["data:image/png;base64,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", "240:198"]
];
const SCRIM = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAEACAYAAAC6UvZOAAAAhElEQVR42u3VsQ0AIAgFUTTuP7ONC6gFaB6J7QWOT4xQ+dXWO65+20E+YLzvwAgkkqgDUa7UgRzoQJRJJJFEI4iyLRjBCI6JAw44+N4BiSSSSKIt2AKJckCiHJAI4BZIBAAAAPAvkAgAsAvoHAAAAAAA+BcAABwTgCSSKAckygGJxbcwAbVSBFosIm6zAAAAAElFTkSuQmCC";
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
];
const sectionOf = (id) => SECTIONS.find((s) => s.id === id) || SECTIONS[0];

// ---- Carga de datos por sección (solo en screenEvent) ----
let _homeCache = null;
async function vodHomeData() { if (!_homeCache) { const r = await apiPost("api/vod/home", {}); _homeCache = (r && r.data) || {}; } return _homeCache; }

// El estado tiene tope de 64 KB: capamos ítems por fila y nº de filas (como archive, RAIL_SIZE 20).
const RAIL_SIZE = 20, MAX_RAILS = 12, LIVE_PER_COL = 18, MAX_EVENTS = 30;
async function loadVod(sec) {
  const d = await vodHomeData();
  const recs = (d.recommends || []).filter(sec.pick);
  const hero = recs.slice(0, 5).map((it) => sc(toItem(it)));
  const top = recs.slice(0, 10).map((it) => sc(toItem(it)));
  const rails = [];
  if (sec.id === "peliculas") { const r = await recentRow(); if (r) rails.push({ id: "seen", title: r.title, items: r.items.slice(0, RAIL_SIZE).map((card) => [card.id, card.title, card.year || "", card.kind, card.ref, card.poster || "", ""]) }); }
  (d.shelves || []).forEach((s, i) => {
    const items = (s.items || []).filter(sec.pick).slice(0, RAIL_SIZE).map((it) => sc(toItem(it)));
    if (items.length) rails.push({ id: "r" + i, title: s.title || s.name || "", items });
  });
  return { hero, top, rails: rails.slice(0, MAX_RAILS) };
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

// Top 10 de la semana: número grande (arte de megavideo) superpuesto al poster.
function top10Node(items) {
  const h = 160, numH = 120, posterW = Math.round((h * 2) / 3);
  const cell = (c, i) => {
    const na = TOP_NUMBERS[i];
    if (!na) return null;
    const [url, aspect] = na;
    const [aw, ah] = aspect.split(":").map(Number);
    const numW = Math.round((numH * aw) / ah), lap = Math.round(numW * 0.45);
    return { type: "Stack", key: "top-" + safeKey(c[0]), w: snap(numW - lap + posterW), h, onTap: { go: { title: goTitle(c) } }, children: [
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
    { type: "Image", key: "slideImg-" + safeKey(c[0]), url: c[5], fit: "cover", h: HERO_H, alt: c[1], positioned: FILL },
    { type: "Image", key: "slideScrim-" + safeKey(c[0]), url: SCRIM, fit: "cover", alt: "", positioned: { left: 0, right: 0, bottom: 0, height: 240 } },
    { type: "Column", key: "slideText-" + safeKey(c[0]), gap: 12, positioned: { left: sideL, right: sideR, bottom: 16 }, children: [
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
  return [hero.length === 1 ? pages[0] : { type: "PageView", key: "hero" + hero.length, h: HERO_H, autoPlayMs: 6000, onPageChanged: "slide", children: pages }];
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
  if (state.error) return [gapTop, rows([failure("tabError", "retry")]), end];
  const data = state.data && state.data.tab === tab ? state.data : null;
  if (!data) return [heroSkeleton("heroSkeleton"), rows([railSkeleton(1), railSkeleton(2)]), end];
  if (sec.kind === "live") return [gapTop, rows(data.groups && data.groups.length ? liveGrid(data.groups) : [emptyTile("noLive", "live_tv", "Sin canales", "No channels", "No hay canales disponibles ahora.", "No channels available now.")]), end];
  if (sec.kind === "sports") return [gapTop, rows(sportsNodes(data)), end];
  const out = [];
  if (data.hero && data.hero.length) out.push(...heroNode(data.hero, state, L)); else out.push(gapTop);
  const body = [];
  if (data.top && data.top.length === 10) body.push(top10Node(data.top));
  body.push(...(data.rails || []).map(rail));
  if (!body.length) body.push(emptyTile("emptyTab", "info", "Nada por aquí", "Nothing here", "Esta sección no tiene títulos todavía.", "This section has no titles yet."));
  return [...out, rows(body), end];
}

// ---- Búsqueda ----
const searchOpenOps = (L) => [...(L.tv ? [{ hide: "tvNav" }] : L.immersive ? [{ hide: "topBar" }] : []), { show: "searchBar" }, { show: "found" }, { focus: "q" }];
const searchCloseOps = (L) => [{ hide: "searchBar" }, { hide: "found" }, { clear: "q" }, ...(L.tv ? [{ show: "tvNav" }] : L.immersive ? [{ show: "topBar" }] : [])];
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
  // Categorías como PILLS (Chips), siempre visibles — no un drawer.
  const sectionChips = { type: "Chips", key: "sectionChips", flex: 1, value: tab, onChanged: { ui: LOADING, event: "tab" }, options: SECTIONS.map((s) => ({ value: s.id, ...tw(s.es, s.en, "label") })) };
  const searchBtn = { type: "Stack", key: "searchHolder", w: PILL_H, h: PILL_H, radius: "full", background: "surface", children: [iconButton("searchButton", "search", "Buscar", "Search", search)] };
  // Barra superior flotante (immersive): logo + pills + buscar, en una fila.
  const topBar = { type: "Row", key: "topBar", gap: 8, crossAxisAlignment: "center", positioned: { top: topPad, left: L.left + 12, right: L.right + 12 }, children: [
    { type: "Image", key: "brandTop", url: MOVIEBOX_LOGO, h: 24, w: 120, fit: "contain", alt: "MovieBox" },
    sectionChips,
    searchBtn,
  ] };
  const tvNav = { type: "Row", key: "tvNav", gap: 8, crossAxisAlignment: "center", positioned: { top: 8, left: 48, right: 48 }, children: [
    { type: "Image", key: "tvName", url: MOVIEBOX_LOGO, h: 32, w: 160, fit: "contain", alt: "MovieBox" },
    { type: "TabBar", key: "tvTabs", flex: 1, divider: false, value: tab, onChanged: { ui: LOADING, event: "tab" }, tabs: SECTIONS.map((s) => ({ value: s.id, ...tw(s.es, s.en, "label") })) },
    iconButton("tvSearch", "search", "Buscar", "Search", search),
  ] };
  const searchBar = { type: "Row", key: "searchBar", hidden: true, gap: 4, crossAxisAlignment: "center", h: PILL_H, radius: "full", background: "surface", padding: { top: 0, bottom: 0, start: 4, end: 8 }, positioned: { top: L.tv ? 8 : topPad, left: L.tv ? 48 : L.left + 12, right: L.tv ? 48 : L.right + 64 }, children: [
    iconButton("closeSearch", "arrow_back", "Cerrar búsqueda", "Close search", close),
    { type: "TextField", key: "q", flex: 1, kind: "search", maxLength: 200, ...tw("Buscar en MovieBox", "Search MovieBox", "hintText"), onSubmitted: SEARCHING, trailingIcon: "search", ...tw("Buscar", "Search", "trailingLabel"), onTrailingTap: SEARCHING },
  ] };
  const plainChips = !L.tv && !L.immersive ? [{ type: "Row", key: "plainChipsRow", padding: PAD, children: [sectionChips] }] : [];
  const page = { type: "SingleChildScrollView", key: "homeScroll", positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: [...plainChips, ...pageNodes(state, tab, L)] };
  const loading = { type: "SingleChildScrollView", key: "tabLoading", hidden: true, positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: [heroSkeleton("loadingHero"), { type: "Column", key: "loadingRows", gap: 24, padding: PAD, children: [railSkeleton(7), railSkeleton(8)] }] };
  const found = { type: "Column", key: "found", hidden: true, background: "surface", positioned: FILL, children: [
    { type: "Spacer", key: "foundTop", h: headH },
    { type: "SingleChildScrollView", key: "foundScroll", flex: 1, padding: PAD, children: [{ type: "Column", key: "searchLoading", hidden: true, children: [railSkeleton(9)] }, { type: "Column", key: "foundBody", children: [foundBody(state)] }] },
  ] };
  const floating = L.tv ? [tvNav] : L.immersive ? [topBar] : [];
  const appBar = { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("close", "close", "Cerrar", "Close", { go: { close: true } }), title: { type: "Image", key: "brand", url: MOVIEBOX_LOGO, h: 24, w: 120, fit: "contain", alt: "MovieBox" }, actions: [iconButton("searchButton2", "search", "Buscar", "Search", search), iconButton("settingsButton", "settings", "Ajustes", "Settings", "openSettings")] };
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
    case "retry":
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
    case "slide":
      return { state: { slide: Number(e.value) || 0 } };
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
