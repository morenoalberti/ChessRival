// Ventana «Posibles rivales»: el usuario dice quién es y se muestran sus tres contrincantes más probables.
import { abrirPanel } from './panel-utilidad.js';
import { ponerCargando } from './cargando.js';
import { rondasTorneo, tieneRondas } from './fuentes.js';
import { situacion, rondasSorteadas } from './emparejamientos.js';
import { iniciales } from './dialogos.js';

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sinTildes = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').replace(/,/g, ' ').toLowerCase();
const CLAVE = 'chessrival_soy:';
const ULTIMA = '';     // con esta «dirección» vacía se guarda la última URL de torneo leída
const recordado = (url) => { try { return localStorage.getItem(CLAVE + url) ?? ''; } catch { return ''; } };
const recordar = (url, quien) => { try { localStorage.setItem(CLAVE + url, quien); } catch { /* sin almacenamiento */ } };
const LUPA = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const FLECHA = '<svg class="rivales-flecha" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const icono = (trazo) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${trazo}"/></svg>`;
const MAS = 'M12 5v14M5 12h14', HECHO = 'm5 12.5 4.5 4.5L19 7.5';
const CALCULADORA = 'M5 3h14v18H5zM8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16.5h.01M12 16.5h.01M16 16.5h.01';

/** Nombre, número de orden y Elo de un jugador, como en la lista y en la ficha del elegido. */
const filaJugador = (j) => `<span class="rivales-avatar" aria-hidden="true">${esc(iniciales(j.name))}</span>
  <span class="rivales-quien-es"><b class="recortar">${esc(j.name)}</b><span class="suave">#${j.n}${j.federation ? ` · ${esc(j.federation)}` : ''}</span></span>
  <span class="rivales-elo"><b>${j.rating || '—'}</b><span class="suave">ELO</span></span>`;

/** Sin una URL válida se pregunta. «anadir(jugador, url)» crea su tarjeta y devuelve false si ya la tenía. */
export function abrirRivales(inicial, anadir) {
  let url = '';
  let calculo = null;
  const parar = () => { calculo?.terminate(); calculo = null; };
  const panel = abrirPanel('Posibles rivales', `
    <div class="rivales">
      <form class="rivales-url" novalidate hidden>
        <label for="rivalesUrl">Pega la URL del torneo (Info64 o Chess-Results):</label>
        <div class="rivales-campo"><input id="rivalesUrl" type="url" autocomplete="off" spellcheck="false" placeholder="https://…"></div>
        <button type="submit" class="btn btn-primario">Continuar</button>
      </form>
      <section class="rivales-elegido" hidden>
        <p class="rivales-datos"><span class="rivales-ronda"></span><span class="rivales-total suave"></span></p>
        <button type="button" class="rivales-ficha" aria-haspopup="listbox" aria-expanded="false" data-sin-traducir></button>
        <button type="button" class="btn btn-primario" data-calcular>${icono(CALCULADORA)}<span>Calcular</span></button>
      </section>
      <section class="rivales-buscador" hidden>
        <label for="rivalesBuscar">Elige quién eres:</label>
        <div class="rivales-campo">${LUPA}<input id="rivalesBuscar" type="search" autocomplete="off" spellcheck="false" placeholder="Busca tu nombre…" role="combobox" aria-expanded="true" aria-controls="rivalesLista"></div>
        <div id="rivalesLista" class="rivales-jugadores" role="listbox" data-sin-traducir></div>
        <p class="rivales-vacio suave" hidden>No hay ningún jugador con ese nombre.</p>
      </section>
      <div data-salida aria-live="polite"></div>
    </div>`, 'panel-rivales', { antesDeCerrar: async () => { parar(); return true; } });
  if (!panel) return;
  const $ = (s) => panel.velo.querySelector(s);
  const salida = $('[data-salida]'), campo = $('#rivalesBuscar'), lista = $('#rivalesLista');
  const buscador = $('.rivales-buscador'), elegido = $('.rivales-elegido'), ficha = $('.rivales-ficha');
  const mensaje = (texto) => { salida.innerHTML = `<p class="rivales-aviso">${esc(texto)}</p>`; };
  let datos = null, yo = 0, marcada = 0, visibles = [];

  /** La ronda de la que se habla: la del jugador elegido o, sin elegir, la publicada sin empezar o la siguiente. */
  function ponerRonda(n) {
    const sorteadas = rondasSorteadas(datos), ultima = sorteadas.at(-1);
    const ronda = n ? situacion(datos, n).ronda
      : ultima?.partidas.every(p => !p.resultado) ? ultima.numero : sorteadas.length + 1;
    const rotulo = $('.rivales-ronda');
    rotulo.hidden = !ronda || ronda > datos.totalRondas;
    rotulo.textContent = rotulo.hidden ? '' : `Ronda ${ronda} de ${datos.totalRondas}`;
    $('.rivales-total').textContent = `${datos.jugadores.length} jugadores`;
    elegido.hidden = false;
    ficha.hidden = $('[data-calcular]').hidden = !n;     // sin elegir aún, solo la ronda y los inscritos
  }

  function marcar(i) {
    marcada = Math.max(0, Math.min(i, visibles.length - 1));
    [...lista.children].forEach((o, k) => { o.classList.toggle('marcada', k === marcada); o.setAttribute('aria-selected', k === marcada); });
    const actual = lista.children[marcada];
    if (actual) { campo.setAttribute('aria-activedescendant', actual.id); actual.scrollIntoView({ block: 'nearest' }); }
    else campo.removeAttribute('aria-activedescendant');
  }

  function filtrar() {
    const palabras = sinTildes(campo.value).split(/\s+/).filter(Boolean);
    visibles = datos.jugadores.filter(j => { const n = sinTildes(j.name); return palabras.every(p => n.includes(p)); })
      .sort((a, b) => a.name.localeCompare(b.name));
    lista.innerHTML = visibles.map(j => `<button type="button" role="option" tabindex="-1" class="rivales-opcion" id="rivalesOpcion${j.n}" data-n="${j.n}">${filaJugador(j)}</button>`).join('');
    lista.hidden = !visibles.length;
    $('.rivales-vacio').hidden = !!visibles.length;
    marcar(0);
  }

  /** Abre o cierra la lista del desplegable; abierta, tapa los resultados. */
  function desplegar(abierta) {
    buscador.hidden = !abierta; salida.hidden = abierta && !!yo;
    ficha.setAttribute('aria-expanded', abierta);
    if (!abierta) return;
    $('.rivales-buscador > label').hidden = !!yo;     // con un jugador ya puesto, el desplegable se explica solo
    campo.value = ''; filtrar();
    marcar(visibles.findIndex(j => j.n === yo));
    campo.focus();
  }

  function elegir(n) {
    if (n !== yo) { parar(); salida.replaceChildren(); }
    yo = n; recordar(url, String(n)); ponerRonda(n);
    ficha.innerHTML = `${filaJugador(datos.jugadores.find(j => j.n === n))}${FLECHA}`;
    desplegar(false);
    $('[data-calcular]').focus();
  }

  /** «calculando»: los porcentajes aún pueden cambiar y no se puede añadir a nadie. */
  function pintar(titulo, rivales, notas = [], calculando = false) {
    salida.innerHTML = `<h3>${esc(titulo)}</h3><ol class="rivales-lista"></ol>${notas.map(n => `<p class="rivales-nota suave">${esc(n)}</p>`).join('')}`;
    const ol = salida.querySelector('ol');
    for (const [i, r] of rivales.entries()) {
      const j = datos.jugadores.find(x => x.n === r.rival);
      const porcentaje = r.probabilidad === undefined ? null : Math.round(r.probabilidad * 100);
      const li = document.createElement('li');
      li.innerHTML = `
        <span class="rivales-puesto" data-sin-traducir>${i + 1}</span>
        <div class="rivales-quien-es">
          ${j ? `<b class="recortar" data-sin-traducir>${esc(j.name)}</b><span class="suave"><span data-sin-traducir>ELO ${j.rating || '—'}</span> · <span class="rivales-color ${r.blancas ? 'blancas' : 'negras'}">${r.blancas ? 'juegas con blancas' : 'juegas con negras'}</span></span>`
              : '<b>Descansas</b>'}
          ${porcentaje === null ? '' : `<span class="rivales-barra" aria-hidden="true"><i style="width:${porcentaje}%"></i></span>`}
        </div>
        ${porcentaje === null ? '' : `<span class="rivales-porcentaje" data-sin-traducir>${porcentaje || '&lt;1'} %</span>`}
        ${j ? `<button type="button" class="btn btn-secundario btn-chico rivales-anadir"${calculando ? ' disabled' : ''}>${icono(MAS)}<span>Añadir</span></button>` : ''}`;
      li.querySelector('button')?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
          const texto = await anadir(j, url) ? 'Añadido' : 'Ya está';
          b.innerHTML = `${icono(HECHO)}<span>${texto}</span>`;
        } catch (ex) { b.disabled = false; mensaje(ex.message); }
      });
      ol.append(li);
    }
  }

  function calcular() {
    parar();
    if (!yo) return;
    desplegar(false);
    const s = situacion(datos, yo);
    if (s.tipo === 'terminado') return mensaje('No quedan rondas por sortear.');
    if (s.tipo === 'ausente') return mensaje(`No juegas la ronda ${s.ronda}: la web del torneo te marca sin emparejar.`);
    if (s.tipo === 'publicado') return pintar(`Ronda ${s.ronda} · tu rival ya está publicado`, [s]);

    ponerCargando(salida, 'Calculando los sorteos…');
    const notas = (sorteos) => [
      `Estimación con ${sorteos} sorteos simulados según las reglas suizas de la FIDE. Supone que algún jugador puede faltar; el árbitro puede hacer cambios.`,
      ...(s.pendientes ? ['Los resultados pendientes se han simulado según el Elo.'] : [])
    ];
    calculo = new Worker(new URL('./emparejamientos-worker.js', import.meta.url), { type: 'module' });
    calculo.onmessage = ({ data }) => {
      if (data.error) { parar(); return mensaje(data.error); }
      const r = data.resultado ?? data.parcial;
      if (!r.sorteos) return;
      pintar(`Ronda ${s.ronda} · tus rivales más probables`, r.rivales,
        data.resultado ? notas(r.sorteos) : ['Calculando los sorteos…'], !data.resultado);
      if (data.resultado) parar();
    };
    calculo.onerror = () => { parar(); mensaje('No se pudo cargar el motor de emparejamiento.'); };
    calculo.postMessage({ datos, yo });
  }

  $('[data-calcular]').addEventListener('click', calcular);
  ficha.addEventListener('click', () => desplegar(buscador.hidden));
  campo.addEventListener('input', filtrar);
  campo.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); marcar(marcada + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Enter' && visibles[marcada]) { e.preventDefault(); elegir(visibles[marcada].n); }
  });
  lista.addEventListener('click', (e) => { const o = e.target.closest('[data-n]'); if (o) elegir(Number(o.dataset.n)); });

  const formulario = $('.rivales-url'), cajaUrl = $('#rivalesUrl');
  /** Si el torneo no se puede leer, se vuelve a ofrecer la caja para corregir la dirección. */
  const preguntarUrl = (aviso) => {
    formulario.hidden = false; salida.replaceChildren();
    if (aviso) mensaje(aviso);
    cajaUrl.value ||= recordado(ULTIMA);
    cajaUrl.focus(); cajaUrl.select();
  };

  // Al pasar el ratón por la caja, la URL de torneo que haya en el portapapeles se pone sola; nunca pisa lo tecleado.
  let tecleada = false;
  cajaUrl.addEventListener('input', () => { tecleada = cajaUrl.value.trim() !== ''; });
  cajaUrl.addEventListener('pointerenter', async () => {
    let texto;
    try { texto = (await navigator.clipboard.readText()).trim(); } catch { return; }     // sin permiso: se pega a mano
    if (!tecleada && tieneRondas(texto)) cajaUrl.value = texto;
  });

  async function leerTorneo(direccion) {
    url = direccion; formulario.hidden = true; salida.hidden = false;
    ponerCargando(salida, 'Leyendo las rondas del torneo…');
    try {
      const respuesta = await rondasTorneo(url);
      if (respuesta.totalRondas >= respuesta.jugadores.length - 1) return preguntarUrl('Este torneo no parece suizo: no se pueden calcular los posibles rivales.');
      datos = respuesta;
    } catch (ex) { return preguntarUrl(ex.message); }
    recordar(ULTIMA, url);
    const anterior = datos.jugadores.find(j => String(j.n) === recordado(url));
    salida.replaceChildren();
    if (anterior) return elegir(anterior.n);
    ponerRonda(0); desplegar(true);
  }

  formulario.addEventListener('submit', (e) => {
    e.preventDefault();
    const direccion = cajaUrl.value.trim();
    if (tieneRondas(direccion)) leerTorneo(direccion);
    else preguntarUrl('Los posibles rivales solo están disponibles para torneos de Info64 y Chess-Results.');
  });
  if (tieneRondas(inicial)) leerTorneo(inicial); else preguntarUrl();
}
