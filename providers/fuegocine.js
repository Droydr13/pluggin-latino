const BASE = 'https://fuegocine.com';
const TMDB_KEY = '439c478a771f35c05022f9feabcca01c';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const LIMITE_MS = 6000;

function conTiempo(promesa, ms) {
  return Promise.race([promesa, new Promise((r) => setTimeout(() => r(null), ms))]);
}

async function pedir(url, opciones = {}) {
  try {
    const r = await conTiempo(fetch(url, {
      method: opciones.method || 'GET',
      headers: { 'User-Agent': UA, Referer: `${BASE}/`, ...(opciones.headers || {}) },
      body: opciones.body
    }), opciones.limite || LIMITE_MS);
    if (!r || !r.ok) return null;
    return opciones.json ? await r.json() : await r.text();
  } catch (e) {
    return null;
  }
}

const normalizar = (t) =>
  String(t || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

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
  return { titulos: [...new Set(titulos)], anio: fecha ? Number(fecha.slice(0, 4)) : null };
}

function resultadosBusqueda(html, tipo) {
  const ruta = tipo === 'tv' ? 'shows' : 'movies';
  const patron = new RegExp(`href="(https://fuegocine\\.com/${ruta}/details/[^"]+)"[\\s\\S]*?video-item-content">([^<]+)<`, 'g');
  const lista = [];
  let m;
  while ((m = patron.exec(html))) lista.push({ url: m[1], titulo: m[2].trim() });
  return lista;
}

async function buscarPagina(datos, tipo) {
  const vistos = new Set();
  for (const titulo of datos.titulos) {
    const html = await pedir(`${BASE}/search_elastic?s=${encodeURIComponent(titulo)}`);
    if (!html) continue;
    const buscados = new Set(datos.titulos.map(normalizar));
    for (const r of resultadosBusqueda(html, tipo)) {
      if (vistos.has(r.url)) continue;
      vistos.add(r.url);
      if (buscados.has(normalizar(r.titulo))) return r.url;
    }
  }
  return null;
}

function iframes(html) {
  const bloque = html.match(/serverHtmlContent\s*=\s*\{([\s\S]*?)\};/);
  const fuente = bloque ? bloque[1] : html;
  return [...new Set([...fuente.matchAll(/<iframe[^>]+src="([^"]+)"/g)].map((m) => m[1]))];
}

function anioDePagina(html) {
  const m = html.match(/fa-calendar-alt"><\/i>\s*[A-Za-z]{3}\s+\d{1,2}\s+(\d{4})/);
  return m ? Number(m[1]) : null;
}

async function paginaEpisodio(detalles, temporada, episodio) {
  const html = await pedir(detalles);
  if (!html) return null;
  const objetivo = `${String(temporada).padStart(2, '0')}x${String(episodio).padStart(2, '0')}`;
  const buscar = (texto) => {
    const m = texto.match(new RegExp(`href="(https://fuegocine\\.com/shows/[^"/]+/${objetivo}-[^"]*/\\d+)"`));
    return m ? m[1] : null;
  };
  const directo = buscar(html);
  if (directo) return directo;
  const temporadas = [...html.matchAll(/href="(https:\/\/fuegocine\.com\/shows\/[^"]+\/seasons\/[^"]*?(\d+)\/\d+)"/g)];
  const elegida = temporadas.find((t) => Number(t[2]) === Number(temporada));
  const paginas = elegida ? [elegida[1]] : [];
  const primero = html.match(/href="(https:\/\/fuegocine\.com\/shows\/[^"/]+\/\d{2}x\d{2}-[^"]*\/\d+)"/);
  if (primero) paginas.push(primero[1]);
  for (const p of paginas) {
    const texto = await pedir(p);
    const encontrado = texto && buscar(texto);
    if (encontrado) return encontrado;
  }
  return null;
}

async function desdeVidero(src) {
  const m = src.match(/videro\.[a-z]+\/(?:e|v|d|embed)\/([A-Za-z0-9]+)/i);
  if (!m) return null;
  const info = await pedir(`https://videro.my/api/videos/public/${m[1]}?origin=${encodeURIComponent(`${BASE}/`)}`, { json: true, headers: { Referer: `https://videro.my/e/${m[1]}` } });
  if (info && info.status && info.status !== 'ready') return null;
  return {
    name: 'Server',
    title: info && info.title ? info.title : 'FuegoCine',
    url: `https://videro.my/api/videos/download/${m[1]}`,
    quality: '',
    language: 'Latino'
  };
}

function datosOrigin(html) {
  const m = String(html || '').match(/<script[^>]+id=["']so-play["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]).data || null;
  } catch (e) {
    return null;
  }
}

async function paginaOrigin(url, cabeceras) {
  try {
    const r = await conTiempo(fetch(url, { headers: { 'User-Agent': UA, ...cabeceras } }), LIMITE_MS);
    if (!r || !r.ok) return { datos: null, galleta: '' };
    const crudo = r.headers && r.headers.get('set-cookie');
    const galleta = crudo ? crudo.split(/,(?=\s*[A-Za-z0-9_.\-]+=)|\n/).map((c) => c.split(';')[0].trim()).filter((c) => c.includes('=')).join('; ') : '';
    return { datos: datosOrigin(await r.text()), galleta };
  } catch (e) {
    return { datos: null, galleta: '' };
  }
}

async function desdeEmbedorigin(src) {
  const m = src.match(/embedorigin\.[a-z]+\/e\/([A-Za-z0-9]+)/i);
  if (!m) return null;
  const ref = `${BASE}/`;
  const pagina = `https://embedorigin.cc/e/${m[1]}`;
  const primera = await paginaOrigin(pagina, { Referer: ref });
  let info = primera.datos;
  if (info && !info.hls && !info.mp4 && info.ad) {
    const cabeceras = { Referer: pagina, ...(primera.galleta ? { Cookie: primera.galleta } : {}) };
    if (info.view) {
      const sesion = Math.random().toString(36).slice(2) + Date.now().toString(36);
      await pedir(`https://embedorigin.cc/app/v1/play/${m[1]}/beat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: '*/*', Origin: 'https://embedorigin.cc', ...cabeceras },
        body: JSON.stringify({ session: sesion, watched_sec: 0, adblock: false, ref, pos: 0, len: 0, view: info.view })
      });
    }
    const consulta = `${pagina}?ref=${encodeURIComponent(ref)}&ad=${encodeURIComponent(info.ad)}`;
    let segunda = (await paginaOrigin(consulta, cabeceras)).datos;
    if (segunda && !segunda.hls && !segunda.mp4 && info.view) segunda = (await paginaOrigin(`${consulta}&view=${encodeURIComponent(info.view)}`, cabeceras)).datos;
    info = segunda;
  }
  const url = info && (info.hls || info.mp4);
  if (!url) return null;
  return {
    name: 'Server',
    title: info.title || 'FuegoCine',
    url,
    quality: '',
    language: 'Latino',
    headers: { Origin: 'https://embedorigin.cc', Referer: 'https://embedorigin.cc/', 'User-Agent': UA }
  };
}

async function getStreams(tmdbId, tipo, temporada, episodio) {
  const esSerie = tipo === 'tv' || tipo === 'series';
  const datos = await datosTmdb(tmdbId, esSerie ? 'tv' : 'movie');
  if (!datos) return [];
  const detalles = await buscarPagina(datos, esSerie ? 'tv' : 'movie');
  if (!detalles) return [];
  let pagina;
  if (esSerie) {
    pagina = await paginaEpisodio(detalles, temporada, episodio);
  } else {
    pagina = detalles.replace('/movies/details/', '/movies/watch/');
  }
  if (!pagina) return [];
  const html = await pedir(pagina);
  if (!html) return [];
  if (!esSerie && datos.anio) {
    const anio = anioDePagina(html);
    if (anio && Math.abs(anio - datos.anio) > 1) return [];
  }
  const resultados = await Promise.all(
    iframes(html).map((src) => {
      if (/videro\./i.test(src)) return desdeVidero(src);
      if (/embedorigin\./i.test(src)) return desdeEmbedorigin(src);
      return null;
    })
  );
  return resultados.filter(Boolean);
}

module.exports = { getStreams };
