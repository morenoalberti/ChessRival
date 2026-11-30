export const rutaFotoFide = id => `/api/fide/foto?id=${encodeURIComponent(id)}`;

// Copias guardadas en assets/fotos-fide/: se cargan como archivo, así funcionan también en un alojamiento estático.
const FOTOS_INCLUIDAS = new Set(['2210576', '2220156', '2256657']);
export const rutaFotoWeb = id => FOTOS_INCLUIDAS.has(String(id)) ? `assets/fotos-fide/${id}.jpg` : rutaFotoFide(id);

/** Copia incluida o servidor de la web primero; Cloudflare conserva las fuentes alternativas. */
export async function descargarImagenJugador(id, proxy) {
  const rutas = [rutaFotoWeb(id), ...(proxy ? [proxy + rutaFotoFide(id)] : [])];
  let fallo = null;
  for (const url of rutas) {
    try {
      const r = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
      if (r.status === 404) continue;
      if (!r.ok) throw new Error(`Error ${r.status} al descargar la foto`);
      if (!r.headers.get('content-type')?.startsWith('image/')) throw new Error('La fuente no ha devuelto una imagen.');
      return await r.blob();
    } catch (ex) { fallo = ex; }
  }
  if (fallo) throw fallo;
  return null;
}
