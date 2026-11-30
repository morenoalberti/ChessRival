// Dibujos a prueba del modo oscuro de los móviles (Samsung Internet y otros): ese modo recolorea los colores CSS,
// las imágenes de fondo y las piezas <img> (las negras salen claras), pero no lo que se dibuja en un lienzo (canvas).
// Por eso va en lienzos todo aquello cuyo color significa algo: tableros, piezas, barra de evaluación y marcas de color.

const CLARA = '#EEEED2', OSCURA = '#769656';
const IMAGENES = new Map();

function alCargar(src, fn) {
  let i = IMAGENES.get(src);
  if (!i) { i = new Image(); i.src = src; IMAGENES.set(src, i); }
  if (i.complete && i.naturalWidth) fn(i); else i.addEventListener('load', () => fn(i), { once: true });
}

const densidad = () => Math.min(3, globalThis.devicePixelRatio || 1);

/** Una pieza («wK», «bP»…) dibujada en su propio lienzo. */
export function lienzoPieza(clave, clase = 'tablero-pieza') {
  const c = document.createElement('canvas');
  c.className = clase;
  c.setAttribute('aria-hidden', 'true');
  c.width = c.height = 160;
  alCargar(`assets/Piezas/${clave}.png`, (i) => c.getContext('2d')?.drawImage(i, 0, 0, c.width, c.height));
  return c;
}

/** El fondo de un tablero: casillas, coordenadas, última jugada y casilla elegida. «casillas» va en orden de pantalla:
 *  [{ oscura, numero, letra, resaltada, elegida }]. */
export function pintarFondoTablero(lienzo, casillas, px) {
  const lado = Math.max(16, Math.min(128, Math.ceil((px || 34) * densidad())));
  if (lienzo.width !== lado * 8) lienzo.width = lienzo.height = lado * 8;
  const g = lienzo.getContext('2d');
  if (!g) return;
  const letra = Math.max(9, px * .17) * lado / px, margen = lado / px;
  g.font = `600 ${letra}px "Segoe UI", system-ui, sans-serif`;
  casillas.forEach((q, i) => {
    const x = (i % 8) * lado, y = Math.floor(i / 8) * lado;
    g.fillStyle = q.oscura ? OSCURA : CLARA; g.fillRect(x, y, lado, lado);
    if (q.resaltada) { g.fillStyle = 'rgba(246, 224, 90, .6)'; g.fillRect(x, y, lado, lado); }
    if (q.elegida) { g.fillStyle = 'rgba(79, 163, 247, .67)'; g.fillRect(x, y, lado, lado); }
    g.fillStyle = q.oscura ? CLARA : OSCURA;
    if (q.numero) { g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(q.numero, x + 3 * margen, y + 2 * margen); }
    if (q.letra) { g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillText(q.letra, x + lado - 3 * margen, y + lado - 2 * margen); }
  });
}

/** El tablerito decorativo (4×4) de la bienvenida; «piezas» es { índice de casilla: clave de la pieza }. */
export function pintarTableroDecorativo(lienzo, piezas) {
  const lado = lienzo.width / 4, g = lienzo.getContext('2d');
  if (!g) return;
  const casilla = (i) => {
    const x = (i % 4) * lado, y = Math.floor(i / 4) * lado;
    g.fillStyle = (Math.floor(i / 4) + i) % 2 ? '#6C9BE8' : '#EAF1FF';
    g.fillRect(x, y, lado, lado);
    return [x, y];
  };
  for (let i = 0; i < 16; i++) {
    const [x, y] = casilla(i);
    if (!piezas[i]) continue;
    alCargar(`assets/Piezas/${piezas[i]}.png`, (img) => {
      casilla(i);
      g.save();
      g.shadowColor = 'rgba(20, 40, 90, .35)'; g.shadowBlur = lado * .06; g.shadowOffsetY = lado * .05;
      g.drawImage(img, x + lado * .07, y + lado * .07, lado * .86, lado * .86);
      g.restore();
    });
  }
}

// ---------- Barra de evaluación ----------

const BARRAS = new WeakMap();

function dibujarBarra(barra) {
  const e = BARRAS.get(barra), c = e.lienzo, ancho = barra.clientWidth, alto = barra.clientHeight;
  if (!ancho || !alto) return;
  const d = densidad();
  if (c.width !== Math.round(ancho * d) || c.height !== Math.round(alto * d)) { c.width = Math.round(ancho * d); c.height = Math.round(alto * d); }
  const g = c.getContext('2d');
  if (!g) return;
  g.setTransform(d, 0, 0, d, 0, 0);
  const degradado = (a, b, y0, y1) => { const f = g.createLinearGradient(0, y0, 0, y1); f.addColorStop(0, a); f.addColorStop(1, b); return f; };
  g.fillStyle = degradado('#3A3F4B', '#1F232B', 0, alto); g.fillRect(0, 0, ancho, alto);
  const blanco = alto * e.visible;
  g.fillStyle = degradado('#FFFFFF', '#E8EEF8', alto - blanco, alto); g.fillRect(0, alto - blanco, ancho, blanco);
  g.fillStyle = 'rgba(120, 130, 150, .55)'; g.fillRect(0, alto / 2, ancho, 1);
  if (!e.texto) return;
  const abajo = e.fraccion >= .5;
  g.fillStyle = abajo ? '#1F2A44' : '#FFFFFF';
  const fina = ancho < 30;                                    // en el teléfono el número no cabe en horizontal
  g.font = `700 ${fina ? 10 : 11.5}px "Segoe UI", system-ui, sans-serif`;
  if (fina) {
    g.translate(ancho / 2, abajo ? alto - 5 : 5);
    g.rotate(-Math.PI / 2);
    g.textAlign = abajo ? 'left' : 'right'; g.textBaseline = 'middle';
    g.fillText(e.texto, 0, 0);
    return;
  }
  g.textAlign = 'center'; g.textBaseline = abajo ? 'bottom' : 'top';
  g.fillText(e.texto, ancho / 2, abajo ? alto - 6 : 6);
}

/** Pinta la barra: la parte blanca ocupa «fraccion» de la altura (con transición) y encima va el número. */
export function pintarBarraEval(barra, fraccion, texto = '') {
  let e = BARRAS.get(barra);
  if (!e) {
    const lienzo = document.createElement('canvas');
    lienzo.setAttribute('aria-hidden', 'true');
    barra.appendChild(lienzo);
    barra.classList.add('con-lienzo');
    e = { lienzo, visible: .5, fraccion: .5, texto: '', cuadro: 0 };
    BARRAS.set(barra, e);
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => dibujarBarra(barra)).observe(barra);
  }
  e.fraccion = fraccion; e.texto = texto;
  cancelAnimationFrame(e.cuadro);
  const desde = e.visible, inicio = performance.now();
  const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;
  const paso = (ahora) => {
    const t = quieto ? 1 : Math.min(1, Math.max(0, (ahora - inicio) / 700));
    e.visible = desde + (fraccion - desde) * (1 - (1 - t) ** 3);
    dibujarBarra(barra);
    if (t < 1) e.cuadro = requestAnimationFrame(paso);
  };
  paso(inicio);
}

// ---------- Marcas de color (blancas / negras) ----------

const MARCAS = '.punto-color, .qj-ficha, .ficha-color, .estudio-color';

/** Copia a un lienzo el color y el borde que la hoja de estilos da a la marca. */
function pintarMarca(marca) {
  const clases = [...marca.classList].filter(c => c !== 'con-lienzo').join(' ') + '|' + (marca.getAttribute('style') ?? '');
  if (marca.dataset.pintada === clases && marca.querySelector(':scope > canvas')) return;
  marca.classList.remove('con-lienzo');
  const s = getComputedStyle(marca);
  const ancho = parseFloat(s.width), alto = parseFloat(s.height), borde = parseFloat(s.borderTopWidth) || 0;
  const fondo = s.backgroundColor, color = s.borderTopColor, radio = s.borderTopLeftRadius;
  if (!ancho || !alto || fondo === 'rgba(0, 0, 0, 0)') return;          // todavía sin color (el visor lo pone después)
  let c = marca.querySelector(':scope > canvas');
  if (!c) { c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); marca.appendChild(c); }
  const d = densidad();
  c.width = Math.round(ancho * d); c.height = Math.round(alto * d);
  Object.assign(c.style, { left: `${-borde}px`, top: `${-borde}px`, width: `${ancho}px`, height: `${alto}px` });
  const g = c.getContext('2d');
  if (!g) return;
  g.scale(d, d);
  const r = radio.endsWith('%') ? Math.min(ancho, alto) * parseFloat(radio) / 100 : Math.min(parseFloat(radio) || 0, Math.min(ancho, alto) / 2);
  const forma = (m, rr) => {
    g.beginPath();
    g.moveTo(m + rr, m);
    g.arcTo(ancho - m, m, ancho - m, alto - m, rr); g.arcTo(ancho - m, alto - m, m, alto - m, rr);
    g.arcTo(m, alto - m, m, m, rr); g.arcTo(m, m, ancho - m, m, rr);
    g.closePath();
  };
  if (borde) { g.fillStyle = color; forma(0, r); g.fill(); }
  g.fillStyle = fondo; forma(borde, Math.max(0, r - borde)); g.fill();
  marca.dataset.pintada = clases;
  marca.classList.add('con-lienzo');
}

function revisar(raiz) {
  if (raiz.nodeType !== 1) return;
  if (raiz.matches(MARCAS)) pintarMarca(raiz);
  for (const m of raiz.querySelectorAll(MARCAS)) pintarMarca(m);
}

if (typeof document !== 'undefined' && document.body && typeof MutationObserver === 'function') {
  revisar(document.body);
  new MutationObserver((cambios) => {
    for (const c of cambios) {
      if (c.type === 'attributes') { if (c.target.matches(MARCAS)) pintarMarca(c.target); }
      else for (const n of c.addedNodes) revisar(n);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
}
