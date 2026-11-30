// Posibles rivales en un torneo suizo: prepara el fichero TRF para bbpPairings y simula lo que aún no se sabe
// (quién faltará y los resultados pendientes). Sin acceso a la página: se usa en un Web Worker y en las pruebas.

const PUNTOS = { '1': 1, '+': 1, U: 1, F: 1, '=': 0.5, H: 0.5 };

/** Rondas ya sorteadas, seguidas desde la primera. */
export function rondasSorteadas(datos) {
  const salida = [];
  for (const r of datos.rondas) { if (r.numero !== salida.length + 1 || !r.partidas.length) break; salida.push(r); }
  return salida;
}

/** Qué se puede decir al jugador «yo»: rival ya publicado, ronda que hay que simular, ausencia o torneo acabado. */
export function situacion(datos, yo) {
  const sorteadas = rondasSorteadas(datos);
  const ultima = sorteadas.at(-1);
  const mia = ultima?.partidas.find(p => p.blancas === yo || p.negras === yo);
  if (mia && !mia.resultado) {
    const blancas = mia.blancas === yo;
    return { tipo: 'publicado', ronda: ultima.numero, rival: blancas ? mia.negras : mia.blancas, blancas };
  }
  const ronda = sorteadas.length + 1;
  if (ronda > datos.totalRondas) return { tipo: 'terminado' };
  if (datos.rondas[ronda - 1]?.libres.some(l => l.n === yo)) return { tipo: 'ausente', ronda };
  const pendientes = sorteadas.some(r => r.partidas.some(p => !p.resultado));
  return { tipo: 'simular', ronda, pendientes };
}

/** Probabilidad (supuesta) de que cada jugador falte en la ronda que se va a sortear. */
export function probabilidadesAusencia(datos, yo) {
  const sorteadas = rondasSorteadas(datos);
  const anunciados = new Set(datos.rondas[sorteadas.length]?.libres.map(l => l.n));
  const jugaron = new Set(sorteadas.flatMap(r => r.partidas.flatMap(p => [p.blancas, p.negras])));
  const faltaron = new Set(sorteadas.at(-1)?.libres.filter(l => l.marca === 'Z').map(l => l.n));
  return new Map(datos.jugadores.map(({ n }) => [n,
    n === yo ? 0 : anunciados.has(n) ? 1 : sorteadas.length && !jugaron.has(n) ? 0.95 : faltaron.has(n) ? 0.2 : 0.04]));
}

/** Resultado al azar según la diferencia de Elo, con tablas más probables entre jugadores igualados. */
export function resultadoSimulado(eloBlancas, eloNegras, azar) {
  const esperado = 1 / (1 + 10 ** (((eloNegras || 1500) - (eloBlancas || 1500)) / 400));
  const tablas = 0.5 * Math.min(esperado, 1 - esperado);
  const x = azar();
  if (x < esperado - tablas / 2) return ['1', '0'];
  return x < esperado + tablas / 2 ? ['=', '='] : ['0', '1'];
}

/** El color inicial del sorteo: el que tuvo en la primera ronda el primero del ranking que jugó. */
function colorInicial(primera) {
  if (!primera) return 'white1';
  const menor = primera.partidas.flatMap(p => [{ n: p.blancas, blancas: true }, { n: p.negras, blancas: false }])
    .sort((a, b) => a.n - b.n)[0];
  return menor.blancas ? 'white1' : 'black1';
}

/** Fichero TRF con las rondas sorteadas; «ausentes» no entran en el siguiente sorteo. */
export function crearTrf(datos, ausentes, azar = Math.random) {
  const sorteadas = rondasSorteadas(datos);
  const elo = new Map(datos.jugadores.map(j => [j.n, j.rating]));
  const historial = new Map(datos.jugadores.map(j => [j.n, []]));
  for (const r of sorteadas) {
    const fila = new Map();
    for (const p of r.partidas) {
      const [b, n] = p.resultado ?? resultadoSimulado(elo.get(p.blancas), elo.get(p.negras), azar);
      fila.set(p.blancas, [p.negras, 'w', b]); fila.set(p.negras, [p.blancas, 'b', n]);
    }
    for (const l of r.libres) fila.set(l.n, [0, '-', l.marca]);
    for (const [n, h] of historial) h.push(fila.get(n) ?? [0, '-', 'Z']);
  }
  const puntos = new Map([...historial].map(([n, h]) => [n, h.reduce((s, x) => s + (PUNTOS[x[2]] ?? 0), 0)]));
  const puesto = new Map([...puntos.keys()].sort((a, b) => puntos.get(b) - puntos.get(a) || a - b).map((n, i) => [n, i + 1]));
  const lineas = ['012 ChessRival', `XXR ${datos.totalRondas}`, `XXC ${colorInicial(sorteadas[0])}`];
  for (const j of datos.jugadores) {
    const nombre = j.name.normalize('NFD').replace(/[^\x20-\x7E]/g, '').slice(0, 33).padEnd(33);
    let l = `001 ${String(j.n).padStart(4)}      ${nombre} ${String(j.rating || 0).padStart(4)} ${' '.repeat(27)}`
      + `${puntos.get(j.n).toFixed(1).padStart(4)} ${String(puesto.get(j.n)).padStart(4)}`;
    const rondas = ausentes.has(j.n) ? [...historial.get(j.n), [0, '-', 'Z']] : historial.get(j.n);
    for (const [rival, color, resultado] of rondas) l += `  ${rival ? String(rival).padStart(4) : '0000'} ${color} ${resultado}`;
    lineas.push(l);
  }
  return lineas.join('\r') + '\r';
}

/** Generador repetible: con los mismos datos salen los mismos porcentajes. */
export function azarRepetible(semilla = 1) {
  let s = semilla;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

/**
 * Sortea muchas veces la ronda siguiente. «emparejar(trf)» devuelve [[blancas, negras]] o null.
 * Para al llegar a «maximo» sorteos o a «limiteMs».
 */
export async function simularRivales(datos, yo, emparejar, { maximo = 1000, limiteMs = 15000, avance } = {}) {
  const azar = azarRepetible(), ausencia = probabilidadesAusencia(datos, yo);
  const cuenta = new Map(), inicio = Date.now();
  let validos = 0, intentos = 0;
  const resumen = () => ({
    sorteos: validos,
    rivales: [...cuenta].map(([clave, veces]) => {
      const [rival, color] = clave.split(' ');
      return { rival: Number(rival), blancas: color === 'w', probabilidad: veces / validos };
    }).sort((a, b) => b.probabilidad - a.probabilidad).slice(0, 3)
  });
  while (intentos < maximo && (Date.now() - inicio < limiteMs || intentos === 0)) {
    intentos++;
    const ausentes = new Set([...ausencia].filter(([, p]) => p > 0 && azar() < p).map(([n]) => n));
    const parejas = await emparejar(crearTrf(datos, ausentes, azar));
    const mia = parejas?.find(p => p.includes(yo));
    if (mia) {
      validos++;
      const blancas = mia[0] === yo, rival = blancas ? mia[1] : mia[0];
      const clave = `${rival} ${rival && blancas ? 'w' : 'b'}`;
      cuenta.set(clave, (cuenta.get(clave) ?? 0) + 1);
    } else if (intentos >= 20 && !validos) break;     // datos que el motor no admite: no merece la pena insistir
    if (avance && intentos % 50 === 0) avance(resumen());
  }
  if (!validos) throw new Error('No se pudo calcular el emparejamiento con los datos de este torneo.');
  return resumen();
}

/** Envuelve bbpPairings: «crearBbp» es el módulo compilado y «opciones» permite reutilizar el WebAssembly ya preparado. */
export function motorBbp(crearBbp, opciones = {}) {
  return async (trf) => {
    const modulo = await crearBbp({ ...opciones, print: () => {}, printErr: () => {} });
    modulo.FS.writeFile('/t.trf', trf);
    try { modulo.callMain(['--dutch', '/t.trf', '-p', '/p.txt']); } catch (ex) { if (ex?.name !== 'ExitStatus') throw ex; }
    let salida;
    try { salida = modulo.FS.readFile('/p.txt', { encoding: 'utf8' }); } catch { return null; }
    return salida.trim().split(/\r?\n/).slice(1).map(l => l.trim().split(/\s+/).map(Number));
  };
}
