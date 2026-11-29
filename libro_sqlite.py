"""Consulta del libro de aperturas convertido a SQLite (tools/libro_a_sqlite.py). La base solo se lee.

La página calcula la firma de la posición (js/libro-ctg.js) y aquí solo se busca por esa clave.
"""
import sqlite3
from pathlib import Path


def _abrir(ruta):
    return sqlite3.connect(Path(ruta).resolve().as_uri() + "?mode=ro", uri=True)


def total_posiciones(ruta):
    """Cuántas posiciones tiene el libro. Lanza ValueError si el archivo no es un libro creado por el conversor."""
    try:
        db = _abrir(ruta)
        try:
            db.execute("SELECT firma, jugadas, partidas, ganadas, perdidas, tablas FROM posiciones LIMIT 0")
            fila = db.execute("SELECT valor FROM info WHERE clave = 'posiciones'").fetchone()
            if not fila:
                raise ValueError("El libro SQLite está incompleto.")
            return int(fila[0])
        finally:
            db.close()
    except sqlite3.Error as ex:
        raise ValueError("El archivo no es un libro de aperturas SQLite de ChessRival, o está dañado.") from ex


def posicion(ruta, firma):
    """{posicion: {jugadas, partidas, ganadas, perdidas, tablas}} de la firma en hexadecimal; posicion es None si no está."""
    try:
        clave = bytes.fromhex(str(firma))
    except ValueError as ex:
        raise ValueError("La clave de la posición no es válida.") from ex
    db = _abrir(ruta)
    try:
        f = db.execute("SELECT jugadas, partidas, ganadas, perdidas, tablas FROM posiciones WHERE firma = ?", (clave,)).fetchone()
    finally:
        db.close()
    return {"posicion": f and {"jugadas": f[0].hex(), "partidas": f[1], "ganadas": f[2], "perdidas": f[3], "tablas": f[4]}}
