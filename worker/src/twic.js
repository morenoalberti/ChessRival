// Actualización semanal de partidas (boletines TWIC) en la nube, sin claves ni equipos encendidos.
// Un disparo programado despierta este Durable Object, que descarga el boletín nuevo y lo reparte en los
// fragmentos «twic/fide/xxx.json.gz» de R2 en pasos pequeños (una «alarma» por paso).
// El formato y la clave de cada partida son los de tools/actualizar_twic.py: repetir un boletín no duplica nada.

const ARCHIVO = 'https://theweekinchess.com/twic';
const ZIP = (n) => `https://theweekinchess.com/zips/twic${n}g.zip`;
const UA = 'ChessRival database updater/1.0';
const POR_PASO = 8;                       // fragmentos que se fusionan en cada alarma
const REINTENTO_MS = 30 * 60 * 1000;
const REPASO_MS = 7 * 24 * 3600 * 1000;   // si nadie lo ha despertado en una semana, la consulta de estado lo hace
const MANIFIESTO = 'twic/manifest.json';

// ---------- Boletín ----------

/** El texto del único PGN que contiene el ZIP. */
export async function extraerPgn(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fin = bytes.length - 22;
  while (fin >= 0 && v.getUint32(fin, true) !== 0x06054b50) fin--;
  if (fin < 0) throw new Error('La descarga no es un ZIP válido.');
  const pgns = [];
  for (let i = 0, p = v.getUint32(fin + 16, true); i < v.getUint16(fin + 10, true); i++) {
    const largoNombre = v.getUint16(p + 28, true);
    const nombre = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + largoNombre));
    if (/\.pgn$/i.test(nombre)) pgns.push({ metodo: v.getUint16(p + 10, true), largo: v.getUint32(p + 20, true), local: v.getUint32(p + 42, true) });
    p += 46 + largoNombre + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  if (pgns.length !== 1) throw new Error(`El ZIP debe contener un PGN; contiene ${pgns.length}.`);
  const { metodo, largo, local } = pgns[0];
  const inicio = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
  const datos = bytes.subarray(inicio, inicio + largo);
  if (metodo === 0) return new TextDecoder().decode(datos);
  if (metodo !== 8) throw new Error(`Compresión ZIP no admitida (${metodo}).`);
  return new Response(new Response(datos).body.pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

/** [cabeceras, texto de las jugadas] de cada partida (como «leer_partidas»). */
export function* leerPartidas(pgn) {
  let cabeceras = new Map(), jugadas = [], enComentario = false;
  for (let linea of pgn.split('\n')) {
    linea = linea.replace(/[\r\n]+$/, '');
    if (!enComentario && linea.startsWith('[')) {
      const m = /^\[([\p{L}\p{N}_]+) "(.*)"\]$/u.exec(linea);
      if (m) {
        if (jugadas.length) { yield [cabeceras, jugadas.join(' ')]; cabeceras = new Map(); jugadas = []; }
        cabeceras.set(m[1], m[2].includes('\\') ? m[2].replaceAll('\\"', '"').replaceAll('\\\\', '\\') : m[2]);
        continue;
      }
    }
    if (linea) {
      jugadas.push(linea);
      const abre = linea.lastIndexOf('{'), cierra = linea.lastIndexOf('}');
      if (abre > cierra) enComentario = true;
      else if (cierra >= 0) enComentario = false;
    }
  }
  if (cabeceras.size) yield [cabeceras, jugadas.join(' ')];
}

/** Las jugadas sin comentarios, variantes, números ni signos (como «linea_principal»). */
export function lineaPrincipal(texto) {
  if (texto.includes('{')) texto = texto.replace(/\{[^}]*\}/g, ' ');
  while (texto.includes('(')) {
    const sin = texto.replace(/\([^()]*\)/g, ' ');
    if (sin === texto) break;
    texto = sin;
  }
  const salida = [];
  for (const t of texto.split(/\s+/)) {
    if (!t || '0123456789$*'.includes(t[0])) continue;
    const jugada = t.replace(/[!?]+$/, '');
    if (jugada) salida.push(jugada);
  }
  return salida;
}

const sha256 = async (texto) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))),
  b => b.toString(16).padStart(2, '0')).join('');

export const nombreFragmento = (n) => n.toString(16).padStart(3, '0');

/** Map «fragmento» → { idFide: [entradas] } con las partidas de un boletín. */
export async function repartir(pgn, issue) {
  const fragmentos = new Map();
  for (const [cabeceras, texto] of leerPartidas(pgn)) {
    const jugadas = lineaPrincipal(texto);
    if (!jugadas.length) continue;
    const resultado = cabeceras.get('Result') ?? '*';
    const linea = `${jugadas.join(' ')} ${resultado}`;
    const etiquetas = [...cabeceras].map(([k, v]) => `[${k} "${v.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`);
    const partida = `${etiquetas.join('\n')}\n\n${linea}`;
    const clave = await sha256([cabeceras.get('Date') ?? '', cabeceras.get('WhiteFideId') ?? '',
      cabeceras.get('BlackFideId') ?? '', resultado, linea].join('|'));
    for (const [color, etiqueta] of [['B', 'WhiteFideId'], ['N', 'BlackFideId']]) {
      const fide = cabeceras.get(etiqueta) ?? '';
      if (!/^\d+$/.test(fide)) continue;
      const nombre = nombreFragmento(Number(fide) % 256);
      if (!fragmentos.has(nombre)) fragmentos.set(nombre, {});
      (fragmentos.get(nombre)[fide] ??= []).push({ key: clave, issue, pgn: partida, color });
    }
  }
  return fragmentos;
}

/** Añade a un fragmento las entradas que aún no tiene y devuelve cuántas eran nuevas. */
export function fusionar(datos, entradas, issue) {
  let nuevas = 0;
  const jugadores = (datos.players ??= {});
  for (const [fide, lista] of Object.entries(entradas)) {
    const actuales = (jugadores[fide] ??= []);
    const conocidas = new Set(actuales.map(e => e.key));
    const faltan = lista.filter(e => !conocidas.has(e.key));
    nuevas += faltan.length;
    actuales.push(...faltan);
    actuales.sort((a, b) => (a.issue ?? 0) - (b.issue ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  datos.ultimaEdicion = Math.max(issue, datos.ultimaEdicion ?? 0);
  return nuevas;
}

async function descargar(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`TWIC respondió ${r.status} en ${url}`);
  return r;
}

export async function ultimoBoletin() {
  const html = await (await descargar(ARCHIVO)).text();
  let numeros = [...html.matchAll(/\/zips\/twic(\d+)g\.zip/gi)].map(m => Number(m[1]));
  if (!numeros.length) numeros = [...html.matchAll(/twic(\d+).*?PGN/gi)].map(m => Number(m[1]));
  if (!numeros.length) throw new Error('No se pudo identificar el último boletín en el archivo de TWIC.');
  return Math.max(...numeros);
}

// ---------- Durable Object ----------

export class ActualizadorTwic {
  constructor(ctx, env) { this.almacen = ctx.storage; this.r2 = env.CHESSRIVAL_BASES; }

  async fetch(request) {
    const estado = await this.estado();
    const pedida = new URL(request.url).pathname === '/comprobar';
    const atrasado = !estado.comprobado || Date.now() - Date.parse(estado.comprobado) > REPASO_MS;
    if ((pedida || atrasado) && await this.almacen.getAlarm() === null) {
      if (pedida) await this.guardar({ ...estado, intentos: 0 });
      await this.almacen.setAlarm(Date.now());
    }
    const { fase, boletin, pendientes, comprobado, resultado, verificacion, error } = estado;
    return Response.json({ fase, boletin, pendientes: pendientes.length, comprobado, resultado, verificacion, error });
  }

  async estado() { return (await this.almacen.get('estado')) ?? { fase: 'reposo', pendientes: [], intentos: 0 }; }
  guardar(estado) { return this.almacen.put('estado', estado); }

  async alarm() {
    const estado = await this.estado();
    try {
      if (estado.fase === 'fusionando') await this.fusionarPaso(estado);
      else await this.preparar(estado);
    } catch (ex) {
      const actual = await this.estado();
      const intentos = (actual.intentos ?? 0) + 1;
      console.error('TWIC:', ex.message);
      await this.guardar({ ...actual, intentos, comprobado: new Date().toISOString(), error: ex.message });
      if (intentos < 5) await this.almacen.setAlarm(Date.now() + REINTENTO_MS);
    }
  }

  async manifiesto() {
    const objeto = await this.r2.get(MANIFIESTO);
    if (!objeto) throw new Error('Falta twic/manifest.json en R2.');
    return objeto.json();
  }

  /** Mira si hay un boletín nuevo y, si lo hay, lo descarga y lo deja repartido para fusionarlo. */
  async preparar(estado) {
    const { ultimaEdicion } = await this.manifiesto();
    // La primera vez repasa sin escribir el último boletín ya publicado: no debe salir ninguna partida nueva.
    const simulacro = !estado.verificacion;
    const ultimo = await ultimoBoletin();
    const comprobado = new Date().toISOString();
    if (!simulacro && ultimo <= ultimaEdicion) {
      await this.guardar({ ...estado, fase: 'reposo', pendientes: [], intentos: 0, error: undefined, comprobado,
        resultado: estado.resultado?.boletin === ultimaEdicion ? estado.resultado : { boletin: ultimaEdicion, alDia: true } });
      return;
    }
    const boletin = simulacro ? ultimaEdicion : ultimaEdicion + 1;
    const zip = new Uint8Array(await (await descargar(ZIP(boletin))).arrayBuffer());
    const fragmentos = await repartir(await extraerPgn(zip), boletin);
    if (!fragmentos.size) throw new Error(`TWIC ${boletin}: no se encontraron partidas.`);
    for (const [nombre, entradas] of fragmentos) await this.almacen.put(`p:${nombre}`, JSON.stringify(entradas));
    await this.guardar({ ...estado, fase: 'fusionando', boletin, simulacro, pendientes: [...fragmentos.keys()].sort(),
      entradas: 0, nuevas: 0, comprobado, error: undefined });
    await this.almacen.setAlarm(Date.now());
  }

  async fusionarPaso(estado) {
    const { boletin, simulacro } = estado;
    for (const nombre of estado.pendientes.slice(0, POR_PASO)) {
      const guardado = await this.almacen.get(`p:${nombre}`);
      if (!guardado) throw new Error(`TWIC ${boletin}: falta el fragmento preparado ${nombre}.`);
      const entradas = JSON.parse(guardado);
      const clave = `twic/fide/${nombre}.json.gz`;
      const objeto = await this.r2.get(clave);
      // Si el fragmento existe pero no se puede leer, falla aquí y no se sobrescribe.
      const datos = objeto ? await new Response(objeto.body.pipeThrough(new DecompressionStream('gzip'))).json() : { players: {} };
      const nuevas = fusionar(datos, entradas, boletin);
      if (!simulacro && nuevas) {
        const comprimido = await new Response(new Response(JSON.stringify(datos)).body.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        await this.r2.put(clave, comprimido, { httpMetadata: { contentType: 'application/gzip' } });
      }
      estado = { ...estado, pendientes: estado.pendientes.slice(1), intentos: 0, error: undefined,
        entradas: estado.entradas + Object.values(entradas).reduce((s, l) => s + l.length, 0), nuevas: estado.nuevas + nuevas };
      await this.guardar(estado);
      await this.almacen.delete(`p:${nombre}`);
    }
    if (estado.pendientes.length) { await this.almacen.setAlarm(Date.now()); return; }

    const resumen = { boletin, entradas: estado.entradas, nuevas: estado.nuevas, terminado: new Date().toISOString() };
    if (simulacro) {
      if (estado.nuevas) {   // la clave no coincide con la del programa original: mejor no escribir nada
        await this.guardar({ ...estado, fase: 'reposo', error: `Verificación fallida: ${estado.nuevas} de ${estado.entradas} partidas del boletín ${boletin} no coinciden. No se ha escrito nada.` });
        return;
      }
      await this.guardar({ ...estado, fase: 'reposo', verificacion: resumen });
    } else {
      const manifiesto = await this.manifiesto();
      const boletines = [...new Set([...(manifiesto.boletines ?? []), boletin])].sort((a, b) => a - b);
      // El manifiesto se publica el último, cuando ya están todos los fragmentos.
      await this.r2.put(MANIFIESTO, JSON.stringify({ ...manifiesto, ultimaEdicion: boletin, boletines }),
        { httpMetadata: { contentType: 'application/json' } });
      await this.guardar({ ...estado, fase: 'reposo', resultado: resumen });
    }
    await this.almacen.setAlarm(Date.now());   // puede haber más boletines pendientes
  }
}
