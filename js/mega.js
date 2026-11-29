// La base de datos de partidas del usuario: guarda qué base eligió, la abre al arrancar y busca las partidas
// de un jugador. Hay dos formas de leerla:
//  · Con el servidor local (servidor.py, el normal con iniciar.bat): el servidor abre el cuadro «Elegir archivo .cbh» de Windows, recuerda la ruta
//    y entrega a la página los cuatro archivos de la base por trozos, sin ningún aviso del navegador (igual que la versión de escritorio).
//    La base convertida a SQLite (tools/mega_a_sqlite.py) y el .2cbh los busca el propio servidor.
//  · Sin él (la web publicada): el selector de carpetas del navegador; los permisos (FileSystemHandle) se guardan y el navegador los pide confirmar.
import { leerAjuste, guardarAjuste } from './db.js';
import { ChessBaseDatabase, ErrorBase } from './chessbase.js';
import { claveJugador, guardarPartidas, refrescarTarjetasDe } from './db-partidas.js';
import { cargarLibroAperturas, clasificarApertura } from './aperturas.js';
import { detectarRitmo, leerPgn } from './pgn.js';
import { elegirCarpetaDe } from './elegir-archivos.js';
import { PROXY_URL } from './config.js';

export const MAX_POR_JUGADOR = 300;          // las más recientes

/** El estado que enseña el aviso: base abierta, error o permiso pendiente (el navegador pide confirmar al volver a abrir los archivos). */
export const estado = { base: null, error: null, pendiente: false, nombre: '', local: false, remota: false, formato: '' };

let handles = null;
let cola = Promise.resolve();                  // un solo recorrido de la base a la vez

export const disponible = () => estado.local || 'showDirectoryPicker' in window;

// ---------- Servidor local ----------

async function llamarLocal(ruta, cuerpo, señal = null) {
  const r = await fetch(ruta, cuerpo === undefined ? { signal: señal } : { method: 'POST', headers: { 'X-ChessRival': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo), signal: señal });
  let datos;
  try { datos = await r.json(); } catch { datos = null; }
  if (!r.ok) throw new Error(datos?.error || `El servidor local respondió con el error ${r.status}.`);
  return datos;
}

const TWIC_KEY_STORAGE = 'chessrival_twic_access_key';

async function fetchMegaRemota(url, señal) {
  const leerClave = () => { try { return localStorage.getItem(TWIC_KEY_STORAGE) || ''; } catch { return ''; } };
  const pedirClave = () => {
    const clave = window.prompt('Introduce tu clave privada para TWIC / Enter your private TWIC key. Solo se guarda en este navegador / Stored only in this browser.');
    if (!clave?.trim()) return '';
    try { localStorage.setItem(TWIC_KEY_STORAGE, clave.trim()); } catch { /* el siguiente intento aún puede usar la clave */ }
    return clave.trim();
  };
  const consultar = (clave) => fetch(url, {
    signal: señal,
    headers: clave ? { 'X-TWIC-Key': clave } : {}
  });
  let clave = leerClave();
  let response = await consultar(clave);
  if (response.status === 401) {
    const claveNueva = pedirClave();
    if (claveNueva) {
      clave = claveNueva;
      response = await consultar(clave);
    }
  }
  return response;
}

/** Los archivos de la base servidos por el servidor local, con la forma que espera ChessBaseDatabase (nombre + getFile()). */
function handlesLocales(info) {
  return ['cbh', 'cbg', 'cbp', 'cbt'].map(ext => ({
    name: `${info.nombre}.${ext}`,
    getFile: async () => {
      const url = `/local/mega/archivo/${ext}`;
      const leer = async (init) => { const r = await fetch(url, init); if (!r.ok && r.status !== 206) throw new Error(`No se pudo leer ${info.nombre}.${ext} (error ${r.status}).`); return r.arrayBuffer(); };
      return {
        size: info.tamanos[ext],
        slice: (a, b) => ({ arrayBuffer: () => (b > a ? leer({ headers: { Range: `bytes=${a}-${b - 1}` } }) : Promise.resolve(new ArrayBuffer(0))) }),
        arrayBuffer: () => leer()
      };
    }
  }));
}

/** Las bases que busca el propio servidor local (el .2cbh y la convertida a SQLite): la página recibe las partidas ya en PGN. */
const leidaPorServidor = (formato) => formato === '2cbh' || formato === 'sqlite';

/** ¿Hay servidor local con soporte para la base de datos? Devuelve su estado, o null (web publicada). */
async function infoLocal() {
  try { const i = await llamarLocal('/local/mega'); return i?.disponible ? i : null; } catch { return null; }
}

async function infoRemota() {
  try {
    const r = await fetch(`${PROXY_URL}/api/mega/estado`, { cache: 'no-store' });
    if (!r.ok) return null;
    const i = await r.json();
    return i?.disponible ? i : null;
  } catch { return null; }
}

async function abrirLocal(info) {
  if (!info.configurada) { estado.base = null; estado.error = null; estado.pendiente = false; estado.formato = ''; return; }
  if (info.error) { estado.base = null; estado.error = info.error; estado.pendiente = false; estado.formato = info.formato || ''; return; }
  if (leidaPorServidor(info.formato)) {
    estado.base = { nombre: info.nombre, totalPartidas: info.totalPartidas || 0, formato: info.formato };
    estado.nombre = info.nombre; estado.formato = info.formato; estado.error = null; estado.pendiente = false;
    await guardarAjuste('mega_nombre', estado.nombre);
    return;
  }
  await abrir(handlesLocales(info));
}


async function permiso(h, pedir) {
  const opciones = { mode: 'read' };
  if ((await h.queryPermission(opciones)) === 'granted') return true;
  return pedir && (await h.requestPermission(opciones)) === 'granted';
}

async function abrir(h) {
  try {
    estado.base = await ChessBaseDatabase.abrir(h);
    estado.error = null; estado.pendiente = false; estado.nombre = estado.base.nombre; estado.formato = 'cbh';
    await guardarAjuste('mega_nombre', estado.nombre);
  } catch (ex) {
    estado.base = null; estado.pendiente = false; estado.formato = '';
    estado.error = ex instanceof ErrorBase ? ex.message : `No se pudo abrir la base: ${ex.message}`;
  }
}

/** Al arrancar: vuelve a abrir la base que se eligió la vez anterior (si el navegador ya da permiso; si no, queda «pendiente»). */
export async function restaurar() {
  const local = await infoLocal();
  estado.local = !!local;
  if (local) { await abrirLocal(local); return; }
  const remota = await infoRemota();
  if (remota) {
    estado.base = { nombre: remota.nombre || 'Base de datos', totalPartidas: remota.totalPartidas || 0, formato: 'cloudflare' };
    estado.nombre = estado.base.nombre; estado.formato = 'cloudflare'; estado.remota = true;
    estado.error = null; estado.pendiente = false;
    await guardarAjuste('mega_nombre', estado.nombre);
    return;
  }
  estado.remota = false;
  try { handles = await leerAjuste('mega_handles', null); } catch { handles = null; }
  estado.nombre = (await leerAjuste('mega_nombre', '')) ?? '';
  if (!handles?.length) { estado.base = null; estado.error = null; estado.pendiente = false; estado.formato = ''; return; }
  const todos = (await Promise.all(handles.map(h => permiso(h, false).catch(() => false)))).every(Boolean);
  if (todos) await abrir(handles);
  else { estado.base = null; estado.error = null; estado.pendiente = true; }
}

/** Debe llamarse desde un clic: el navegador solo deja pedir el permiso así. */
export async function pedirPermiso() {
  if (!handles?.length) return false;
  const ok = (await Promise.all(handles.map(h => permiso(h, true).catch(() => false)))).every(Boolean);
  if (ok) await abrir(handles);
  return ok;
}

/** Elige la base con el selector de archivos del navegador (hay que elegir a la vez .cbh, .cbg, .cbp y .cbt). Devuelve un error para el usuario, undefined si se cancela, o null. */
export async function elegir() {
  if (estado.local) {
    let r;
    try { r = await llamarLocal('/local/mega/elegir', {}); } catch (ex) { return ex.message; }
    if (r.cancelado) return undefined;
    if (!r.sinInterfaz) {
      if (r.error) return r.error;
      await abrirLocal(r);
      return estado.base ? null : estado.error;
    }
    // el servidor no tiene interfaz gráfica: se usa el selector del navegador
  }
  const r = await elegirCarpetaDe({ id: 'base-partidas', principal: 'cbh', extensiones: ['cbh', 'cbg', 'cbp', 'cbt'], nombre: 'la base de datos' });
  if (!r) return undefined;
  if (r.error) return r.error;
  const completos = [r.archivos.cbh, r.archivos.cbg, r.archivos.cbp, r.archivos.cbt];
  await abrir(completos);
  if (!estado.base) return estado.error;
  handles = completos;
  await guardarAjuste('mega_handles', completos);
  return null;
}

const enCola = (tarea) => { const t = cola.then(tarea); cola = t.catch(() => {}); return t; };

/** Cuántas partidas de este jugador hay en la base (por nombre y ELO), sin importar nada. Lee el índice completo: tarda unos segundos. */
export function contar(jugador, progreso, señal) {
  if (!estado.base) return Promise.resolve(null);
  if (leidaPorServidor(estado.base.formato)) return buscar(jugador, progreso, señal).then(r => r?.candidatas ?? null);
  return enCola(async () => (await estado.base.buscar([{ nombre: jugador.name, elo: jugador.rating }], 0, progreso, señal))[0].candidatas);
}

/** Prepara las partidas del jugador sin guardarlas. El resultado se reutiliza al pulsar «Importar». */
export function buscar(jugador, progreso, señal) {
  const base = estado.base;
  if (!base) return Promise.resolve(null);
  if (base.formato === 'cloudflare') return enCola(async () => {
    if (señal?.aborted) throw new DOMException('Búsqueda cancelada', 'AbortError');
    progreso('Buscando partidas en la base de datos…');
    await cargarLibroAperturas();
    const url = new URL(`${PROXY_URL}/api/mega/buscar`);
    url.searchParams.set('nombre', jugador.name || '');
    url.searchParams.set('elo', jugador.rating || 0);
    url.searchParams.set('fide', jugador.fideId || '');
    const response = await fetchMegaRemota(url, señal);
    const r = await response.json().catch(() => null);
    if (!response.ok) throw new ErrorBase(r?.error || `El servidor respondió con el error ${response.status}.`);
    const partidas = [];
    let noLegibles = r?.noLegibles || 0;
    for (const encontrada of r?.partidas || []) {
      if (señal?.aborted) throw new DOMException('Búsqueda cancelada', 'AbortError');
      const partida = leerPgn(encontrada.pgn || '')[0];
      if (!partida) { noLegibles++; continue; }
      partidas.push({ partida, color: encontrada.color });
    }
    progreso(`Partidas preparadas: ${partidas.length.toLocaleString()}`);
    return { partidas, candidatas: r?.candidatas || 0, noLegibles, jugadorClave: claveJugador(jugador) };
  });
  if (leidaPorServidor(base.formato)) return enCola(async () => {
    if (señal?.aborted) throw new DOMException('Búsqueda cancelada', 'AbortError');
    progreso(base.formato === '2cbh' ? 'Buscando partidas en la base de datos…' : 'Buscando partidas en la base de datos…');
    await cargarLibroAperturas();
    const r = await llamarLocal('/local/mega/buscar', { nombre: jugador.name, elo: jugador.rating, fide: jugador.fideId }, señal);
    if (r.error) throw new ErrorBase(r.error);
    const partidas = [];
    let noLegibles = r.noLegibles || 0;
    for (const encontrada of r.partidas || []) {
      if (señal?.aborted) throw new DOMException('Búsqueda cancelada', 'AbortError');
      const partida = leerPgn(encontrada.pgn || '')[0];
      if (!partida) { noLegibles++; continue; }
      partidas.push({ partida, color: encontrada.color });
    }
    progreso(`Partidas preparadas: ${partidas.length.toLocaleString()}`);
    return { partidas, candidatas: r.candidatas || 0, noLegibles, jugadorClave: claveJugador(jugador) };
  });
  return enCola(async () => {
    const cancelar = () => { if (señal?.aborted) throw new DOMException('Búsqueda cancelada', 'AbortError'); };
    cancelar();
    await cargarLibroAperturas();
    cancelar();
    const [r] = await base.buscar([{ nombre: jugador.name, elo: jugador.rating }], MAX_POR_JUGADOR, progreso, señal);
    cancelar();
    return { ...r, jugadorClave: claveJugador(jugador) };
  });
}

/** Guarda una búsqueda ya preparada sin volver a recorrer los archivos de la base. */
export async function importarEncontradas(jugador, encontradas) {
  const clave = claveJugador(jugador);
  if (!encontradas || encontradas.jugadorClave !== clave) throw new Error('La búsqueda no corresponde a este jugador.');
  const items = encontradas.partidas.map(({ partida, color }) => ({ partida, color, ...clasificarApertura(partida), ritmo: detectarRitmo(partida) }));
  const g = await guardarPartidas(clave, items, 'Base de datos');
  await guardarAjuste(`mega_buscado:${clave}`, new Date().toISOString());
  await refrescarTarjetasDe(clave);
  return { candidatas: encontradas.candidatas, nuevas: g.nuevas, yaEstaban: g.repetidas + g.enLote, noLegibles: encontradas.noLegibles };
}

/** Busca en la base las partidas de este jugador y las guarda. Devuelve { candidatas, nuevas, yaEstaban, noLegibles }. */
export async function importar(jugador, progreso, señal) {
  const encontradas = await buscar(jugador, progreso, señal);
  return encontradas ? importarEncontradas(jugador, encontradas) : { candidatas: 0, nuevas: 0, yaEstaban: 0, noLegibles: 0 };
}
