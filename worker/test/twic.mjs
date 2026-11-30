// Actualización de boletines TWIC: lectura del ZIP y del PGN, y el recorrido completo con R2 y TWIC simulados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, gunzipSync, gzipSync } from 'node:zlib';
import { ActualizadorTwic, extraerPgn, fusionar, lineaPrincipal, repartir } from '../src/twic.js';

const partida = (blancas, idB, negras, idN, jugadas) => `[Event "Prueba"]
[Date "2026.11.01"]
[White "${blancas}"]
[Black "${negras}"]
[Result "1-0"]
[WhiteFideId "${idB}"]
[BlackFideId "${idN}"]

${jugadas} 1-0
`;
const PGN_1 = partida('Uno', 257, 'Dos', 2, '1. e4 e5 {un comentario\n[no es cabecera]} 2. Nf3! (2. d4 (2. c3) exd4) Nc6 $1');
const PGN_2 = partida('Tres', 513, 'Cuatro', '', '1. d4 d5');

function zip(nombre, texto) {
  const datos = deflateRawSync(Buffer.from(texto)), n = Buffer.from(nombre);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(datos.length, 18); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(datos.length, 20); central.writeUInt16LE(n.length, 28);
  const fin = Buffer.alloc(22); fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(1, 10); fin.writeUInt32LE(30 + n.length + datos.length, 16);
  return new Uint8Array(Buffer.concat([local, n, datos, central, n, fin]));
}

test('El ZIP del boletín se descomprime', async () => {
  assert.equal(await extraerPgn(zip('twic1.pgn', PGN_1)), PGN_1);
  await assert.rejects(extraerPgn(new Uint8Array(40)), /ZIP/);
});

test('Se guarda la línea principal y cada jugador con ID FIDE recibe la partida', async () => {
  assert.deepEqual(lineaPrincipal('1. e4 {x (y)} e5?! (1... c5 (1... c6)) 2. Nf3 $14 *'), ['e4', 'e5', 'Nf3']);
  const f = await repartir(PGN_1 + PGN_2, 7);
  assert.deepEqual([...f.keys()].sort(), ['001', '002']);       // 257 y 513 → 001; 2 → 002
  assert.deepEqual(Object.keys(f.get('001')).sort(), ['257', '513']);
  assert.match(f.get('001')['257'][0].pgn, /\n\ne4 e5 Nf3 Nc6 1-0$/);
  assert.equal(f.get('002')['2'][0].color, 'N');
});

test('Fusionar dos veces no duplica', async () => {
  const entradas = (await repartir(PGN_1, 7)).get('001'), datos = { players: {} };
  assert.equal(fusionar(datos, entradas, 7), 1);
  assert.equal(fusionar(datos, entradas, 7), 0);
  assert.equal(datos.players['257'].length, 1);
});

/** R2 y almacén del Durable Object en memoria. */
async function escenario(boletinesPublicados, claveCambiada = false) {
  const r2 = new Map(), kv = new Map();
  let alarma = null, escrituras = 0;
  const base = await repartir(PGN_1, 10);
  for (const [nombre, entradas] of base) {
    const datos = { players: {} };
    fusionar(datos, entradas, 10);
    if (claveCambiada) for (const l of Object.values(datos.players)) for (const e of l) e.key = 'otra';
    r2.set(`twic/fide/${nombre}.json.gz`, gzipSync(JSON.stringify(datos)));
  }
  r2.set('twic/manifest.json', Buffer.from(JSON.stringify({ ultimaEdicion: 10, boletines: [10], fragmentos: 256 })));
  const env = { CHESSRIVAL_BASES: {
    get: async (k) => r2.has(k) ? { body: new Response(r2.get(k)).body, json: async () => JSON.parse(r2.get(k)) } : null,
    put: async (k, v) => { escrituras++; r2.set(k, Buffer.from(v)); }
  } };
  const storage = {
    get: async (k) => structuredClone(kv.get(k)), put: async (k, v) => void kv.set(k, structuredClone(v)), delete: async (k) => kv.delete(k),
    getAlarm: async () => alarma, setAlarm: async (t) => { alarma = t; }
  };
  globalThis.fetch = async (url) => {
    const n = Number(/twic(\d+)g\.zip/.exec(url)?.[1]);
    if (!n) return new Response(boletinesPublicados.map(b => `<a href="/zips/twic${b}g.zip">`).join(''));
    return new Response(zip(`twic${n}.pgn`, n === 10 ? PGN_1 : PGN_2));
  };
  const objeto = new ActualizadorTwic({ storage }, env);
  const consultar = async (ruta = '/estado') => (await objeto.fetch(new Request(`https://twic${ruta}`))).json();
  const trabajar = async () => { for (let i = 0; alarma !== null && i < 50; i++) { alarma = null; await objeto.alarm(); } };
  return { r2, consultar, trabajar, escrituras: () => escrituras };
}

test('Verifica sin escribir y después añade los boletines nuevos', async () => {
  const original = globalThis.fetch;
  try {
    const e = await escenario([10, 11]);
    await e.consultar('/comprobar');
    await e.trabajar();
    const estado = await e.consultar('/comprobar');
    assert.equal(estado.verificacion.boletin, 10);
    assert.equal(estado.verificacion.nuevas, 0);
    assert.deepEqual(estado.resultado.boletin, 11);
    assert.equal(estado.resultado.nuevas, 1);
    assert.equal(estado.error, undefined);
    assert.deepEqual(JSON.parse(e.r2.get('twic/manifest.json')).boletines, [10, 11]);
    assert.ok(JSON.parse(gunzipSync(e.r2.get('twic/fide/001.json.gz'))).players['513']);
    const antes = e.escrituras();
    await e.trabajar();
    assert.equal(e.escrituras(), antes);                        // ya está al día
  } finally { globalThis.fetch = original; }
});

test('Si las claves no coinciden, no escribe nada', async () => {
  const original = globalThis.fetch;
  try {
    const e = await escenario([10, 11], true);
    await e.consultar('/comprobar');
    await e.trabajar();
    assert.match((await e.consultar()).error, /Verificación fallida/);
    assert.equal(e.escrituras(), 0);
  } finally { globalThis.fetch = original; }
});
