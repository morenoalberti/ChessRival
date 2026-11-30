// Cuadro «Analizar» (AnalizarDialog.xaml): Stockfish analiza las partidas más recientes del jugador. Primero se elige cuántas
// (con el tiempo estimado) y luego se ve el progreso, con opción de cancelar. Al terminar, el cuadro se cierra solo.
import { contenidoBoton } from './iconos.js';
import { leerAjuste, guardarAjuste } from './db.js';
import { claveJugador, listarPartidas, partidasAnalizadas, guardarAnalisis } from './db-partidas.js';
import { MotorUci, NOMBRE_MOTOR, PARALELO, ES_TELEFONO } from './motor.js';
import { analizarPartida } from './analizador.js';
import { nombreConTitulo } from './nombre-jugador.js';

const OPCIONES = [30, 50, 75, 100, 150, 200, 300, 500, 1000];
// En un teléfono (no en tabletas) el motor es lento: solo se analizan las partidas más recientes.
const RECIENTES_TELEFONO = 10;
const AVISO_TELEFONO = 'En el móvil solo se analizan las 10 partidas más recientes.';
/** Las cantidades que se pueden elegir según las partidas pendientes; en el teléfono sale elegida la mayor. */
function opcionesCantidad(pendientes) {
  const valores = [...(ES_TELEFONO ? [5] : OPCIONES).filter(n => n < pendientes), pendientes];
  return valores.map(n => `<option value="${n}"${ES_TELEFONO && n === pendientes ? ' selected' : ''}>${n === pendientes ? `Todas (${n})` : `${n} partidas`}</option>`).join('');
}
/** De la más reciente a la más antigua (las que no tienen fecha, al final). */
const masRecientes = (partidas) => {
  const fecha = (p) => (!p.fecha || p.fecha.startsWith('????') ? '' : p.fecha.replace(/\?/g, '0'));
  return partidas.slice().sort((a, b) => fecha(b).localeCompare(fecha(a)) || b.id - a.id);
};
const PROFUNDIDADES = [12, 14, 16, 18, 20, 22, 24];
const RECOMENDADA = 18;       // con menos, el motor pasa por alto errores tácticos y las debilidades que salen no son fiables
const SEGUNDOS_INICIAL = 45 / PARALELO;       // por partida, si todavía no hay ninguna medida (con la última medida se afina el cálculo)

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const duracion = (s) => {
  if (s < 60) return 'menos de 1 min';
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};

/** Impide que el móvil apague la pantalla (y detenga el motor) mientras analiza. Devuelve cómo soltarla. */
function mantenerPantalla() {
  let bloqueo = null, activo = true;
  const pedir = async () => {
    if (!activo || document.visibilityState !== 'visible') return;
    try {
      bloqueo = await navigator.wakeLock?.request('screen');
      if (!activo) await bloqueo?.release();
    } catch { /* sin permiso o batería baja: se analiza igual */ }
  };
  document.addEventListener('visibilitychange', pedir);        // el navegador lo suelta al cambiar de aplicación
  pedir();
  return () => { activo = false; document.removeEventListener('visibilitychange', pedir); bloqueo?.release().catch(() => {}); };
}

/** Devuelve cuántas partidas se han analizado (0 si no se ha analizado ninguna). */
export function abrirAnalizar(jugador, { muestra = null } = {}) {
  return new Promise(async (resolver) => {
    const previo = document.activeElement;
    let pendientes = [], segundosPorPartida = SEGUNDOS_INICIAL, profMedida = RECOMENDADA;
    let enCurso = false, analizadas = 0;
    const ab = new AbortController();

    const velo = document.createElement('div');
    velo.className = 'velo';
    velo.innerHTML = `
      <div class="dialogo dialogo-analizar" role="dialog" aria-modal="true" aria-label="Analizando partidas de ${esc(nombreConTitulo(jugador))}">
        <div class="dialogo-cab"><img src="assets/icon.png" alt=""><span>Analizando partidas de ${esc(nombreConTitulo(jugador))}</span></div>
        <div class="importar-cuerpo">
          <p class="importar-intro" data-descripcion>Preparando…</p>
          <div class="analizar-seleccion" data-seleccion hidden>
            <div class="suave" data-pendientes></div>
            ${ES_TELEFONO ? `<div class="suave"><b>${AVISO_TELEFONO}</b></div>` : ''}
            <div class="analizar-controles">
              <label>Partidas a analizar:</label><select data-cantidad></select>
              <label>Profundidad del motor:</label><select data-profundidad title="Cuántas jugadas por delante mira Stockfish. Más profundidad es más preciso, pero tarda mucho más."></select>
              <div class="analizar-tiempo" data-tiempo></div>
            </div>
            <label class="estudio-check"><input type="checkbox" data-revisar checked> Actualizar análisis anteriores para el estudio</label>
            <p class="suave"><b>Cuantas más partidas analices, más ejercicios de entrenamiento se podrán generar:</b> de cada partida pueden salir varios, uno por cada error grave confirmado.</p>
          </div>
          <div class="analizar-barra" data-barra hidden><i data-relleno></i></div>
          <p class="analizar-estado" data-estado></p>
          <div class="importar-botones">
            <button type="button" class="btn btn-primario" data-iniciar hidden></button>
            <button type="button" class="btn btn-secundario" data-principal></button>
          </div>
        </div>
      </div>`;
    const $ = (s) => velo.querySelector(s);
    $('[data-iniciar]').innerHTML = contenidoBoton('barras', 'Analizar');
    $('[data-principal]').innerHTML = contenidoBoton('equis', 'Cancelar');

    const cerrar = () => {
      document.removeEventListener('keydown', teclas, true);
      velo.classList.add('saliendo');
      setTimeout(() => { velo.remove(); previo?.focus?.(); }, 160);
      resolver(analizadas);
    };
    const pulsarPrincipal = () => {
      if (enCurso) { $('[data-principal]').disabled = true; $('[data-estado]').textContent = 'Cancelando…'; ab.abort(); } else cerrar();
    };
    const teclas = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pulsarPrincipal(); } };
    $('[data-principal]').addEventListener('click', pulsarPrincipal);
    document.addEventListener('keydown', teclas, true);
    document.body.appendChild(velo);

    const terminar = () => { enCurso = false; $('[data-principal]').disabled = false; $('[data-principal]').innerHTML = contenidoBoton('equis', 'Cerrar'); $('[data-iniciar]').hidden = true; };
    const cantidad = () => Number($('[data-cantidad]').value) || 0;
    const profundidad = () => Number($('[data-profundidad]').value) || RECOMENDADA;
    const texto = () => `Stockfish revisa las partidas de la muestra seleccionada (profundidad ${profundidad()}) y confirma las posiciones críticas con mayor profundidad.`;
    const actualizarTiempo = () => {
      if (!cantidad()) return;
      const porPartida = segundosPorPartida * Math.pow(1.6, profundidad() - profMedida);      // cada nivel más cuesta, más o menos, un 60 % más
      $('[data-tiempo]').textContent = `≈ ${duracion(cantidad() * porPartida)}`;
    };

    // ---- 1. Elegir cuántas partidas ----
    const sinPartidas = () => {
      $('[data-descripcion]').textContent = 'Este jugador todavía no tiene partidas importadas.';
      $('[data-estado]').textContent = 'Importa partidas o cambia los filtros de la muestra.';
      terminar();
    };
    // Sin partidas no hace falta leer nada.
    if (muestra && !muestra.length) { sinPartidas(); return; }
    // Algunos móviles dejan sin respuesta la base del navegador: que no se quede en «Preparando…» sin explicación.
    const espera = setTimeout(() => { $('[data-estado]').textContent = 'El navegador está tardando en leer los datos. Cierra las demás pestañas de ChessRival y recarga esta página.'; }, 8000);
    try {
      const clave = claveJugador(jugador);
      const partidas = muestra ?? await listarPartidas(clave);
      const hechas = await partidasAnalizadas(clave, { estudio: true });
      const todasHechas = await partidasAnalizadas(clave);
      const terminadas = masRecientes(partidas.filter(p => p.puntos !== null && (muestra || p.ritmo === 1)));
      // En el teléfono, las ya analizadas cuentan dentro de las recientes: no se sigue con las antiguas.
      const elegibles = ES_TELEFONO ? terminadas.slice(0, RECIENTES_TELEFONO) : terminadas;
      const actualizarPendientes = () => {
        const omitir = $('[data-revisar]').checked ? hechas : todasHechas;
        pendientes = elegibles.filter(p => !omitir.has(p.id));
        $('[data-cantidad]').innerHTML = opcionesCantidad(pendientes.length);
        $('[data-pendientes]').textContent = `Hay ${pendientes.length} ${pendientes.length === 1 ? 'partida pendiente' : 'partidas pendientes'} en la muestra seleccionada.`;
        $('[data-iniciar]').disabled = !pendientes.length;
        actualizarTiempo();
      };
      pendientes = elegibles.filter(p => !hechas.has(p.id));

      if (!partidas.length) { sinPartidas(); return; }
      if (!pendientes.length) {
        $('[data-descripcion]').textContent = 'No queda nada por analizar.';
        $('[data-estado]').textContent = ES_TELEFONO ? AVISO_TELEFONO : 'Las partidas terminadas de esta muestra ya tienen el análisis del estudio actualizado.';
        terminar();
        return;
      }
      const medido = parseFloat(await leerAjuste('analisis_seg_partida', ''));
      if (medido > 0) segundosPorPartida = medido;
      const pm = parseInt(await leerAjuste('analisis_seg_prof', ''), 10);
      if (pm > 0) profMedida = pm;
      const guardada = parseInt(await leerAjuste('analisis_profundidad', ''), 10);

      $('[data-profundidad]').innerHTML = PROFUNDIDADES.map(n => `<option value="${n}" ${n === (PROFUNDIDADES.includes(guardada) ? guardada : RECOMENDADA) ? 'selected' : ''}>${n === RECOMENDADA ? `${n} (recomendada)` : n === 12 ? `${n} (rápida, menos fiable)` : n}</option>`).join('');
      $('[data-cantidad]').innerHTML = opcionesCantidad(pendientes.length);
      $('[data-descripcion]').textContent = texto();
      $('[data-estado]').textContent = '';
      $('[data-pendientes]').textContent = `Hay ${pendientes.length} ${pendientes.length === 1 ? 'partida pendiente' : 'partidas pendientes'} de analizar.`;
      $('[data-seleccion]').hidden = false;
      $('[data-iniciar]').hidden = false;
      actualizarTiempo();
      $('[data-revisar]').addEventListener('change', actualizarPendientes);
      $('[data-cantidad]').addEventListener('change', actualizarTiempo);
      $('[data-profundidad]').addEventListener('change', async () => {
        $('[data-descripcion]').textContent = texto();
        actualizarTiempo();
        try { await guardarAjuste('analisis_profundidad', String(profundidad())); } catch { /* se usará la recomendada */ }
      });
      $('[data-iniciar]').focus();
    } catch (ex) { $('[data-estado]').textContent = ex.message; terminar(); return; }
    finally { clearTimeout(espera); }

    // ---- 2. Analizar ----
    $('[data-iniciar]').addEventListener('click', async () => {
      const total = cantidad(), prof = profundidad();
      if (!total) return;
      $('[data-seleccion]').hidden = true;
      $('[data-iniciar]').hidden = true;
      enCurso = true;
      const lista = pendientes.slice(0, total);
      $('[data-descripcion]').textContent = `Stockfish analiza ${lista.length} ${lista.length === 1 ? 'partida' : 'partidas'} para descubrir los puntos fuertes y debilidades de su juego con profundidad ${prof}.`;
      $('[data-barra]').hidden = false;
      $('[data-estado]').textContent = `Arrancando ${NOMBRE_MOTOR}…`;

      const pulseDone=window.pulseOperation?.('analizar_partidas')||(()=>{});
      const motores = [];
      const soltarPantalla = mantenerPantalla();
      try {
        const n = Math.min(PARALELO, lista.length);
        $('[data-estado]').textContent = `Arrancando ${NOMBRE_MOTOR}${n > 1 ? ` (${n} copias en paralelo)` : ''}…`;
        for (let k = 0; k < n; k++) { const m = await MotorUci.iniciar(); m.nombre = NOMBRE_MOTOR; motores.push(m); }
        const inicio = performance.now();
        const clave = claveJugador(jugador);
        let siguiente = 0, hechas = 0;
        // Cada copia del motor va cogiendo la siguiente partida pendiente: así se aprovechan varios núcleos.
        await Promise.all(motores.map(async (motor) => {
          while (siguiente < lista.length) {
            if (ab.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
            const partida = lista[siguiente++];
            $('[data-estado]').textContent = `Partida ${Math.min(hechas + 1, lista.length)} de ${lista.length} · contra ${partida.rivalConTitulo}`;
            const analisis = await analizarPartida(motor, partida, prof, ab.signal, { confirmarCriticas: true });
            if (analisis) { await guardarAnalisis(clave, analisis); analizadas++; }
            hechas++;
            $('[data-relleno]').style.width = `${hechas / lista.length * 100}%`;
          }
        }));
        // Lo que ha tardado de verdad se recuerda para afinar el tiempo estimado la próxima vez.
        const seg = (performance.now() - inicio) / 1000;
        if (analizadas >= 3) { await guardarAjuste('analisis_seg_partida', (seg / analizadas).toFixed(1)); await guardarAjuste('analisis_seg_prof', String(prof)); }
        $('[data-estado]').textContent = `Listo: ${analizadas} partidas analizadas en ${Math.floor(seg / 60)}:${String(Math.round(seg % 60)).padStart(2, '0')}.`;
        pulseDone(analizadas>0?'ok':'sin_resultados');
        terminar();
        setTimeout(cerrar, 900);
      } catch (ex) {
        if (ex?.name === 'AbortError') { pulseDone('cancelado'); $('[data-estado]').textContent = 'Análisis cancelado. Lo que ya estaba analizado se ha guardado.'; terminar(); setTimeout(cerrar, 1100); }
        else { pulseDone('error'); $('[data-estado]').textContent = ex.message; terminar(); }
      } finally { motores.forEach(m => m.cerrar()); soltarPantalla(); }
    });
  });
}
