# MovieBox — plugin de Kino

Películas, series, anime, doramas, TV en vivo y deportes dentro de [Kino](https://kinotvapp.github.io/kino-plugins/), sobre el API de Cinebetix. Sin cuenta ni login.

Fork de la plantilla oficial [`kinotvapp/kino-plugin-archive`](https://github.com/kinotvapp/kino-plugin-archive): un solo `plugin.js` escrito a mano, sin build. apiVersion 37 (Kino 0.9.96+).

## Qué hace
| Capacidad | Cómo |
|---|---|
| `home` | Filas del catálogo VOD (`api/vod/home`): estrenos, sagas, superhéroes, series, anime… |
| `search` | Búsqueda VOD (`cinebetix.com/api/bfhd/search`). |
| `episodes` | Temporadas/episodios de una serie (`api/bfhd/title`) y capítulos de un dorama (`api/dramabx/detail`). |
| `resolve` | Reproduce: VOD por HLS firmado (`api/vod/sources` → relay, con `sign()`), doramas por MP4 de CDN, canales en vivo por el relay/magis abierto. |
| `channels` | TV en vivo desde `cinebetix.com/api/channels` (canales `webPlayable`, 7 categorías, con logo). |
| `screen` | Pantalla propia estilo archive: carrusel, filas, TV en vivo, Deportes, Mi lista, Ajustes, Seguir viendo. |
| `homeWidget` | Widget del inicio del teléfono con 6 películas destacadas. |

## Ajustes
- **Idioma** de audio: Latino (por defecto), Castellano, Subtitulado.
- **Calidad**: Automática (por defecto), 1080p, 4K.

## Hosts
Declara `cinebetix.com`, `image.tmdb.org` y `raw.githubusercontent.com`, y `streamHosts: "any"` (los streams rotan de CDN). Kino los muestra antes de instalar.

## La primera vez
El sitio pide comprobar que eres una persona. Toca **Verificar** en la pantalla de MovieBox: se abre una ventana del sitio, la pasas y listo. La verificación dura unas horas; cuando vence, MovieBox la vuelve a pedir.

## Instalar en Kino
**Plugins ▸ Agregar plugins ▸ +** (en la TV, **Ajustes ▸ Plugins ▸ +**), y escribe la dirección del repositorio:
```
xuper-plugin/kino-plugin-moviebox
```

## Probar en local (Node ≥ 18)
```
node sdk/validate.mjs .
node sdk/run.mjs . home
node sdk/run.mjs . screen --context '{"caps":["immersive"],"insets":{"top":37,"bottom":24,"left":0,"right":0}}'
node --test test/*.test.mjs
```

## Créditos
Código base y SDK de `kinotvapp/kino-plugin-archive` (Apache-2.0; ver `LICENSE`/`NOTICE`). El contenido que reproduce no es nuestro: pertenece a su servicio de origen.
