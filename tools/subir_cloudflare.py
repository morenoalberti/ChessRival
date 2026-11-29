"""Sube un paquete ya generado a R2 con límite de concurrencia y publica manifest.json al final.

    python tools/subir_cloudflare.py BaseDatos/cloudflare-export --max-gb 8

El límite protege frente a un paquete local mayor de lo esperado. El bucket debe estar recién creado o vacío.
"""
import argparse
import concurrent.futures
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WRANGLER = ROOT / "worker" / "node_modules" / "wrangler" / "bin" / "wrangler.js"
BUCKET = "chessrival-bases"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("paquete")
    parser.add_argument("--max-gb", type=float, default=8.0, help="no subir paquetes mayores que este límite en GB")
    parser.add_argument("--concurrencia", type=int, default=8)
    args = parser.parse_args()
    root = Path(args.paquete).resolve()
    if not root.is_dir() or root.name != "cloudflare-export":
        sys.exit("La carpeta debe ser el paquete generado cloudflare-export.")
    manifest = root / "manifest.json"
    if not manifest.is_file():
        sys.exit("Falta manifest.json: la conversión no está completa.")
    files = [p for p in root.rglob("*") if p.is_file() and p != manifest]
    total = sum(p.stat().st_size for p in files) + manifest.stat().st_size
    if total > args.max_gb * 1_000_000_000:
        sys.exit(f"Carga detenida: el paquete ocupa {total/1e9:.2f} GB, por encima del máximo fijado de {args.max_gb:.2f} GB.")
    if not WRANGLER.is_file():
        sys.exit(f"No encuentro Wrangler instalado en {WRANGLER}.")
    node = os.environ.get("NODE_EXE") or "node"
    tareas = sorted(files, key=lambda p: p.relative_to(root).as_posix())
    tareas.append(manifest)  # se publica solo cuando todos los fragmentos de datos se han subido.
    lock = threading.Lock()
    fallos = []
    completadas = 0
    inicio = time.time()

    def subir(path):
        nonlocal completadas
        key = path.relative_to(root).as_posix()
        tipo = "application/json" if path.name == "manifest.json" else "application/octet-stream"
        comando = [node, str(WRANGLER), "r2", "object", "put", f"{BUCKET}/{key}", "--file", str(path), "--remote", "--force", "--content-type", tipo]
        resultado = subprocess.run(comando, cwd=ROOT / "worker", capture_output=True, text=True, encoding="utf-8", errors="replace")
        with lock:
            completadas += 1
            if resultado.returncode:
                fallos.append((key, resultado.stderr[-1200:] or resultado.stdout[-1200:]))
            if completadas % 250 == 0 or path == manifest or resultado.returncode:
                print(f"R2: {completadas:,}/{len(tareas):,} objetos · {time.time()-inicio:.0f}s", flush=True)

    # Manifest al final, tras la subida de todos los demás objetos.
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(args.concurrencia, 16))) as pool:
        futures = [pool.submit(subir, path) for path in tareas[:-1]]
        concurrent.futures.wait(futures)
    if fallos:
        for key, message in fallos[:10]:
            print(f"ERROR {key}: {message}", file=sys.stderr)
        sys.exit(f"Se detuvo antes de publicar manifest.json: {len(fallos)} objetos fallaron.")
    # No se publica manifest hasta haber comprobado que no hubo fallos.
    subir(manifest)
    if fallos:
        sys.exit("No se pudo publicar manifest.json; la web seguirá sin activar los datos.")
    print(f"Carga terminada: {total/1e9:.2f} GB en {time.time()-inicio:.0f}s.")


if __name__ == "__main__":
    main()
