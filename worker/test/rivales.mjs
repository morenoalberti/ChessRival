import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker, { leerRondaInfo64, leerRondaChessResults } from '../src/index.js';
import { crearTrf, situacion, probabilidadesAusencia, simularRivales, motorBbp } from '../../js/emparejamientos.js';
import crearBbp from '../../js/vendor/bbp/bbp.js';

const fila = (...celdas) => `<tr>${celdas.map(c => `<td>${c}</td>`).join('')}</tr>`;
const partida = (b, n, res) => fila(1, 'Blancas', b, '0.0', 1800, 'ESP', res, 'Negras', n, '0.0', 1700, 'ESP');
const libre = (n, marca) => fila(2, 'Libre', n, '0.0', 1600, 'ESP', marca, '');
const pagina = (...filas) => `<table id="pairing-table">${filas.join('')}</table>`;

const jugadores = Array.from({ length: 8 }, (_, i) => ({ n: i + 1, name: `Jugador ${i + 1}`, rating: 2100 - i * 50, federation: 'ESP', fideId: '' }));
const torneo = () => ({
  totalRondas: 3, jugadores,
  rondas: [
    { numero: 1, partidas: [[5, 1], [2, 6], [7, 3], [4, 8]].map(([blancas, negras], i) => ({ blancas, negras, resultado: i % 2 ? ['1', '0'] : ['0', '1'] })), libres: [] },
    { numero: 2, partidas: [], libres: [] }, { numero: 3, partidas: [], libres: [] }
  ]
});

await test('Rondas de Info64: lee resultados, partidas pendientes y descansos', () => {
  const r = leerRondaInfo64(pagina(partida(23, 1, '½-½'), partida(2, 24, '1-0'), partida(3, 25, ''), libre(42, '+'), libre(4, '0')));
  assert.deepEqual(r.partidas.map(p => p.resultado), [['=', '='], ['1', '0'], null]);
  assert.deepEqual(r.libres, [{ n: 42, marca: 'U' }, { n: 4, marca: 'Z' }]);
});

await test('La ruta de rondas solo admite torneos de Info64 y Chess-Results', async () => {
  for (const url of ['https://info64.org.ejemplo.test/t', 'https://falsochess-results.com/tnr1.aspx']) {
    const r = await worker.fetch(new Request('https://x.test/api/torneo/rondas?url=' + encodeURIComponent(url)), {});
    assert.equal(r.status, 400);
  }
});

await test('Rondas de Chess-Results: cabecera mixta, byes, ausentes y página de otra ronda', () => {
  const html = `<h3>Round 2 on 2026/11/30</h3><table class="CRs1"><tr><th>Bo.</th><th>No.</th><th></th><td>White</td><th>Rtg</th><th>Pts.</th><th>Result</th><th>Pts.</th><th></th><td>Black</td><th>Rtg</th><th>No.</th></tr>
    ${fila(1, 2, '', 'A', 1800, 0, '1 - 0', 0, '', 'B', 1700, 23)}${fila(2, 4, '', 'C', 1700, 0, '', 0, '', 'D', 1600, 5)}${fila(3, 6, '', 'E', 0, 0, '- - +', 0, '', 'F', 0, 7)}
    ${fila(4, 59, '', 'G', 0, 0, '1', '', '', 'bye', '&nbsp;', '')}${fila(5, 1, '', 'H', 0, 0, '&frac12;', '', '', 'not paired', '&nbsp;', '')}${fila(6, 8, '', 'I', 0, 0, '0', '', '', 'not paired', '&nbsp;', '')}</table>`;
  const r = leerRondaChessResults(html, 2);
  assert.deepEqual(r.partidas.map(p => [p.blancas, p.negras, p.resultado]), [[2, 23, ['1', '0']], [4, 5, null], [6, 7, ['-', '+']]]);
  assert.deepEqual(r.libres, [{ n: 59, marca: 'U' }, { n: 1, marca: 'H' }, { n: 8, marca: 'Z' }]);
  assert.deepEqual(leerRondaChessResults(html, 3), { partidas: [], libres: [] });
});

await test('El color inicial sale del primero del ranking que jugó la primera ronda', () => {
  const datos = torneo();
  datos.rondas[0].partidas = [{ blancas: 2, negras: 6, resultado: ['1', '0'] }];
  assert.match(crearTrf(datos, new Set()), /XXC white1/);
});

await test('Rival publicado, ronda por simular, ausencia y torneo terminado', () => {
  const datos = torneo();
  assert.deepEqual(situacion(datos, 1), { tipo: 'simular', ronda: 2, pendientes: false });
  datos.rondas[1].libres.push({ n: 1, marca: 'Z' });
  assert.equal(situacion(datos, 1).tipo, 'ausente');
  assert.equal(probabilidadesAusencia(datos, 2).get(1), 1);
  datos.rondas[0].partidas[0].resultado = null;
  assert.deepEqual(situacion(datos, 1), { tipo: 'publicado', ronda: 1, rival: 5, blancas: false });
  assert.equal(situacion({ ...torneo(), totalRondas: 1 }, 1).tipo, 'terminado');
});

await test('El TRF lleva rondas, puntos y ausentes', () => {
  const trf = crearTrf(torneo(), new Set([8]));
  assert.match(trf, /XXR 3\rXXC black1\r/);
  assert.match(trf.split('\r').find(l => l.startsWith('001    8')), /0004 [wb] [01=]|   4 b 0.*0000 - Z$/);
});

await test('bbpPairings sortea la ronda siguiente sin repetir rivales', async () => {
  const wasmBinary = await readFile(new URL('../../js/vendor/bbp/bbp.wasm', import.meta.url));
  const emparejar = motorBbp(crearBbp, { wasmBinary });
  const datos = torneo();
  const parejas = await emparejar(crearTrf(datos, new Set()));
  assert.equal(parejas.length, 4);
  const jugadas = new Set(datos.rondas[0].partidas.map(p => [p.blancas, p.negras].sort().join('-')));
  assert.ok(parejas.every(p => !jugadas.has([...p].sort().join('-'))));
  const r = await simularRivales(datos, 1, emparejar, { maximo: 40 });
  assert.equal(r.sorteos, 40);
  assert.ok(r.rivales.length >= 1 && r.rivales.length <= 3);
  assert.ok(r.rivales.every(x => x.rival !== 1 && x.rival !== 5));
});
