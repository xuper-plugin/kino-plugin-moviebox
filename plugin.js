// MovieBox — plugin de Kino. Fork de kinotvapp/kino-plugin-archive; capa de datos = Cinebetix.
// Un solo archivo, sin build: contrato arriba, pantalla abajo (como archive).
// API: https://api-tv.cinebetix.com (+ cinebetix.com para búsqueda/detalle y relay en vivo).

// ==================== API (Task 2) ====================

// ==================== MAP: respuestas API -> items Kino (Task 2) ====================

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
