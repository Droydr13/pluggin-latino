const BASE = 'https://www.frikiserie.com';
const TMDB_KEY = '439c478a771f35c05022f9feabcca01c';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const CATALOGO_MS = 12 * 3600 * 1000;
const CALIDADES = { full: '1080p', hd: '720p', sd: '480p', low: '360p', lowest: '240p', mobile: '144p' };

let catalogo = null;
let cargando = null;

function conTiempo(promesa, ms) {
  return Promise.race([promesa, new Promise((r) => setTimeout(() => r(null), ms))]);
}

async function pedir(url, opciones = {}) {
  try {
    const r = await conTiempo(fetch(url, {
      headers: { 'User-Agent': UA, Referer: `${BASE}/`, ...(opciones.headers || {}) }
    }), opciones.limite || 8000);
    if (!r || !r.ok) return null;
    return opciones.json ? await r.json() : await r.text();
  } catch (e) {
    return null;
  }
}

const NUMEROS = { cero: '0', uno: '1', una: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8', nueve: '9', diez: '10', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };

const normalizar = (t) =>
  String(t || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\(\s*\d{4}\s*\)/g, ' ')
    .replace(/&/g, ' y ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((p) => NUMEROS[p] || p)
    .join(' ');

async function cargarCatalogo() {
  if (catalogo && catalogo.vence > Date.now()) return catalogo;
  if (cargando) return cargando;
  cargando = (async () => {
    const [capitulos, info] = await Promise.all([
      pedir(`${BASE}/assets/data/capitulos.json`, { json: true, limite: 20000 }),
      pedir(`${BASE}/assets/data/info.json`, { json: true, limite: 20000 })
    ]);
    const lista = capitulos && Array.isArray(capitulos.capitulos) ? capitulos.capitulos : null;
    const fichas = info && Array.isArray(info.info) ? info.info : [];
    if (!lista) return catalogo;
    const series = new Map();
    for (const c of lista) {
      if (!c || !c.serie || !/ok\.ru\/videoembed\//.test(c.video || '')) continue;
      const clave = normalizar(c.serie);
      if (!series.has(clave)) series.set(clave, []);
      series.get(clave).push({ temporada: Number(c.temporada) || 1, capitulo: Number(c.capitulo) || 0, video: c.video });
    }
    const peliculas = fichas
      .filter((f) => f && f.tipo === 'pelicula' && /ok\.ru\/videoembed\//.test(f.video || ''))
      .map((f) => ({ clave: normalizar(f.titulo), anio: Number(f.fecha) || null, video: f.video }));
    catalogo = { series, peliculas, vence: Date.now() + CATALOGO_MS };
    return catalogo;
  })().finally(() => {
    cargando = null;
  });
  return cargando;
}

async function datosTmdb(tmdbId, tipo) {
  const ruta = tipo === 'tv' ? 'tv' : 'movie';
  const [es, en] = await Promise.all([
    pedir(`https://api.themoviedb.org/3/${ruta}/${tmdbId}?api_key=${TMDB_KEY}&language=es-MX`, { json: true }),
    pedir(`https://api.themoviedb.org/3/${ruta}/${tmdbId}?api_key=${TMDB_KEY}&language=en-US`, { json: true })
  ]);
  if (!es && !en) return null;
  const base = es || en;
  const titulos = [es && (es.title || es.name), en && (en.title || en.name), base.original_title || base.original_name].filter(Boolean);
  const fecha = base.release_date || base.first_air_date || '';
  return { claves: [...new Set(titulos.map(normalizar))].filter(Boolean), anio: fecha ? Number(fecha.slice(0, 4)) : null };
}

async function desdeOkru(embed) {
  const id = (embed.match(/videoembed\/(\d+)/) || [])[1];
  if (!id) return [];
  const html = await pedir(`https://ok.ru/videoembed/${id}`, { headers: { Referer: `${BASE}/` } });
  const bloque = html && html.match(/data-options="([^"]+)"/);
  if (!bloque) return [];
  let meta;
  try {
    const opciones = JSON.parse(bloque[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    meta = typeof opciones.flashvars.metadata === 'string' ? JSON.parse(opciones.flashvars.metadata) : opciones.flashvars.metadata;
  } catch (e) {
    return [];
  }
  if (!meta) return [];
  const salida = [];
  const videos = Array.isArray(meta.videos) ? meta.videos.filter((v) => v && v.url && CALIDADES[v.name]) : [];
  const mejor = videos.sort((a, b) => parseInt(CALIDADES[b.name], 10) - parseInt(CALIDADES[a.name], 10))[0];
  if (mejor) salida.push({ name: 'FrikiSeries (Ok.ru)', title: (meta.movie && meta.movie.title) || 'FrikiSeries', url: mejor.url, quality: CALIDADES[mejor.name], language: 'Latino' });
  if (meta.hlsManifestUrl) salida.push({ name: 'FrikiSeries (Ok.ru)', title: (meta.movie && meta.movie.title) || 'FrikiSeries', url: meta.hlsManifestUrl, quality: mejor ? CALIDADES[mejor.name] : '', language: 'Latino' });
  return salida;
}

async function getStreams(tmdbId, tipo, temporada, episodio) {
  const esSerie = tipo === 'tv' || tipo === 'series';
  const [cat, datos] = await Promise.all([cargarCatalogo(), datosTmdb(tmdbId, esSerie ? 'tv' : 'movie')]);
  if (!cat || !datos) return [];
  if (esSerie) {
    const capitulos = datos.claves.map((c) => cat.series.get(c)).find(Boolean);
    if (!capitulos) return [];
    const t = Number(temporada) || 1;
    const e = Number(episodio) || 1;
    const elegido = capitulos.find((c) => c.temporada === t && c.capitulo === e);
    return elegido ? desdeOkru(elegido.video) : [];
  }
  const peli = cat.peliculas.find((p) => datos.claves.includes(p.clave) && (!p.anio || !datos.anio || Math.abs(p.anio - datos.anio) <= 1));
  return peli ? desdeOkru(peli.video) : [];
}

module.exports = { getStreams };
