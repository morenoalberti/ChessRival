// Fuentes externas (proveedores de torneos y FIDE). Todas pasan por el servidor intermedio (ver config.js).
// Contrato del servidor:
//   GET {PROXY}/api/torneo?url=…&top=N → { nombre, jugadores: [{ rank, name, federation, rating, points, fideId }] }
//   GET {PROXY}/api/fide/buscar?q= → [{ nombre, fideId, federacion, elo }]
import { PROXY_URL } from './config.js';
import { descargarImagenJugador } from './foto-fuentes.js';
import { completarTitulosVerificados } from './titulos-fide.js';

function uri(texto) {
  try { return new URL((texto ?? '').trim()); } catch { return null; }
}

/** Es la dirección de un proveedor de torneos que ChessRival sabe leer. */
export function esSoportada(texto) {
  const u = uri(texto);
  if (!u || !/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  return host === 'chess-results.com' || host.endsWith('.chess-results.com')
    || host === 'info64.org' || host.endsWith('.info64.org')
    || host === 'chessroster.com' || host.endsWith('.chessroster.com')
    || host === 'chessregister.com' || host === 'www.chessregister.com'
    || host === 'vegaresults.com' || host === 'www.vegaresults.com';
}

/** Lo escrito es la dirección de un torneo (y no el nombre de un jugador). */
export const esUrl = (texto) => esSoportada(texto) || /^http/i.test(texto);

/** Identifica un torneo aunque cambien los parámetros de seguimiento de la URL. */
export function claveTorneo(texto) {
  const u = uri(texto);
  if (!u) return texto;
  if (u.hostname.toLowerCase().includes('chess-results')) {
    const m = /tnr(\d+)/i.exec(u.href);
    if (m) return 'cr:' + m[1];
  }
  if (u.hostname.toLowerCase().includes('chessregister')) {
    const id = u.searchParams.get('event_key');
    if (id) return 'chessregister:' + id;
  }
  if (u.hostname.toLowerCase().includes('vegaresults')) {
    const id = /\/vr\/(\d+)/i.exec(u.pathname)?.[1] || u.searchParams.get('id');
    if (id) return 'vegaresults:' + id;
  }
  // El subdominio de ChessRoster identifica el club/organizador y debe formar parte de la clave.
  return u.hostname.toLowerCase() + '|' + u.pathname.replace(/\/+$/, '');
}

export class SinServidor extends Error {}

async function pedir(ruta, parametros) {
  if (!PROXY_URL) {
    throw new SinServidor('Esta función necesita el servidor intermedio de Cloudflare, que aún no está configurado (js/config.js).');
  }
  const url = new URL(ruta, PROXY_URL);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, v);
  let r;
  try { r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(45000) }); }
  catch (ex) {
    throw new Error(ex.name === 'TimeoutError'
      ? 'La fuente tarda demasiado en responder. Inténtalo de nuevo en un momento.'
      : 'No se pudo conectar con el servidor intermedio. Comprueba que está en marcha (iniciar.bat) y tu conexión a internet.');
  }
  if (!r.ok) throw new Error((await r.text().catch(() => '')) || `Error ${r.status} del servidor`);
  return r.json();
}

/** Los primeros `top` jugadores de la clasificación (top = 0: todos). */
export const cargarTorneo = (url, top = 5) => pedir('/api/torneo', { url: url.trim(), top });

/** Es un torneo de Info64 o Chess-Results: de los que se saben leer las rondas para calcular los posibles rivales. */
export function tieneRondas(texto) {
  const host = uri(texto)?.hostname.toLowerCase() ?? '';
  return ['info64.org', 'chess-results.com'].some(web => host === web || host.endsWith(`.${web}`));
}

/** Todos los jugadores del torneo y sus rondas: { nombre, totalRondas, jugadores, rondas }. */
export const rondasTorneo = (url) => pedir('/api/torneo/rondas', { url: url.trim() });

/** Comprueba a un jugador del torneo contra la FIDE: su ID FIDE real, federación, título y edad. */
export const verificarJugador = (j) =>
  pedir('/api/jugador/verificar', { name: j.name, fideId: j.fideId, federation: j.federation, rating: j.rating });
export const buscarFide = (texto) => pedir('/api/fide/buscar', { q: texto });

/** Título(s) y edad del jugador según su perfil de la FIDE: { titulo: 'FM · AIM', edad: '58 años' }. */
let titulosVerificados = null;
export async function fichaFide(id) {
  let ficha = null, fallo = null;
  try { ficha = await pedir('/api/fide/ficha', { id }); }
  catch (ex) { fallo = ex; }
  if (ficha?.fuente === 'FIDE' && ficha.titulosCompletos) return ficha;
  titulosVerificados ??= fetch('assets/fotos-fide/fuentes.json', { cache: 'no-cache' })
    .then(r => r.ok ? r.json() : []).then(v => Array.isArray(v) ? v : []).catch(() => []);
  const completa = completarTitulosVerificados(id, ficha, await titulosVerificados);
  if (completa) return completa;
  throw fallo || new Error('No se pudieron consultar los títulos del jugador.');
}

/** La foto de su perfil de la FIDE, reducida a 160×160 y en forma de data URL. '' si no tiene foto. */
export async function descargarFoto(id) {
  const blob = await descargarImagenJugador(id, PROXY_URL);
  if (!blob) return '';
  const imagen = await createImageBitmap(blob);

  const tam = 160;
  const lienzo = Object.assign(document.createElement('canvas'), { width: tam, height: tam });
  const ctx = lienzo.getContext('2d', { willReadFrequently: true });
  const lado = Math.min(imagen.width, imagen.height);   // recorte cuadrado centrado
  const origen = [(imagen.width - lado) / 2, (imagen.height - lado) / 2, lado, lado];

  // Sin foto, la FIDE devuelve una imagen transparente o blanca: más del 90 % de los píxeles lo son.
  ctx.drawImage(imagen, ...origen, 0, 0, tam, tam);
  const px = ctx.getImageData(0, 0, tam, tam).data;
  let vacios = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] < 30 || (px[i] >= 235 && px[i + 1] >= 235 && px[i + 2] >= 235)) vacios++;
  if (vacios >= (px.length / 4) * 0.9) return '';

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, tam, tam);
  ctx.drawImage(imagen, ...origen, 0, 0, tam, tam);
  return lienzo.toDataURL('image/jpeg', 0.85);
}

/** FIDE desde el servidor del sitio primero; el Worker intenta FIDE y usa Lichess solo como último respaldo. */
export async function estadisticasFide(id) {
  const url = new URL('/api/fide/estadisticas', location.origin);
  url.searchParams.set('id', id);
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(18000) });
    if (response.ok) {
      const datos = await response.json();
      if (datos?.fuente === 'FIDE' && !datos.parcial && datos.bloques?.some(b => b.blancas && b.negras)) return datos;
    }
  } catch { /* si el servidor del sitio no llega a FIDE, se consulta el respaldo */ }
  return pedir('/api/fide/estadisticas', { id });
}

/** La evolución del ELO mes a mes: [{ fecha: 'AAAA-MM', standard, rapid, blitz }]. */
export const historialElo = (id) => pedir('/api/fide/historial', { id });
