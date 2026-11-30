// Ventana principal de ChessRival (equivale a MainWindow.xaml / MainWindow.xaml.cs).
import { LOCALE } from './i18n.js';
import { ponerCargando } from './cargando.js';
import * as db from './db.js';
import { svg, svgTrazo, contenidoBoton, pintarIconosFijos } from './iconos.js';
import { preguntar, informar, elegirJugador, iniciales } from './dialogos.js';
import { urlBandera } from './banderas.js';
import * as fuentes from './fuentes.js';
import { fotoJugador } from './foto-jugador.js';
import * as mega from './mega.js';
import * as libro from './libro.js';
import { instalarFichaFide } from './ficha-fide-emergente.js';
import { abrirRivales } from './rivales-dialogo.js';
import { svgMiniElo, valoresDeHistorial } from './mini-elo.js';
import { nombreConTitulo } from './nombre-jugador.js';
import { ES_TELEFONO } from './motor.js';
import { pintarTableroDecorativo } from './lienzos.js';
import { VERSION_TITULOS_FIDE, cambiosIdentidadFide, normalizarTitulosFide } from './titulos-fide.js';

const LIMITE_TORNEOS = 6;
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const menosMovimiento = matchMedia('(prefers-reduced-motion: reduce)').matches;

const el = {
  urlBox: $('urlBox'), cargarBtn: $('cargarBtn'),
  megaText: $('megaText'), megaBtn: $('megaBtn'), libroText: $('libroText'), libroBtn: $('libroBtn'),
  rango: $('cantidadRango'), cantidad: $('cantidadValor'),
  pestanas: $('filaPestanas'), estado: $('estadoText'), tarjetas: $('tarjetas'),
  redPunto: $('redPunto'), redText: $('redText'), pie: $('pieText'),
  demoAviso: $('avisoDemostracion'), demoTexto: $('textoDemostracion'), demoSalir: $('salirDemostracion')
};

/** Torneo cuya pestaña está abierta; null solo hasta que se elige una. */
let torneoActual = null;
let pestanas = [];          // [{ id, titulo, contador, esJugadores, activa }]
let jugadores = [];         // tarjetas en pantalla, en su orden
let arrastre = null;        // { tipo: 'tarjeta' | 'pestana', ... }
let urlDelPortapapeles = null;
let demostracionEnCurso = false;
let cancelarDemostracion = false;
instalarFichaFide(el.tarjetas, elemento => jugadores.find(j => j.id === Number(elemento.dataset.id)));

// ---------- Animación de reordenación (FLIP): los elementos se deslizan a su nuevo sitio ----------

function animarMovimiento(elementos, mutar) {
  const antes = new Map(elementos.map(e => [e, e.getBoundingClientRect()]));
  mutar();
  if (menosMovimiento) return;
  for (const [e, r] of antes) {
    if (!e.isConnected) continue;
    const d = e.getBoundingClientRect();
    const dx = r.left - d.left, dy = r.top - d.top;
    if (!dx && !dy) continue;
    e.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

// ---------- Pestañas de torneo ----------

const elementosPestana = new Map();   // clave → div

const clavePestana = (p) => p.id;

function crearPestana(p) {
  const d = document.createElement('div');
  d.className = 'pestana';
  d.setAttribute('role', 'tab');
  d.tabIndex = 0;
  d.dataset.clave = clavePestana(p);
  return d;
}

function pintarPestana(d, p) {
  d.classList.toggle('activa', p.activa);
  d.setAttribute('aria-selected', p.activa);
  d.draggable = !p.esJugadores;
  d.title = p.titulo;
  const cerrable = !p.esJugadores;
  d.innerHTML = `<span class="pestana-nombre">${esc(p.titulo)}</span><span class="pestana-contador">${p.contador}</span>`
    + (cerrable ? `<button class="pestana-cerrar" type="button" title="Ocultar las tarjetas de este torneo" aria-label="Cerrar">✕</button>` : '');
}

/** Conserva el orden y deja que las pestañas continúen en la fila siguiente si no caben. */
function colocarPestanas() {
  const deseado = pestanas.map(p => elementosPestana.get(clavePestana(p)));
  [...el.pestanas.children].forEach(h => { if (!deseado.includes(h)) h.remove(); });
  deseado.forEach((h, i) => { if (el.pestanas.children[i] !== h) el.pestanas.insertBefore(h, el.pestanas.children[i] ?? null); });
}

function pintarPestanas() {
  const claves = new Set(pestanas.map(clavePestana));
  for (const [k, d] of elementosPestana) if (!claves.has(k)) { d.remove(); elementosPestana.delete(k); }
  animarMovimiento([...elementosPestana.values()], () => {
    for (const p of pestanas) {
      let d = elementosPestana.get(clavePestana(p));
      if (!d) { d = crearPestana(p); elementosPestana.set(clavePestana(p), d); }
      pintarPestana(d, p);
    }
    colocarPestanas();
  });
}

async function refrescarPestanas(seleccionar = null) {
  const torneos = await db.listarTorneos();

  if (seleccionar !== null && torneos.some(t => t.id === seleccionar)) torneoActual = seleccionar;
  else if (torneos.every(t => t.id !== torneoActual)) {
    // sin pestaña elegida o ya no está: el primer torneo y, si no hay ninguno, «Jugadores»
    torneoActual = (torneos.find(t => t.url !== db.URL_JUGADORES) ?? torneos[0]).id;
  }

  pestanas = torneos.map(t => ({ id: t.id, titulo: t.nombre, url: t.url, demostracion: t.demostracion, contador: t.visibles, esJugadores: t.url === db.URL_JUGADORES, activa: torneoActual === t.id }));
  pintarPestanas();
}

// Solo vale la URL escrita en la caja; sin ella, la ventana la pregunta (no se toma la de la pestaña abierta).
$('rivalesBtn').addEventListener('click', () => {
  abrirRivales(el.urlBox.value.trim(), async (j, url) => {
    // La tarjeta va a la pestaña de ese torneo; si no está cargado, a «Jugadores».
    const clave = fuentes.claveTorneo(url);
    const torneo = pestanas.find(p => fuentes.claveTorneo(p.url) === clave);
    const ok = await db.anadirJugador({
      name: j.name, fideId: j.fideId, federation: j.federation, rating: j.rating
    }, torneo ? torneo.id : await db.torneoJugadoresId());
    if (ok) { await refrescarPestanas(torneoActual); await cargarVista(); }
    return ok;
  });
});

async function abrirPestana(id) {
  if (id === torneoActual) return;
  torneoActual = id;
  try {
    await refrescarPestanas(id);
    await cargarVista();
    await db.guardarTorneoActual(id);
  } catch (ex) { mostrarEstado(ex.message); }
}

async function cerrarPestana(id) {
  const p = pestanas.find(x => x.id === id);
  if (!p) return;
  const ok = await preguntar('Quitar torneo',
    `¿Quitar las ${p.contador} tarjetas de «${p.titulo}»?`,
    { textoSi: 'Quitar', peligro: true });
  if (!ok) return;
  try {
    await db.cerrarTorneo(id);
    await refrescarPestanas();
    await cargarVista();
    await db.guardarTorneoActual(torneoActual);
  } catch (ex) { mostrarEstado(ex.message); }
}

el.pestanas.addEventListener('click', (e) => {
  const d = e.target.closest('.pestana');
  if (!d) return;
  const id = Number(d.dataset.clave);
  if (e.target.closest('.pestana-cerrar')) { e.stopPropagation(); cerrarPestana(id); return; }
  abrirPestana(id);
});
el.pestanas.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('pestana')) { e.preventDefault(); e.target.click(); }
});

// ---------- Tarjetas ----------

const elementosTarjeta = new Map();   // id → div
const miniElo = new Map();            // ID FIDE → últimos valores de su ELO (para la mini-curva de la tarjeta)

function plantillaTarjeta(j) {
  const bandera = urlBandera(j.federation);
  const estado = j.status === 'Listo' ? ['listo', 'Listo'] : j.status === 'Importando' ? ['importando', 'Importando'] : ['', 'Sin partidas'];
  const titulo = nombreConTitulo(j);
  const tituloCompleto = j.rank > 0 ? `${j.rank} · ${titulo}` : titulo;
  const avatar = j.demostracion
    ? `<div class="avatar avatar-demo" style="--demo-x:${(j.demoPortraitIndex % 4) * 33.3333}%;--demo-y:${Math.floor(j.demoPortraitIndex / 4) * 33.3333}%" aria-label="Retrato ficticio"></div>`
    : `<div class="avatar">${j.photo ? `<img src="${esc(j.photo)}" alt="" draggable="false">` : esc(iniciales(j.name))}</div>`;
  return `
    <div class="tarjeta-cab">
      ${avatar}
      <div class="tarjeta-titulo recortar" title="${esc(tituloCompleto)}">${esc(tituloCompleto)}</div>
      <div class="estado-pildora ${estado[0]}"><i></i><span>${estado[1]}</span></div>
    </div>
    <div class="tarjeta-cuerpo">
      <div><div class="etiqueta">ELO</div><div class="elo-celda"><div class="valor elo">${j.rating || ''}</div>${svgMiniElo(miniElo.get(j.fideId))}</div></div>
      <div><div class="etiqueta">Edad</div><div class="valor">${esc(j.age)}</div></div>
      <div><div class="etiqueta">Partidas</div><div class="valor">${j.gamesCount}</div></div>
      <div><div class="id-celda"><div class="etiqueta">ID FIDE</div>${/^[1-9]\d*$/.test(j.fideId || '') ? `<button class="btn-icono copiar-id" type="button" title="Copiar ID FIDE" aria-label="Copiar ID FIDE">${svg('copiar', 13)}</button>` : ''}</div><div class="valor">${esc(j.fideId || '—')}</div></div>
      <div><div class="etiqueta">Federación</div><div class="federacion">${bandera ? `<img src="${bandera}" alt="" draggable="false" onerror="this.remove()">` : ''}<span class="valor">${esc(j.federation)}</span></div></div>
      <div class="fuentes"><div class="etiqueta">Fuentes</div><div class="valor recortar" title="Porcentaje de las partidas de este jugador que hay en cada fuente (una partida en dos fuentes cuenta en las dos).">${esc(j.sources)}</div></div>
      ${/^[1-9]\d*$/.test(j.fideId || '') ? `<button class="btn-icono ver-fide" type="button" data-ver-fide title="Ver la ficha FIDE" aria-label="Ver la ficha FIDE">${svg('ojo', 18)}</button>` : ''}
      <button class="btn-icono borrar" type="button" title="Quitar jugador" aria-label="Quitar jugador">${svg('papelera', 17)}</button>
    </div>`;
}

function crearTarjeta(j) {
  const d = document.createElement('article');
  d.className = 'tarjeta';
  d.draggable = true;
  d.dataset.id = j.id;
  return d;
}

function pintarTarjetas(lista) {
  for (const j of lista) { if (!j.photo && fotos.get(j.fideId)) j.photo = fotos.get(j.fideId); }
  jugadores = lista;
  const ids = new Set(lista.map(j => j.id));
  for (const [id, d] of elementosTarjeta) if (!ids.has(id)) { d.remove(); elementosTarjeta.delete(id); }

  let nuevas = 0;
  animarMovimiento([...elementosTarjeta.values()], () => {
    for (const j of lista) {
      let d = elementosTarjeta.get(j.id);
      if (!d) {
        d = crearTarjeta(j);
        d.classList.add('entra');
        d.style.setProperty('--i', Math.min(nuevas++, 12));
        d.addEventListener('animationend', () => d.classList.remove('entra'), { once: true });
        elementosTarjeta.set(j.id, d);
      }
      d.dataset.demostracion = j.demostracion ? 'true' : 'false';
      d.title = j.demostracion ? 'Pulsa para abrir la ficha (jugador ficticio)' : '';
      d.innerHTML = plantillaTarjeta(j);
    }
    lista.forEach((j, i) => {
      const d = elementosTarjeta.get(j.id);
      if (el.tarjetas.children[i] !== d) el.tarjetas.insertBefore(d, el.tarjetas.children[i] ?? null);
    });
  });
}

/** «esqueletos»: cuántas tarjetas grises animadas se enseñan mientras llegan los datos (así se ve ya la forma de lo que va a salir). */
function htmlEsqueletoTarjetas(n) {
  const una = '<div class="tarjeta-esq" aria-hidden="true"><div class="esq-cab"><i class="esq-avatar"></i><i class="esq-linea larga"></i></div><div class="esq-cuerpo"><i class="esq-linea"></i><i class="esq-linea corta"></i><i class="esq-linea"></i></div></div>';
  return `<div class="esqueleto-tarjetas">${una.repeat(Math.max(1, Math.min(10, n)))}</div>`;
}

function mostrarEstado(texto, cargando = false, esqueletos = 0) {
  el.estado.classList.remove('bienvenida', 'con-esqueleto');
  if (cargando) {
    ponerCargando(el.estado, texto);
    if (esqueletos > 0) { el.estado.classList.add('con-esqueleto'); el.estado.insertAdjacentHTML('beforeend', htmlEsqueletoTarjetas(esqueletos)); }
  } else el.estado.textContent = texto;
  el.estado.classList.remove('oculto');
}
const ocultarEstado = () => { el.estado.classList.add('oculto'); el.estado.classList.remove('bienvenida'); };

/** La primera vez (sin ningún torneo ni jugador): qué es ChessRival, cómo empezar y un ejemplo para probar con un clic. */
function mostrarBienvenida() {
  el.estado.classList.remove('oculto', 'con-esqueleto'); el.estado.classList.add('bienvenida');
  // Un tablero decorativo (4×4) con piezas de verdad y, al lado, el mensaje y los botones; debajo, los tres pasos.
  const piezas = { 1: 'bK', 3: 'bR', 5: 'wP', 6: 'bN', 8: 'wQ', 10: 'bP', 13: 'wK', 14: 'wP' };
  el.estado.innerHTML = `<div class="bienvenida-panel">
    <div class="bienvenida-hero">
      <canvas class="bienvenida-tablero" width="624" height="624" aria-hidden="true"></canvas>
      <div class="bienvenida-texto">
        <h2>Bienvenido a ChessRival</h2>
        <p class="bienvenida-sub">Prepárate contra tu rival: sabiendo qué juega y qué debilidades tiene.</p>
        <div class="bienvenida-botones">
          <button type="button" class="btn btn-primario" data-bienvenida="ejemplo">${contenidoBoton('visto', 'Probar con un jugador de ejemplo')}</button>
          <button type="button" class="btn btn-secundario" data-bienvenida="video">${contenidoBoton('video', 'Ver el vídeo tutorial')}</button>
          <button type="button" class="btn btn-secundario" data-bienvenida="ayuda">${contenidoBoton('ayuda', 'Abrir la ayuda')}</button>
        </div>
      </div>
    </div>
    <ol class="bienvenida-pasos">
      <li class="paso-azul"><div class="paso-cab"><i class="paso-ico">${svgTrazo('M11,4 A7,7 0 1 1 10.99,4 Z M16,16 L21,21', 28)}</i><div><small>PASO 1</small><strong>Busca a tu rival</strong></div></div><span>Pega la URL de un torneo para cargar a los jugadores con mayor rating, o escribe el nombre o el ID FIDE de un jugador.</span></li>
      <li class="paso-flecha" aria-hidden="true">›</li>
      <li class="paso-coral"><div class="paso-cab"><i class="paso-ico">${svgTrazo('M12,4 V15 M7,10 L12,15 L17,10 M5,20 H19', 28)}</i><div><small>PASO 2</small><strong>Importa sus partidas</strong></div></div><span>Abre su ficha con doble clic en su tarjeta y pulsa «Importar partidas»: con archivos PGN o desde tu base de datos.</span></li>
      <li class="paso-flecha" aria-hidden="true">›</li>
      <li class="paso-verde"><div class="paso-cab"><i class="paso-ico">${svgTrazo('M12,3 A9,9 0 1 1 11.99,3 Z M15.5,8.5 L13.5,13.5 L8.5,15.5 L10.5,10.5 Z', 28)}</i><div><small>PASO 3</small><strong>Analiza y prepara</strong></div></div><span>Stockfish revisa sus partidas y te dice cómo juega, dónde falla y qué te conviene jugarle con blancas y con negras.</span></li>
    </ol>
  </div>`;
  pintarTableroDecorativo(el.estado.querySelector('canvas.bienvenida-tablero'), piezas);
}
el.estado.addEventListener('click', async (e) => {
  const accion = e.target.closest('[data-bienvenida]')?.dataset.bienvenida;
  if (accion === 'ejemplo') await anadirJugador('1503014');                  // Magnus Carlsen: siempre está en la FIDE
  else if (accion === 'video') document.querySelector('[data-video]')?.click();
  else if (accion === 'ayuda') document.querySelector('[data-ayuda]')?.click();
});

/** Pone en pantalla las tarjetas de la pestaña abierta. Sin ningún torneo ni jugador: la pantalla de bienvenida. */
async function cargarVista() {
  const lista = await db.cargarPantalla(torneoActual);
  pintarTarjetas(lista);

  if (pestanas.every(p => p.contador === 0)) {
    mostrarBienvenida();
    el.pie.textContent = '';
    return;
  }

  const activa = pestanas.find(p => p.activa);
  if (lista.length === 0) {
    mostrarEstado(activa?.esJugadores
      ? 'Todavía no hay jugadores sueltos. Escribe un nombre en la caja de arriba y pulsa Enter para añadir uno.'
      : 'Este torneo no tiene tarjetas en pantalla. Carga de nuevo su URL para traerlas.');
  } else ocultarEstado();
  el.pie.textContent = '';
  completarTarjetas(lista);
}

// ---------- Fotos, títulos y edades (de la FIDE, por el servidor intermedio) ----------

const fotos = new Map();   // ID FIDE → data URL; una ausencia no se guarda para siempre.

/** Ejecuta fn sobre cada elemento con, como mucho, `n` a la vez (no se satura el servidor con torneos grandes). */
async function enParalelo(items, n, fn) {
  const cola = [...items];
  await Promise.all(Array.from({ length: Math.min(n, cola.length) }, async () => {
    while (cola.length) await fn(cola.shift());
  }));
}

/** Aplica unos cambios a la tarjeta (en pantalla y en la base de datos) y la repinta. */
async function aplicarCambios(id, cambios) {
  for (const t of jugadores) if (t.id === id) { Object.assign(t, cambios); repintar(t); }
  try { await db.actualizarTarjeta(id, cambios); } catch { /* se reintentará en la próxima carga */ }
}

/** De cada jugador que viene de un torneo: se comprueba contra la FIDE (ID real, federación, título y edad), luego su foto.
 *  Las tarjetas se van completando una a una, de arriba abajo. */
async function completarTarjetas(lista) {
  await enParalelo(lista, 4, async (j) => {
    if (j.demostracion) return; // Las tarjetas ficticias no deben consultar la FIDE ni completar datos reales.
    if (!j.verificado) {
      try {
        const v = await fuentes.verificarJugador(j);
        const cambios = { name: v.name, fideId: v.fideId, federation: v.federation, verificado: true };
        if (v.rating) cambios.rating = v.rating;
        if (v.fideTitle) cambios.fideTitle = v.fideTitle;
        if (v.age) cambios.age = v.age;
        if (v.titulosOk) cambios.titulosOk = true;
        await aplicarCambios(j.id, cambios);
        Object.assign(j, cambios);
      } catch { /* sin servidor o sin FIDE: la tarjeta se queda como venía y se reintenta al volver a abrirla */ }
    }
    await cargarFotos([j]);
    await cargarTitulos([j]);
    cargarMiniElo([j]);
  });
}

function repintar(j) {
  const d = elementosTarjeta.get(j.id);
  if (d) d.innerHTML = plantillaTarjeta(j);
}

async function cargarFotos(lista) {
  await Promise.all(lista.filter(j => j.fideId).map(async (j) => {
    try {
      let foto = fotos.get(j.fideId);
      if (foto === undefined) {
        foto = await fotoJugador(j.fideId, fuentes.descargarFoto);
        if (foto) fotos.set(j.fideId, foto);
      }
      if (!foto) return;
      // la lista en pantalla puede haber cambiado mientras se descargaba: se aplica a las tarjetas actuales
      for (const t of jugadores) if (t.fideId === j.fideId && t.photo !== foto) { t.photo = foto; repintarFoto(t); }
    } catch { /* la foto es opcional: sin servidor o sin conexión, la tarjeta se queda con las iniciales */ }
  }));
}

/** La mini-curva del ELO de cada tarjeta: se guarda en este navegador unos días para no pedirla cada vez. */
const DIAS_MINI_ELO = 3 * 24 * 3600 * 1000;
async function cargarMiniElo(lista) {
  await Promise.all(lista.filter(j => /^[1-9]\d*$/.test(j.fideId || '')).map(async (j) => {
    try {
      if (!miniElo.has(j.fideId)) {
        const guardado = await db.leerAjuste('minielo:' + j.fideId);
        if (guardado && Date.now() - guardado.t < DIAS_MINI_ELO) miniElo.set(j.fideId, guardado.v);
        else {
          const v = valoresDeHistorial(await fuentes.historialElo(j.fideId));
          miniElo.set(j.fideId, v);
          if (v.length) await db.guardarAjuste('minielo:' + j.fideId, { t: Date.now(), v });
        }
      }
      for (const t of jugadores) if (t.fideId === j.fideId) repintarMiniElo(t);
    } catch { /* es un adorno: sin servidor o sin datos, la tarjeta se queda sin curva */ }
  }));
}

/** Pone o cambia solo la curva (el resto de la tarjeta no se toca, para no perder un arrastre). */
function repintarMiniElo(j) {
  const celda = elementosTarjeta.get(j.id)?.querySelector('.elo-celda');
  if (!celda) return;
  celda.querySelector('.mini-elo, .mini-elo-etiqueta')?.remove();
  celda.insertAdjacentHTML('beforeend', svgMiniElo(miniElo.get(j.fideId)));
}

/** Cambia solo el avatar: el resto de la tarjeta no se toca (así no parpadea ni se pierde un arrastre). */
function repintarFoto(j) {
  const avatar = elementosTarjeta.get(j.id)?.querySelector('.avatar');
  if (!avatar) return;
  avatar.innerHTML = `<img src="${esc(j.photo)}" alt="" draggable="false">`;
  avatar.classList.add('con-foto');
}

async function cargarTitulos(lista) {
  // Las tarjetas antiguas se revisan de nuevo para recuperar también los títulos FOA.
  await Promise.all(lista.filter(j => j.fideId && (j.versionTitulosFide !== VERSION_TITULOS_FIDE || !j.age)).map(async (j) => {
    try {
      const ficha = await fuentes.fichaFide(j.fideId);
      const cambios = cambiosIdentidadFide(j, ficha);
      for (const t of jugadores) if (t.fideId === j.fideId) { Object.assign(t, cambiosIdentidadFide(t, ficha)); repintar(t); if (t.photo) repintarFoto(t); }
      if (Object.keys(cambios).length) await db.actualizarTarjetasJugador(j.fideId, cambios);
    } catch { /* el título es un complemento: si la FIDE no responde, la tarjeta se queda sin él */ }
  }));
}

// ---------- Borrar y abrir ficha ----------

async function borrarTarjeta(j) {
  const ok = await preguntar('Quitar jugador',
    `¿Quitar esta tarjeta de ${nombreConTitulo(j)}? Si sigue en otra pestaña, conservará sus partidas, análisis y anotaciones. Si es su última tarjeta, se borrarán también esos datos.`,
    { textoSi: 'Quitar', peligro: true, foto: j.photo, nombre: j.name });
  if (!ok) return;

  const d = elementosTarjeta.get(j.id);
  if (d && !menosMovimiento) await d.animate(
    [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.92)' }], { duration: 170, easing: 'ease-in' }).finished;
  try {
    await db.quitarTarjeta(j.id);
    await db.guardarOrden(jugadores.filter(x => x.id !== j.id));
    await refrescarPestanas();
  } catch (ex) { el.pie.textContent = `No se pudo guardar el cambio: ${ex.message}`; return; }

  // Si era la última tarjeta del torneo, su pestaña desaparece y se abre la siguiente.
  if (pestanas.every(p => p.id !== j.torneoId)) {
    await cargarVista();
    await db.guardarTorneoActual(torneoActual);
    return;
  }
  await cargarVista();
}

/** Abre la ficha en su propia pestaña (como la ventana de escritorio); si ya estaba abierta, se trae al frente. */
function abrirFicha(j) {
  // En el teléfono se abre en la misma pestaña: las pestañas acumuladas se estorban al leer los datos guardados.
  if (ES_TELEFONO) { location.href = `ficha.html?id=${j.id}`; return; }
  const ventana = window.open(`ficha.html?id=${j.id}`, `ficha-${j.id}`);
  ventana?.focus();
  if (!ventana) informar('Ventana bloqueada', 'El navegador ha bloqueado la ficha. Permite las ventanas emergentes para este sitio y vuelve a intentarlo.');
}

/** Copia el ID FIDE y cambia un momento el icono para confirmarlo. */
async function copiarIdFide(boton, id) {
  try { await navigator.clipboard.writeText(id); }
  catch { if (!copiarConSeleccion(id)) { avisoCopia(boton, 'No se pudo copiar'); return; } }
  avisoCopia(boton, 'Copiado', 'visto');
}
/** Para los navegadores que no dejan usar el portapapeles moderno (vistas integradas o páginas sin HTTPS). */
function copiarConSeleccion(texto) {
  const caja = document.createElement('textarea');
  caja.value = texto; caja.style.cssText = 'position:fixed;opacity:0';
  document.body.append(caja); caja.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { caja.remove(); }
}
function avisoCopia(boton, texto, icono = 'copiar') {
  boton.innerHTML = svg(icono, 13); boton.title = texto;
  boton.classList.toggle('copiado', icono === 'visto');
  clearTimeout(boton.temporizador);
  boton.temporizador = setTimeout(() => { boton.innerHTML = svg('copiar', 13); boton.title = 'Copiar ID FIDE'; boton.classList.remove('copiado'); }, 1800);
}

el.tarjetas.addEventListener('click', (e) => {
  const d = e.target.closest('.tarjeta');
  if (!d) return;
  const copiar = e.target.closest('.copiar-id');
  if (copiar) {
    const j = jugadores.find(x => x.id === Number(d.dataset.id));
    if (j) copiarIdFide(copiar, j.fideId);
    return;
  }
  if (d.dataset.demostracion === 'true' && !e.target.closest('.borrar') && e.detail === 1) {
    const ejemplo = jugadores.find(x => x.id === Number(d.dataset.id));
    // En la demo navegamos en esta pestaña para que el navegador no bloquee la ventana de ejemplo.
    if (ejemplo) location.href = `ficha.html?id=${ejemplo.id}`;
    return;
  }
  if (!e.target.closest('.borrar')) {
    // En el teléfono basta un toque para abrir la ficha.
    if (ES_TELEFONO && !e.target.closest('button, a')) { const f = jugadores.find(x => x.id === Number(d.dataset.id)); if (f) abrirFicha(f); }
    return;
  }
  const j = jugadores.find(x => x.id === Number(d.dataset.id));
  if (j) borrarTarjeta(j);
});
el.tarjetas.addEventListener('dblclick', (e) => {
  const d = e.target.closest('.tarjeta');
  if (ES_TELEFONO || !d || e.target.closest('.borrar, .copiar-id') || d.dataset.demostracion === 'true') return;
  const j = jugadores.find(x => x.id === Number(d.dataset.id));
  if (j) abrirFicha(j);
});

// ---------- Arrastrar y soltar: reordenar tarjetas, pasarlas de pestaña y reordenar pestañas ----------

let ultimoReorden = { x: 0, y: 0, t: 0 };

/** Evita el baile de ida y vuelta: tras un intercambio se pide un margen de movimiento o un instante de pausa. */
function puedeReordenar(e) {
  const ahora = performance.now();
  if (ahora - ultimoReorden.t < 160 &&
      Math.abs(e.clientX - ultimoReorden.x) < 40 && Math.abs(e.clientY - ultimoReorden.y) < 40) return false;
  ultimoReorden = { x: e.clientX, y: e.clientY, t: ahora };
  return true;
}

document.addEventListener('dragstart', (e) => {
  const t = e.target.closest?.('.tarjeta');
  const p = e.target.closest?.('.pestana');
  if (t) {
    const j = jugadores.find(x => x.id === Number(t.dataset.id));
    if (!j || e.target.closest('.borrar')) { e.preventDefault(); return; }
    arrastre = { tipo: 'tarjeta', j, indiceOriginal: jugadores.indexOf(j), destinoPestana: null, el: t };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', nombreConTitulo(j));
    requestAnimationFrame(() => t.classList.add('arrastrando'));   // la copia que sigue al ratón se fotografía antes
  } else if (p?.draggable) {
    const id = Number(p.dataset.clave);
    arrastre = { tipo: 'pestana', id, indiceOriginal: pestanas.findIndex(x => x.id === id), el: p };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', p.textContent);
    requestAnimationFrame(() => p.classList.add('arrastrando'));
  }
});

// Mientras se arrastra, cualquier zona acepta el «soltar»: solo Esc cancela y devuelve el elemento a su sitio.
document.addEventListener('dragover', (e) => {
  if (!arrastre) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';

  if (arrastre.tipo === 'tarjeta') {
    const pestana = e.target.closest?.('.pestana');
    document.querySelectorAll('.pestana.destino').forEach(x => x !== pestana && x.classList.remove('destino'));
    if (pestana) {
      const id = Number(pestana.dataset.clave);
      const valida = id !== arrastre.j.torneoId;
      pestana.classList.toggle('destino', valida);
      arrastre.destinoPestana = valida ? id : null;
      return;
    }
    arrastre.destinoPestana = null;

    const otra = e.target.closest?.('.tarjeta');
    if (!otra || otra === arrastre.el || !puedeReordenar(e)) return;
    const destino = jugadores.find(x => x.id === Number(otra.dataset.id));
    if (!destino) return;
    animarMovimiento([...elementosTarjeta.values()], () => {
      const de = jugadores.indexOf(arrastre.j), a = jugadores.indexOf(destino);
      jugadores.splice(a, 0, jugadores.splice(de, 1)[0]);
      jugadores.forEach((j, i) => {
        const d = elementosTarjeta.get(j.id);
        if (el.tarjetas.children[i] !== d) el.tarjetas.insertBefore(d, el.tarjetas.children[i] ?? null);
      });
    });
  } else if (arrastre.tipo === 'pestana') {
    const otra = e.target.closest?.('.pestana');
    if (!otra || otra === arrastre.el || !otra.draggable || !puedeReordenar(e)) return;
    const idDestino = Number(otra.dataset.clave);
    const de = pestanas.findIndex(x => x.id === arrastre.id), a = pestanas.findIndex(x => x.id === idDestino);
    if (de < 0 || a < 0) return;
    pestanas.splice(a, 0, pestanas.splice(de, 1)[0]);
    animarMovimiento([...elementosPestana.values()], colocarPestanas);
  }
});

document.addEventListener('drop', (e) => { if (arrastre) e.preventDefault(); });

document.addEventListener('dragend', async (e) => {
  if (!arrastre) return;
  const a = arrastre;
  arrastre = null;
  a.el.classList.remove('arrastrando');
  document.querySelectorAll('.pestana.destino').forEach(x => x.classList.remove('destino'));
  const cancelado = e.dataTransfer.dropEffect === 'none';

  if (a.tipo === 'tarjeta') {
    // Soltada sobre otra etiqueta: la tarjeta cambia de pestaña.
    if (a.destinoPestana !== null && !cancelado) { await moverAPestana(a.j, a.destinoPestana); return; }
    if (cancelado) {
      animarMovimiento([...elementosTarjeta.values()], () => {
        jugadores.splice(jugadores.indexOf(a.j), 1);
        jugadores.splice(a.indiceOriginal, 0, a.j);
        jugadores.forEach((j, i) => {
          const d = elementosTarjeta.get(j.id);
          if (el.tarjetas.children[i] !== d) el.tarjetas.insertBefore(d, el.tarjetas.children[i] ?? null);
        });
      });
    }
    try { await db.guardarOrden(jugadores); } catch (ex) { el.pie.textContent = `No se pudo guardar el orden: ${ex.message}`; }
  } else {
    if (cancelado) {
      const de = pestanas.findIndex(x => x.id === a.id);
      pestanas.splice(a.indiceOriginal, 0, pestanas.splice(de, 1)[0]);
      animarMovimiento([...elementosPestana.values()], colocarPestanas);
    }
    try { await db.guardarOrdenTorneos(pestanas.filter(p => !p.esJugadores).map(p => p.id)); }
    catch (ex) { el.pie.textContent = `No se pudo guardar el orden de los torneos: ${ex.message}`; }
  }
});

async function moverAPestana(j, destino) {
  try {
    await db.moverJugador(j, destino);
    const nombre = pestanas.find(p => p.id === destino)?.titulo ?? 'esa pestaña';
    await refrescarPestanas(torneoActual);
    await cargarVista();
    el.pie.textContent = `${nombreConTitulo(j)} pasa a «${nombre}».`;
  } catch (ex) { el.pie.textContent = `No se pudo mover la tarjeta: ${ex.message}`; }
}

// ---------- Cargar un torneo o añadir un jugador ----------

let cargandoURL = false;   // mientras se descarga un torneo o se busca un jugador, el botón sigue desactivado

/** «Cargar» (o «Añadir» si es un nombre) solo está activo cuando hay algo escrito; la cruz de la caja se ve al pasar el ratón. */
function actualizarBotonCargar() {
  const texto = el.urlBox.value.trim();
  el.cargarBtn.innerHTML = texto && !fuentes.esUrl(texto)
    ? contenidoBoton('mas', 'Añadir') : contenidoBoton('descargar', 'Cargar');
  el.cargarBtn.disabled = demostracionEnCurso || cargandoURL || texto.length === 0;
  el.urlBox.parentElement.classList.toggle('con-texto', el.urlBox.value.length > 0);
}

/** La lista de la FIDE guarda los nombres sin tildes ni eñes: si el usuario las escribió, se conservan en la tarjeta. */
function restaurarAcentos(nombreFide, escrito) {
  const sin = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const palabras = escrito.split(/[ ,]+/).filter(w => w && sin(w) !== w.toLowerCase());
  if (palabras.length === 0) return nombreFide;
  return nombreFide.split(' ').map(parte => {
    const coma = parte.endsWith(',') ? ',' : '';
    const palabra = parte.replace(/,$/, '');
    const escrita = palabras.find(w => sin(w) === sin(palabra) && w.length === palabra.length);
    if (!escrita) return parte;
    return [...palabra].map((c, k) => c === c.toUpperCase() && c !== c.toLowerCase() ? escrita[k].toUpperCase() : escrita[k].toLowerCase()).join('') + coma;
  }).join(' ');
}

async function cargar() {
  const texto = el.urlBox.value.trim();
  if (!texto) return;
  if (!fuentes.esUrl(texto)) { await anadirJugador(texto); return; }

  const pulseDone=window.pulseOperation?.('buscar_rival')||(()=>{});
  await salirDeDemostracion(true);

  cargandoURL = true; actualizarBotonCargar();
  mostrarEstado('Cargando torneo…', true, Number(el.rango.value) || 5);
  el.pie.textContent = 'Descargando clasificación…';
  try {
    const torneo = await fuentes.cargarTorneo(texto, jugadoresACargar);

    // Máximo 6 torneos abiertos; recargar uno que ya tiene pestaña siempre se permite.
    const abiertos = (await db.listarTorneos()).filter(t => t.url !== db.URL_JUGADORES);
    const clave = fuentes.claveTorneo(texto);
    if (abiertos.length >= LIMITE_TORNEOS && abiertos.every(t => fuentes.claveTorneo(t.url) !== clave)) {
      mostrarEstado(`Ya hay ${LIMITE_TORNEOS} torneos abiertos: quita alguna pestaña con ✕ antes de abrir otro.`);
      pulseDone('cancelado');
      el.pie.textContent = 'Límite de torneos alcanzado';
      return;
    }

    const id = await db.guardarTorneo({ nombre: torneo.nombre, url: texto, clave, jugadores: torneo.jugadores });
    await refrescarPestanas(id);
    await cargarVista();
    await db.guardarTorneoActual(id);
    pulseDone(torneo.jugadores?.length?'ok':'sin_resultados');
  } catch (ex) {
    pulseDone('error');
    mostrarEstado(ex.message);
    el.pie.textContent = ex instanceof fuentes.SinServidor ? 'Servidor intermedio sin configurar' : 'Error al cargar';
  } finally {
    cargandoURL = false; actualizarBotonCargar();
  }
}

async function anadirJugador(texto) {
  const pulseDone=window.pulseOperation?.('buscar_rival')||(()=>{});
  await conAvisoLento(salirDeDemostracion(true));
  cargandoURL = true; actualizarBotonCargar();
  mostrarEstado(`Buscando «${texto}» en la FIDE…`, true, 1);
  el.pie.textContent = 'Buscando jugador…';
  try {
    const candidatos = await fuentes.buscarFide(texto);
    if (candidatos.length === 0) {
      pulseDone('sin_resultados');
      await informar('Jugador no encontrado',
        `No hay ningún jugador en la FIDE que encaje con «${texto}». Prueba con el apellido y el nombre, o con su ID FIDE.`);
      el.pie.textContent = 'Jugador no encontrado';
      return;
    }
    // Si solo encaja uno se añade directamente; si hay duda, se deja elegir con sus datos de la FIDE.
    const elegido = candidatos.length === 1 ? candidatos[0] : await elegirJugador(texto, candidatos, urlBandera);
    if (!elegido) { pulseDone('cancelado'); el.pie.textContent = ''; return; }

    // Va a la pestaña abierta.
    const torneoId = torneoActual ?? await conAvisoLento(db.torneoJugadoresId());
    const ok = await conAvisoLento(db.anadirJugador({
      name: restaurarAcentos(elegido.nombre, texto), fideId: elegido.fideId, federation: elegido.federacion, rating: elegido.elo,
      fideTitle: normalizarTitulosFide(elegido.titulo),
      verificado: true
    }, torneoId));
    if (!ok) {
      // Se enseña la tarjeta que ya tenía antes de avisar (puede que la pantalla aún no estuviera pintada).
      await refrescarPestanas(torneoId);
      await cargarVista();
      pulseDone('ok'); await informar('Ya está', `${nombreConTitulo(elegido)} ya tiene su tarjeta en esta pestaña.`); el.pie.textContent = ''; return;
    }

    el.urlBox.value = '';
    actualizarBotonCargar();
    await refrescarPestanas(torneoId);
    await cargarVista();
    await db.guardarTorneoActual(torneoActual);
    pulseDone('ok');
    el.pie.textContent = `${nombreConTitulo(elegido)} añadido.`;
  } catch (ex) {
    pulseDone('error');
    mostrarEstado(ex.message);
    el.pie.textContent = ex instanceof fuentes.SinServidor ? 'Servidor intermedio sin configurar' : 'Error al añadir el jugador';
  } finally {
    cargandoURL = false; actualizarBotonCargar();
    if (jugadores.length > 0) ocultarEstado();
    else if (el.estado.querySelector('.cargando-bloque')) {
      // Sin resultado o cancelado y sin tarjetas: el indicador seguiría girando; se recupera la pantalla anterior.
      const pie = el.pie.textContent;
      await cargarVista();
      el.pie.textContent = pie;
    }
  }
}

el.cargarBtn.addEventListener('click', cargar);
el.urlBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') cargar(); });
el.urlBox.addEventListener('input', actualizarBotonCargar);
$('urlLimpiar').addEventListener('click', () => { el.urlBox.value = ''; actualizarBotonCargar(); el.urlBox.focus(); });

// Al volver a la pestaña del navegador se mira el portapapeles: si hay una URL de torneo se pone en la caja,
// salvo que el usuario ya haya escrito otra cosa.
async function mirarPortapapeles() {
  let texto;
  try { texto = (await navigator.clipboard.readText()).trim(); } catch { return; }
  if (!fuentes.esSoportada(texto) || el.urlBox.value === texto) return;
  if (el.urlBox.value.trim() && el.urlBox.value !== urlDelPortapapeles) return;
  urlDelPortapapeles = texto;
  el.urlBox.value = texto;
  actualizarBotonCargar();
}
window.addEventListener('focus', mirarPortapapeles);

// ---------- Base de datos, libro de aperturas y motor ----------

/** Con el servidor local, una base ya abierta forma parte del programa: su aviso solo queda en la web publicada o si hay algo que arreglar. */
function mostrarAviso(id, estado, abierta) {
  $(id).hidden = estado.local && !!abierta;
  $('banners').hidden = $('megaBanner').hidden && $('libroBanner').hidden;
}

/** Base de datos: sin elegir, conectada, con error o a la espera de que el navegador deje volver a abrir sus archivos. */
function pintarMega() {
  const t = el.megaText, e = mega.estado;
  mostrarAviso('megaBanner', e, e.base);
  if (e.base) {
    t.className = 'banner-texto recortar'; t.textContent = `Base de datos · ${e.base.totalPartidas.toLocaleString(LOCALE)} partidas`; t.title = 'Base de datos de partidas';
    el.megaBtn.innerHTML = contenidoBoton('cambiar', 'Cambiar'); el.megaBtn.title = 'Cambiar o cargar base de datos';
  } else if (e.pendiente) {
    t.className = 'banner-texto recortar azul'; t.textContent = 'Base de datos · pulsa «Permitir» para abrirla'; t.title = 'El navegador pide confirmar el acceso a los archivos de la base cada vez que abres la página.';
    el.megaBtn.innerHTML = contenidoBoton('visto', 'Permitir'); el.megaBtn.title = '';
  } else if (e.error) {
    t.className = 'banner-texto recortar error'; t.textContent = 'Base de datos no disponible'; t.title = e.error;
    el.megaBtn.innerHTML = contenidoBoton('carpeta', 'Elegir'); el.megaBtn.title = '';
  } else {
    t.className = 'banner-texto recortar suave'; t.textContent = 'Base de datos sin elegir'; t.title = '';
    el.megaBtn.innerHTML = contenidoBoton('carpeta', 'Elegir'); el.megaBtn.title = '';
  }
}
/** Libro de aperturas: sin elegir, abierto, con error o a la espera de que el navegador deje volver a abrir sus archivos. */
function pintarLibro() {
  const t = el.libroText, e = libro.estado;
  mostrarAviso('libroBanner', e, e.libro);
  if (e.libro) {
    t.className = 'banner-texto recortar'; t.textContent = e.nombre; t.title = e.nombre;
    el.libroBtn.innerHTML = contenidoBoton('cambiar', 'Cambiar'); el.libroBtn.title = 'Cambiar o cargar PowerBook';
  } else if (e.pendiente) {
    t.className = 'banner-texto recortar azul'; t.textContent = `${e.nombre || 'Libro de aperturas'} · pulsa «Permitir» para abrirlo`;
    t.title = 'El navegador pide confirmar el acceso a los archivos del libro cada vez que abres la página.';
    el.libroBtn.innerHTML = contenidoBoton('visto', 'Permitir'); el.libroBtn.title = '';
  } else if (e.error) {
    t.className = 'banner-texto recortar error'; t.textContent = 'Libro de aperturas no disponible'; t.title = e.error;
    el.libroBtn.innerHTML = contenidoBoton('carpeta', 'Elegir'); el.libroBtn.title = '';
  } else {
    t.className = 'banner-texto recortar suave'; t.textContent = 'Libro de aperturas sin elegir'; t.title = '';
    el.libroBtn.innerHTML = contenidoBoton('carpeta', 'Elegir'); el.libroBtn.title = '';
  }
}

el.megaBtn.addEventListener('click', async () => {
  el.megaBtn.disabled = true;
  try {
    if (mega.estado.pendiente) { if (!await mega.pedirPermiso()) await informar('Base de datos', 'No se ha dado permiso para leer los archivos de la base.'); }
    else {
      if (!mega.estado.base && !mega.estado.local) {
        await informar('Elegir la base de datos', 'Se abrirá un cuadro para elegir el archivo principal de la base: termina en «.cbh» (formato clásico) o «.2cbh» (formato nuevo). '
          + 'ChessRival localizará los archivos compañeros de esa misma carpeta.', 'Elegir archivo');
      }
      el.megaText.textContent = 'Comprobando la base…';
      const error = await mega.elegir();
      if (error) await informar('Base de datos', error);
    }
  } finally { el.megaBtn.disabled = false; pintarMega(); }
});

el.libroBtn.addEventListener('click', async () => {
  el.libroBtn.disabled = true;
  try {
    if (libro.estado.pendiente) { if (!await libro.pedirPermiso()) await informar('Libro de aperturas', 'No se ha dado permiso para leer los archivos del libro.'); }
    else {
      if (!libro.estado.libro && !libro.estado.local) {
        await informar('Elegir el libro de aperturas', 'Se abrirá un cuadro para elegir la carpeta donde guardas el libro de aperturas (por ejemplo, «PowerBook 2025»): la que contiene el archivo «.ctg». '
          + 'Entra en esa carpeta y pulsa «Seleccionar carpeta». ChessRival encontrará solo los archivos que necesita.', 'Elegir carpeta');
      }
      el.libroText.textContent = 'Comprobando el libro…';
      const error = await libro.elegir();
      if (error) await informar('Libro de aperturas', error);
    }
  } finally { el.libroBtn.disabled = false; pintarLibro(); }
});

// ---------- Jugadores a cargar (de 1 a 10; por defecto 5) ----------

const MIN_RANGO = Number(el.rango.min), MAX_RANGO = Number(el.rango.max);
let jugadoresACargar = 5;

function pintarCantidad(animar = false) {
  const v = Math.min(MAX_RANGO, Math.max(MIN_RANGO, Number(el.rango.value) || 5));
  jugadoresACargar = v;
  el.rango.value = String(v);
  el.cantidad.textContent = String(v);
  el.rango.style.setProperty('--p', `${((v - MIN_RANGO) / (MAX_RANGO - MIN_RANGO)) * 100}%`);
  el.rango.setAttribute('aria-valuetext', v === 1 ? '1 jugador' : `${v} jugadores`);
  if (animar) { el.cantidad.classList.remove('pop'); void el.cantidad.offsetWidth; el.cantidad.classList.add('pop'); }
}
el.rango.addEventListener('input', async () => {
  pintarCantidad(true);
  try { await db.guardarAjuste('jugadores_a_cargar', jugadoresACargar); } catch { /* es una comodidad */ }
});

// ---------- Estado de la conexión (barra inferior) ----------

function actualizarRed() {
  const c = navigator.connection;
  let texto, hay = navigator.onLine;
  if (!hay) texto = 'Sin conexión a internet';
  else if (c?.effectiveType) texto = `Red: ${c.effectiveType.toUpperCase()}${c.downlink ? ` | ${c.downlink} Mbps` : ''}`;
  else texto = 'Internet disponible';
  el.redText.textContent = texto;
  el.redText.style.color = hay ? '#2E6ED6' : '#BE382C';
  el.redPunto.style.background = hay ? '#28AA50' : '#D23C32';
}
addEventListener('online', actualizarRed);
addEventListener('offline', actualizarRed);
navigator.connection?.addEventListener?.('change', actualizarRed);
setInterval(actualizarRed, 15000);

// ---------- Recorrido inicial: URLs visibles y datos de jugadores ficticios ----------

const esperarDemo = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const jugadoresDemo = (participantes, retratoInicial) => participantes.map((p, i) => ({
  rank: i + 1, name: p.name, federation: p.federation, rating: p.rating, fideId: '', age: '—', fideTitle: '',
  gamesCount: 0, sources: '—', status: 'SinPartidas', verificado: true, demostracion: true,
  demoPortraitIndex: retratoInicial + i
}));

const torneosDemo = [
  {
    nombre: 'Demo · Open Estelar', fuenteDemo: 'ChessRoster', url: 'https://bayareachess.chessroster.com/torneo-demo-chessrival-0000', clave: 'demo:chessroster',
    jugadores: jugadoresDemo([
      { name: 'Vega, Samuel', federation: 'USA', rating: 2397 },
      { name: 'Navarro, Inés', federation: 'ESP', rating: 2330 },
      { name: 'Okafor, Daniel', federation: 'ENG', rating: 2267 },
      { name: 'Kowalski, Lena', federation: 'POL', rating: 2219 },
      { name: 'Chen, Marco', federation: 'USA', rating: 2212 }
    ], 0)
  },
  {
    nombre: 'Demo · Copa Continental', fuenteDemo: 'VegaResults', url: 'https://www.vegaresults.com/vega/index.php?id=987654321&page=players', clave: 'demo:vega',
    jugadores: jugadoresDemo([
      { name: 'Ríos, Valentina', federation: 'ARG', rating: 2310 },
      { name: 'Haddad, Karim', federation: 'MAR', rating: 2285 },
      { name: 'Park, Min-jun', federation: 'KOR', rating: 2240 },
      { name: 'Silva, Beatriz', federation: 'BRA', rating: 2198 },
      { name: 'Müller, Jonas', federation: 'GER', rating: 2175 }
    ], 5)
  }
];

function mostrarAvisoDemo(texto) {
  el.demoTexto.textContent = texto;
  el.demoAviso.classList.remove('oculto');
}

async function pegarUrlDemo(url) {
  el.urlBox.value = '';
  for (const letra of url) {
    if (cancelarDemostracion) return false;
    el.urlBox.value += letra;
    await esperarDemo(12);
  }
  actualizarBotonCargar();
  return true;
}

/** Solo escribe la primera vez: cada escritura innecesaria puede tener que esperar a otras pestañas. */
async function marcarDemostracionVista() {
  if (!await db.leerAjuste('demostracion_inicial_completada', false)) await db.guardarAjuste('demostracion_inicial_completada', true);
}

async function salirDeDemostracion(actualizar = true) {
  cancelarDemostracion = true;
  const direccion = new URL(location.href);
  if (direccion.searchParams.has('demo')) {
    direccion.searchParams.delete('demo');
    history.replaceState(null, '', `${direccion.pathname}${direccion.search}${direccion.hash}`);
  }
  const torneos = await db.listarTorneos();
  const ejemplos = torneos.filter(t => t.demostracion);
  for (const t of ejemplos) await db.cerrarTorneo(t.id);
  await marcarDemostracionVista();
  el.demoAviso.classList.add('oculto');
  if (ejemplos.length) {
    torneoActual = null;
    await db.guardarTorneoActual(null);
    if (actualizar && !demostracionEnCurso) {
      await refrescarPestanas();
      await cargarVista();
    }
  }
}

el.demoSalir.addEventListener('click', async () => {
  cancelarDemostracion = true;
  while (demostracionEnCurso) await esperarDemo(100);
  await salirDeDemostracion(true);
  el.urlBox.value = '';
  actualizarBotonCargar();
  el.urlBox.focus();
});

async function ejecutarDemostracionInicial() {
  demostracionEnCurso = true;
  cancelarDemostracion = false;
  mostrarAvisoDemo('Dos torneos, diez rivales y sus retratos. Todo es ficticio: estas URL no se consultan ni se importa información real.');
  try {
    // Al repetir ?demo, elimina solo las tarjetas de ejemplo anteriores antes de reproducir la secuencia.
    const demosAnteriores = (await db.listarTorneos()).filter(t => t.demostracion);
    for (const t of demosAnteriores) await db.cerrarTorneo(t.id);
    if (demosAnteriores.length) {
      torneoActual = null;
      await db.guardarTorneoActual(null);
      await refrescarPestanas();
      await cargarVista();
    }
    el.urlBox.readOnly = true;
    for (let i = 0; i < torneosDemo.length; i++) {
      if (cancelarDemostracion) return;
      const torneo = torneosDemo[i];
      const paso = `${i + 1}/${torneosDemo.length} · ${torneo.fuenteDemo}`;
      mostrarAvisoDemo(`${paso}: pegando la URL ficticia y preparando cinco jugadores…`);
      if (!await pegarUrlDemo(torneo.url)) return;
      mostrarEstado('Cargando torneo de ejemplo…', true, 5);
      el.pie.textContent = 'Demostración simulada';
      await esperarDemo(450);
      if (cancelarDemostracion) return;
      const id = await db.guardarTorneo({ ...torneo, demostracion: true });
      await db.guardarTorneoActual(id);
      await refrescarPestanas(id);
      await cargarVista();
      mostrarAvisoDemo(`${paso}: cinco jugadores ficticios añadidos. Sus retratos, nombres y ratings son de muestra.`);
      await esperarDemo(850);
    }
    if (cancelarDemostracion) return;
    el.urlBox.value = '';
    actualizarBotonCargar();
    mostrarAvisoDemo('¡Diez rivales listos! Pulsa una tarjeta para abrir la ficha de muestra. Todo es ficticio; «Empezar con mis datos» quita los ejemplos.');
    el.pie.textContent = 'Los datos de esta demostración no son reales';
    await db.guardarAjuste('demostracion_inicial_completada', true);
  } finally {
    demostracionEnCurso = false;
    el.urlBox.readOnly = false;
    actualizarBotonCargar();
  }
}

// La ficha avisa cuando cambian las partidas de un jugador (importar, borrar…): las tarjetas se actualizan solas.
try { new BroadcastChannel('chessrival').onmessage = () => { if (!arrastre) cargarVista().catch(() => {}); }; } catch { /* sin BroadcastChannel */ }

// ---------- Arranque ----------

/** Espera algo que lee o guarda en el navegador; si tarda (pasa en algunos móviles), se explica en vez de dejar la pantalla muda. */
async function conAvisoLento(tarea) {
  const aviso = setTimeout(() => mostrarEstado('El navegador está tardando en leer los datos. Cierra las demás pestañas de ChessRival y recarga esta página.', true), 8000);
  try { return await tarea; } finally { clearTimeout(aviso); }
}

async function iniciar() {
  pintarIconosFijos();
  actualizarBotonCargar();
  actualizarRed();
  try {
    await conAvisoLento((async () => {
      el.rango.value = String(await db.leerAjuste('jugadores_a_cargar', 5)); pintarCantidad();
      await refrescarPestanas(await db.leerTorneoActual());
      await cargarVista();
    })());
    // La base de datos y el libro se consultan por la red: las tarjetas no los esperan.
    Promise.all([mega.restaurar().catch(() => {}), libro.restaurar().catch(() => {})]).then(() => { pintarMega(); pintarLibro(); });
    const forzarDemo = new URLSearchParams(location.search).has('demo');
    if (forzarDemo) await ejecutarDemostracionInicial();
    else {
      // La bienvenida permanece limpia; el recorrido solo se inicia si se solicita expresamente con ?demo.
      el.demoAviso?.classList.add('oculto');
      await marcarDemostracionVista();
    }
  } catch (ex) {
    mostrarEstado(`No se pudo abrir la base de datos: ${ex.message}`);
  }
}
iniciar();

// Al cambiar de idioma se vuelve a pintar lo que lleva números o textos construidos con el idioma.
window.addEventListener('chessrival-idioma', () => { try { pintarMega(); pintarLibro(); actualizarRed(); } catch { /* aún no iniciada */ } });
