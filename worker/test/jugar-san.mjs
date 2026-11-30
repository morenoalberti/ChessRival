// La reconstrucción rápida de partidas debe dar exactamente lo mismo que chess.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../js/vendor/chess.js';
import { jugarSan } from '../../js/estudio-datos.js';

function comparar(fen, san) {
  const a = new Chess(fen), b = new Chess(fen);
  let esperado = null;
  try { const m = a.move(san); esperado = { san: m.san, uci: m.from + m.to + (m.promotion || ''), pieza: m.piece, captura: m.captured || '' }; }
  catch { /* chess.js la rechaza */ }
  if (!esperado) return assert.throws(() => jugarSan(b, san), undefined, `${fen} ${san}`);
  assert.deepEqual(jugarSan(b, san), esperado, `${fen} ${san}`);
  assert.equal(b.fen(), a.fen(), `${fen} ${san}`);
  assert.equal(b.isCheckmate(), a.isCheckmate());
}

test('Miles de jugadas al azar dan lo mismo que chess.js', () => {
  let semilla = 7;
  const azar = n => (semilla = (semilla * 48271) % 2147483647) % n;
  for (let partida = 0; partida < 60; partida++) {
    const t = new Chess();
    for (let i = 0; i < 160 && !t.isGameOver(); i++) {
      const legales = t.moves();
      const san = legales[azar(legales.length)];
      comparar(t.fen(), san);
      comparar(t.fen(), san.replace(/[+#=x]/g, ''));
      t.move(san);
    }
  }
});

test('Casos difíciles: enroques, al paso, coronación, ambigüedad e ilegales', () => {
  const enroques = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  for (const san of ['O-O', 'O-O-O', '0-0', '0-0-0', 'O-O!?', 'Kg1']) comparar(enroques, san);
  const alPaso = 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3';
  for (const san of ['exf6', 'ef6', 'e6', 'f6', 'exd6']) comparar(alPaso, san);
  const corona = '1n5k/P7/8/8/8/8/8/K7 w - - 0 1';
  for (const san of ['a8=Q', 'a8Q', 'axb8=N', 'a8', 'axb8']) comparar(corona, san);
  const caballos = '4k3/8/8/8/8/2N3N1/8/4K3 w - - 0 1';
  for (const san of ['Ne4', 'Nce4', 'Nge4', 'Nc3e4', 'Nd5', 'Ncd5', 'Qh5', '--', 'basura']) comparar(caballos, san);
});
