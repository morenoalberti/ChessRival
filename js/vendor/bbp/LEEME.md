# bbpPairings en el navegador

Motor de emparejamiento suizo [bbpPairings](https://github.com/BieremaBoyzProgramming/bbpPairings) 6.0.0 (reglas holandesas FIDE de 2025), de Jeremy Bierema, con licencia Apache 2.0 (`LICENSE.txt` y `Apache-2.0.txt`).

`bbp.js` y `bbp.wasm` son el código fuente sin cambios, compilado a WebAssembly con Emscripten. Desde la carpeta del código fuente:

```
em++ -std=c++20 -O3 -fexceptions -DNDEBUG '-DVERSION_INFO="v6.0.0-wasm"' -I src $(find src -name "*.cpp") -o bbp.js \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sALLOW_MEMORY_GROWTH=1 -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 \
  '-sEXPORTED_RUNTIME_METHODS=["callMain","FS"]' -sENVIRONMENT=web,worker,node
```

Emscripten genera `bbp.mjs` si se pide esa extensión; aquí se usa `.js` para que cualquier servidor lo entregue como JavaScript.
