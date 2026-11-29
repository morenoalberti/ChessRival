"""Convierte un libro de aperturas CTG (Power Book) en una base SQLite. El libro original solo se lee.

    python tools/libro_a_sqlite.py "ruta/PowerBook2025.ctg" BaseDatos/Aperturas.sqlite

Basta el archivo .ctg: se recorren todas sus páginas (los .ctb y .cto solo son su índice, que aquí sustituye la clave primaria).

Tabla «posiciones», con los datos tal como los guarda el libro (formato en js/libro-ctg.js):
  firma     la clave de la posición, siempre vista con las blancas al turno (firmaDe)
  jugadas   dos bytes por jugada: código y anotación
  partidas, ganadas, perdidas, tablas   los resultados, desde el bando que mueve
  resto     las demás estadísticas del libro, sin interpretar
"""
import argparse
import os
import sqlite3
import sys
import time

PAGINA = 4096
ESTADISTICAS = 33          # bytes que siguen a las jugadas: 4 resultados de 3 bytes y 21 más


def leer_pagina(datos):
    """Las posiciones de una página, o ninguna si está vacía. Lanza ValueError si está dañada."""
    cuantas, usados = int.from_bytes(datos[0:2], "big"), int.from_bytes(datos[2:4], "big")
    if cuantas == 0:
        return
    if usados < 4 or usados > len(datos):
        raise ValueError("cabecera de página no válida")
    inicio = 4
    for _ in range(cuantas):
        if inicio >= usados:
            raise ValueError("la página tiene menos posiciones de las que anuncia")
        largo = datos[inicio] & 0x1F
        cursor = inicio + largo
        largo_jugadas = datos[cursor]
        fin = cursor + largo_jugadas + ESTADISTICAS
        if largo == 0 or largo_jugadas == 0 or fin > usados:
            raise ValueError("registro de posición no válido")
        e = cursor + largo_jugadas
        pares = (largo_jugadas - 1) // 2
        yield (datos[inicio:cursor], datos[cursor + 1:cursor + 1 + pares * 2],
               int.from_bytes(datos[e:e + 3], "big"), int.from_bytes(datos[e + 3:e + 6], "big"),
               int.from_bytes(datos[e + 6:e + 9], "big"), int.from_bytes(datos[e + 9:e + 12], "big"), datos[e + 12:fin])
        inicio = fin


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("origen")
    p.add_argument("destino")
    a = p.parse_args()
    if os.path.exists(a.destino):
        sys.exit(f"Ya existe {a.destino}. Bórralo o elige otro nombre.")
    temporal, desorden = a.destino + ".tmp", a.destino + ".desorden.tmp"
    for f in (temporal, desorden):
        if os.path.exists(f):
            os.remove(f)

    # Primero se vuelcan las posiciones tal como vienen y después se copian ordenadas por firma: insertarlas desordenadas
    # en una tabla de este tamaño sería muchísimo más lento.
    db = sqlite3.connect(temporal)
    db.execute("ATTACH ? AS volcado", (desorden,))
    for esquema in ("main", "volcado"):
        db.execute(f"PRAGMA {esquema}.page_size=8192")
        db.execute(f"PRAGMA {esquema}.journal_mode=OFF")
    db.execute("PRAGMA synchronous=OFF")
    db.execute("PRAGMA cache_size=-524288")
    columnas = ("firma BLOB NOT NULL, jugadas BLOB NOT NULL, partidas INTEGER NOT NULL, ganadas INTEGER NOT NULL, "
                "perdidas INTEGER NOT NULL, tablas INTEGER NOT NULL, resto BLOB NOT NULL")
    db.execute(f"CREATE TABLE volcado.posiciones ({columnas})")
    db.execute(f"CREATE TABLE main.posiciones ({columnas}, PRIMARY KEY (firma)) WITHOUT ROWID")
    db.execute("CREATE TABLE info (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)")

    inicio = time.time()
    paginas = dañadas = leidas = 0

    def recorrer():
        nonlocal paginas, dañadas, leidas
        with open(a.origen, "rb") as f:
            f.seek(PAGINA)                      # la primera página es la cabecera del libro
            while datos := f.read(PAGINA):
                paginas += 1
                try:
                    registros = list(leer_pagina(datos))
                except (ValueError, IndexError) as ex:
                    dañadas += 1
                    print(f"Página {paginas} ilegible: {ex}", file=sys.stderr)
                    continue
                leidas += len(registros)
                yield from registros
                if paginas % 50000 == 0:
                    print(f"{paginas:,} páginas · {leidas:,} posiciones · {time.time() - inicio:.0f} s", flush=True)

    db.executemany("INSERT INTO volcado.posiciones VALUES (?,?,?,?,?,?,?)", recorrer())
    db.commit()
    print("Ordenando…", flush=True)
    db.execute("INSERT OR IGNORE INTO main.posiciones SELECT * FROM volcado.posiciones ORDER BY firma")
    guardadas = db.execute("SELECT count(*) FROM main.posiciones").fetchone()[0]
    db.executemany("INSERT INTO info VALUES (?,?)", [
        ("origen", os.path.basename(a.origen)), ("paginas", str(paginas)), ("paginas_ilegibles", str(dañadas)),
        ("leidas", str(leidas)), ("posiciones", str(guardadas)),
    ])
    db.commit()
    db.execute("DETACH volcado")
    db.close()
    os.remove(desorden)
    os.replace(temporal, a.destino)
    print(f"páginas={paginas} ilegibles={dañadas} leídas={leidas} guardadas={guardadas} repetidas={leidas - guardadas}")
    print(f"{os.path.getsize(a.destino) / 1e9:.2f} GB en {time.time() - inicio:.0f} s")


if __name__ == "__main__":
    main()
