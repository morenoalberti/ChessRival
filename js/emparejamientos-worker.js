// Calcula los posibles rivales en segundo plano para que la página no se bloquee.
import crearBbp from './vendor/bbp/bbp.js';
import { motorBbp, simularRivales } from './emparejamientos.js';

/** El WebAssembly se compila una sola vez y se reutiliza en todos los sorteos. */
async function prepararMotor() {
  const respuesta = await fetch(new URL('./vendor/bbp/bbp.wasm', import.meta.url));
  if (!respuesta.ok) throw new Error('No se pudo cargar el motor de emparejamiento.');
  const compilado = await WebAssembly.compile(await respuesta.arrayBuffer());
  return motorBbp(crearBbp, {
    instantiateWasm(importaciones, listo) {
      WebAssembly.instantiate(compilado, importaciones).then(instancia => listo(instancia, compilado));
      return {};
    }
  });
}

self.onmessage = async ({ data: { datos, yo } }) => {
  try {
    const emparejar = await prepararMotor();
    const resultado = await simularRivales(datos, yo, emparejar, { avance: parcial => self.postMessage({ parcial }) });
    self.postMessage({ resultado });
  } catch (ex) { self.postMessage({ error: ex.message || String(ex) }); }
};
