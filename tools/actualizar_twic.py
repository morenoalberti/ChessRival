"""Importa boletines PGN de TWIC en la base personal de ChessRival.

Ejemplos:
  python tools/actualizar_twic.py BaseDatos/Basedatos.sqlite --importar 1671=C:/datos/twic1671g.zip --importar 1672=C:/datos/twic1672g.zip
  python tools/actualizar_twic.py BaseDatos/Basedatos.sqlite --auto

--auto comprueba el archivo de TWIC y procesa los números posteriores al último importado.
"""
from __future__ import annotations

import argparse
import hashlib
import gzip
import io
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.request
import zipfile
import subprocess
import concurrent.futures
import threading
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mega_a_sqlite import leer_partidas, linea_principal

TWIC_ARCHIVE = "https://theweekinchess.com/twic"
TWIC_ZIP = "https://theweekinchess.com/zips/twic{issue}g.zip"
UA = "ChessRival personal database updater/1.0"


def nombre_clave(value: str) -> str:
    value = unicodedata.normalize("NFKD", value or "")
    value = "".join(c for c in value if not unicodedata.category(c).startswith("M"))
    return " ".join(re.findall(r"[a-z0-9]+", value.casefold()))


def elo_tag(headers: dict[str, str], key: str) -> int | None:
    value = headers.get(key, "").strip()
    return int(value) if value.isdigit() else None


def leer_origen(path: Path) -> tuple[str, bytes]:
    raw = path.read_bytes()
    if zipfile.is_zipfile(io.BytesIO(raw)):
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            pgns = [n for n in zf.namelist() if n.lower().endswith(".pgn")]
            if len(pgns) != 1:
                raise ValueError(f"El ZIP debe contener un PGN; contiene {len(pgns)}.")
            return zf.read(pgns[0]).decode("utf-8-sig", "replace"), raw
    return raw.decode("utf-8-sig", "replace"), raw


def descargar_issue(issue: int, destino: Path) -> Path:
    request = urllib.request.Request(TWIC_ZIP.format(issue=issue), headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=90) as response:
        data = response.read()
    if not zipfile.is_zipfile(io.BytesIO(data)):
        raise ValueError(f"TWIC {issue}: la descarga no es un ZIP válido.")
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_bytes(data)
    return destino


def ultimo_issue() -> int:
    request = urllib.request.Request(TWIC_ARCHIVE, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=30) as response:
        html = response.read().decode("utf-8", "replace")
    issues = [int(x) for x in re.findall(r"/zips/twic(\d+)g\.zip", html, re.I)]
    if not issues:
        # Fallback al enlace PGN del archivo por si TWIC cambia el sufijo de descarga.
        issues = [int(x) for x in re.findall(r"twic(\d+).*?PGN", html, re.I)]
    if not issues:
        raise RuntimeError("No pude identificar el último boletín en el archivo de TWIC.")
    return max(issues)


def codificar(tokens: list[str], san_ids: dict[str, int], san_nuevas: list[tuple[int, str]], siguiente_san: list[int]) -> bytes:
    salida = bytearray()
    for token in tokens:
        # Los PGN suelen escribir el enroque como O-O; aceptamos también la variante cero.
        token = token.replace("0-0-0", "O-O-O").replace("0-0", "O-O")
        if token.lower() in {"e.p.", "ep"}:
            continue
        n = san_ids.get(token)
        if n is None:
            n = siguiente_san[0]
            siguiente_san[0] += 1
            san_ids[token] = n
            san_nuevas.append((n, token))
        if n < 128:
            salida.append(n)
        elif n < 32512:
            salida.extend((0x80 | (n >> 8), n & 0xFF))
        else:
            salida.extend((0xFF, n >> 8, n & 0xFF))
    return bytes(salida)


def importar_issue(db: sqlite3.Connection, issue: int, path: Path) -> dict:
    pgn, raw_zip = leer_origen(path)
    digest = hashlib.sha256(raw_zip).hexdigest()
    if db.execute("SELECT 1 FROM twic_importados WHERE issue=?", (issue,)).fetchone():
        return {"issue": issue, "estado": "ya importado"}

    # Reutiliza los IDs oficiales FIDE; si faltan, intenta el nombre exacto normalizado.
    fide_ids: dict[int, list[int]] = defaultdict(list)
    nombres: dict[str, list[int]] = defaultdict(list)
    fide_por_jugador: dict[int, int | None] = {}
    nombre_por_jugador: dict[int, str] = {}
    for pid, nombre, fide in db.execute("SELECT id,nombre,fide_id FROM jugadores"):
        nombres[nombre_clave(nombre)].append(pid)
        fide_por_jugador[pid] = int(fide) if fide is not None else None
        nombre_por_jugador[pid] = nombre
        if fide is not None:
            fide_ids[int(fide)].append(pid)

    torneos = {(e, s): i for i, e, s in db.execute("SELECT id,evento,sitio FROM torneos")}
    san_ids = {san: int(pid) for pid, san in db.execute("SELECT id,san FROM san")}
    san_nuevas: list[tuple[int, str]] = []
    siguiente_san = [int(db.execute("SELECT COALESCE(MAX(id),-1)+1 FROM san").fetchone()[0])]
    next_game = int(db.execute("SELECT COALESCE(MAX(id),0)+1 FROM partidas").fetchone()[0])
    games = inserted = completed = duplicates = 0
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    db.execute("BEGIN IMMEDIATE")
    db.execute("""CREATE TABLE IF NOT EXISTS twic_importados (
        issue INTEGER PRIMARY KEY, juegos_pgn INTEGER NOT NULL, nuevas INTEGER NOT NULL,
        completadas INTEGER NOT NULL, duplicadas INTEGER NOT NULL, sha256 TEXT NOT NULL,
        importado_utc TEXT NOT NULL
    )""")

    def player_id(name: str, fide_text: str) -> int:
        fide = int(fide_text) if fide_text.isdigit() else None
        key = nombre_clave(name)
        if fide is not None:
            candidates = fide_ids.get(fide, [])
            if candidates:
                exact = next((pid for pid in candidates if nombre_clave(nombre_por_jugador[pid]) == key), None)
                return exact if exact is not None else candidates[0]
            # Vincula un registro sin ID FIDE solamente si el nombre coincide exactamente.
            for pid in nombres.get(key, []):
                if fide_por_jugador.get(pid) is None:
                    db.execute("UPDATE jugadores SET fide_id=? WHERE id=?", (fide, pid))
                    fide_ids[fide].append(pid)
                    fide_por_jugador[pid] = fide
                    return pid
        elif nombres.get(key):
            return nombres[key][0]
        cur = db.execute("INSERT INTO jugadores(nombre,fide_id) VALUES (?,?)", (name.strip() or "?", fide))
        pid = int(cur.lastrowid)
        nombres[key].append(pid)
        fide_por_jugador[pid] = fide
        nombre_por_jugador[pid] = name.strip() or "?"
        if fide is not None:
            fide_ids[fide].append(pid)
        return pid

    try:
        for headers, movetext in leer_partidas(io.StringIO(pgn)):
            games += 1
            date = headers.get("Date", "????.??.??")
            white = player_id(headers.get("White", "?"), headers.get("WhiteFideId", ""))
            black = player_id(headers.get("Black", "?"), headers.get("BlackFideId", ""))
            event, site = headers.get("Event", "?"), headers.get("Site", "?")
            tournament = torneos.get((event, site))
            if tournament is None:
                tournament = int(db.execute("INSERT INTO torneos(evento,sitio) VALUES (?,?)", (event, site)).lastrowid)
                torneos[(event, site)] = tournament
            tokens = list(linea_principal(movetext))
            moves = codificar(tokens, san_ids, san_nuevas, siguiente_san)
            result = headers.get("Result", "*")
            fen = headers.get("FEN")

            # Evita duplicados completos; rellena registros que ya estaban importados sin jugadas.
            candidates = db.execute("""SELECT id,resultado,fen,jugadas FROM partidas
                WHERE fecha=? AND blancas=? AND negras=?""", (date, white, black)).fetchall()
            existing = next((row for row in candidates if row[1] == result and (row[2] or "") == (fen or "") and bytes(row[3]) == moves), None)
            if existing:
                duplicates += 1
                continue
            blank = next((row for row in candidates if row[1] == result and (row[2] or "") == (fen or "") and not row[3]), None)
            if blank:
                db.execute("""UPDATE partidas SET elo_blancas=?,elo_negras=?,torneo=?,ronda=?,eco=?,fen=?,jugadas=?
                    WHERE id=?""", (elo_tag(headers, "WhiteElo"),
                    elo_tag(headers, "BlackElo"), tournament, headers.get("Round"),
                    headers.get("ECO"), fen, moves, blank[0]))
                completed += 1
                continue

            db.execute("INSERT INTO partidas(id,fecha,blancas,negras,resultado,elo_blancas,elo_negras,torneo,ronda,eco,fen,jugadas) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (next_game, date, white, black, result,
                 elo_tag(headers, "WhiteElo"), elo_tag(headers, "BlackElo"),
                 tournament, headers.get("Round"), headers.get("ECO"), fen, moves))
            next_game += 1
            inserted += 1

        if games == 0:
            raise ValueError(f"TWIC {issue}: no se encontraron partidas en el PGN.")
        # Asegura que todas las SAN incorporadas, incluidas las de registros rellenados, queden persistidas.
        db.executemany("INSERT INTO san(id,san) VALUES (?,?)", san_nuevas)
        db.execute("INSERT INTO twic_importados VALUES (?,?,?,?,?,?,?)", (issue, games, inserted, completed, duplicates, digest, now))
        db.execute("INSERT OR REPLACE INTO info(clave,valor) VALUES ('twic_ultimo_boletin',?)", (str(issue),))
        current_info = dict(db.execute("SELECT clave,valor FROM info"))
        db.execute("INSERT OR REPLACE INTO info(clave,valor) VALUES ('guardadas',?)",
                   (str(int(current_info.get("guardadas", "0")) + inserted),))
        db.execute("INSERT OR REPLACE INTO info(clave,valor) VALUES ('leidas',?)",
                   (str(int(current_info.get("leidas", "0")) + games),))
        # No mostrar el proveedor comercial de la base original en el nombre del conjunto.
        db.execute("INSERT OR REPLACE INTO info(clave,valor) VALUES ('origen','Base de partidas ChessRival')")
        db.commit()
    except Exception:
        db.rollback()
        raise

    return {"issue": issue, "juegos_pgn": games, "nuevas": inserted, "completadas": completed,
            "duplicadas": duplicates, "sha256": digest}


def actualizar_sidecar(issue: int, path: Path, root: Path) -> set[int]:
    """Mantiene índices compactos por FIDE ID para servir TWIC sin reconstruir toda la base."""
    pgn, _ = leer_origen(path)
    changed: dict[int, dict] = {}
    base = root / "twic-sidecars"
    base.mkdir(parents=True, exist_ok=True)
    for headers, movetext in leer_partidas(io.StringIO(pgn)):
        tokens = list(linea_principal(movetext))
        if not tokens:
            continue
        result = headers.get("Result", "*")
        moves = " ".join(tokens)
        move_line = moves + (" " if moves else "") + result
        tags = []
        for key, value in headers.items():
            value = value.replace("\\", "\\\\").replace('"', '\\"')
            tags.append(f'[{key} "{value}"]')
        game_pgn = "\n".join(tags) + "\n\n" + move_line
        game_key = hashlib.sha256("|".join((headers.get("Date", ""), headers.get("WhiteFideId", ""),
            headers.get("BlackFideId", ""), result, move_line)).encode("utf-8")).hexdigest()
        for color, fide_key in (("B", "WhiteFideId"), ("N", "BlackFideId")):
            fide = headers.get(fide_key, "")
            if not fide.isdigit():
                continue
            shard = int(fide) % 256
            entry = changed.setdefault(shard, {})
            entry.setdefault(fide, []).append({"key": game_key, "issue": issue, "pgn": game_pgn, "color": color})

    for shard, update in changed.items():
        target = base / f"{shard:03x}.json.gz"
        if target.is_file():
            try:
                data = json.loads(gzip.decompress(target.read_bytes()).decode("utf-8"))
            except (OSError, ValueError, json.JSONDecodeError) as ex:
                raise RuntimeError(f"El sidecar {target.name} no se puede leer; no se sobrescribió.") from ex
        else:
            data = {"players": {}}
        players = data.setdefault("players", {})
        for fide, entries in update.items():
            known = {item.get("key") for item in players.setdefault(fide, [])}
            players[fide].extend(item for item in entries if item["key"] not in known)
            players[fide].sort(key=lambda item: (item.get("issue", 0), item.get("key", "")))
        data["ultimaEdicion"] = issue
        packed = gzip.compress(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), compresslevel=6, mtime=0)
        tmp = target.with_suffix(target.suffix + ".tmp")
        tmp.write_bytes(packed)
        os.replace(tmp, target)
    return set(changed)


def subir_sidecars(root: Path, db: sqlite3.Connection, changed: set[int], procesados: set[int]) -> None:
    worker_root = Path(__file__).resolve().parents[1] / "worker"
    wrangler = worker_root / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    if not wrangler.is_file():
        raise RuntimeError(f"No se encontró Wrangler en {wrangler}.")
    node = os.environ.get("NODE_EXE", "node")
    sidecar_dir = root / "twic-sidecars"
    manifest = {"ultimaEdicion": max(r[0] for r in db.execute("SELECT issue FROM twic_importados")),
                "boletines": [r[0] for r in db.execute("SELECT issue FROM twic_importados ORDER BY issue")],
                "fragmentos": sum(1 for _ in sidecar_dir.glob("*.json.gz"))}
    manifest_path = sidecar_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    marker = sidecar_dir / "uploaded_issue.txt"
    try:
        uploaded_issue = int(marker.read_text(encoding="ascii").strip())
    except (OSError, ValueError):
        uploaded_issue = 0
    if uploaded_issue >= manifest["ultimaEdicion"]:
        print("Cloudflare TWIC ya está sincronizado.", flush=True)
        return
    # Si quedó sin subir algún boletín de una ejecución anterior, «changed» no lo cubre: se sube todo.
    pendientes = {n for n in manifest["boletines"] if n > uploaded_issue}
    if uploaded_issue and changed and pendientes <= procesados:
        upload_shards = sorted(changed)
    else:
        upload_shards = sorted(int(p.stem.split(".")[0], 16) for p in sidecar_dir.glob("*.json.gz"))
    tasks = [sidecar_dir / f"{shard:03x}.json.gz" for shard in upload_shards]
    tasks.append(manifest_path)  # publique el manifiesto solo después de todos los datos.
    errors = []
    lock = threading.Lock()
    completed = 0

    def upload(path: Path) -> None:
        nonlocal completed
        key = "twic/" + ("manifest.json" if path.name == "manifest.json" else "fide/" + path.name)
        command = [node, str(wrangler), "r2", "object", "put", f"chessrival-bases/{key}",
                   "--file", str(path), "--remote", "--force", "--content-type",
                   "application/json" if path.suffix == ".json" else "application/gzip"]
        result = subprocess.run(command, cwd=worker_root, capture_output=True, text=True, encoding="utf-8", errors="replace")
        with lock:
            completed += 1
            if result.returncode:
                errors.append((key, result.stderr[-1000:] or result.stdout[-1000:]))
            print(f"Cloudflare TWIC: {completed}/{len(tasks)} objetos", flush=True)

    # Evita publicar el manifiesto mientras falte algún fragmento.
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(upload, path) for path in tasks[:-1]]
        concurrent.futures.wait(futures)
    if errors:
        raise RuntimeError("Fallaron objetos R2; el manifiesto no se publicó: " + repr(errors[:3]))
    upload(tasks[-1])
    if errors:
        raise RuntimeError("No se pudo publicar el manifiesto TWIC en R2: " + repr(errors[:3]))
    marker.write_text(str(manifest["ultimaEdicion"]), encoding="ascii")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", help="Ruta a Basedatos.sqlite")
    parser.add_argument("--importar", action="append", default=[], metavar="NUMERO=PGN_O_ZIP",
                        help="Importa un boletín concreto; se puede repetir.")
    parser.add_argument("--auto", action="store_true", help="Descarga e importa los boletines posteriores al último registrado.")
    parser.add_argument("--subir-cloudflare", action="store_true", help="Sube los fragmentos TWIC actualizados a R2 al finalizar.")
    parser.add_argument("--descargas", default="BaseDatos/twic-descargas", help="Carpeta temporal de ZIP descargados.")
    args = parser.parse_args()
    base = Path(args.base).resolve()
    if not base.is_file():
        parser.error(f"No existe la base de datos: {base}")
    imports: list[tuple[int, Path]] = []
    for value in args.importar:
        if "=" not in value:
            parser.error("--importar debe tener formato NUMERO=PGN_O_ZIP")
        issue_text, path_text = value.split("=", 1)
        path = Path(path_text).resolve()
        if not path.is_file():
            parser.error(f"No existe el PGN/ZIP: {path}")
        imports.append((int(issue_text), path))

    conn = sqlite3.connect(str(base), timeout=120)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=120000")
    conn.execute("""CREATE TABLE IF NOT EXISTS twic_importados (
        issue INTEGER PRIMARY KEY, juegos_pgn INTEGER NOT NULL, nuevas INTEGER NOT NULL,
        completadas INTEGER NOT NULL, duplicadas INTEGER NOT NULL, sha256 TEXT NOT NULL,
        importado_utc TEXT NOT NULL
    )""")
    conn.commit()
    if args.auto:
        latest = ultimo_issue()
        last = conn.execute("SELECT COALESCE(MAX(issue),0) FROM twic_importados").fetchone()[0]
        start = int(last) + 1 if last else latest
        if start <= latest:
            download_dir = Path(args.descargas).resolve()
            for issue in range(start, latest + 1):
                imports.append((issue, descargar_issue(issue, download_dir / f"twic{issue}g.zip")))
    results = []
    changed_shards: set[int] = set()
    for issue, path in imports:
        print(f"TWIC {issue}: leyendo {path.name}…", flush=True)
        # Primero los fragmentos (repetirlos no duplica nada): así un fallo no deja un boletín
        # registrado en la base y ausente de la web.
        changed_shards.update(actualizar_sidecar(issue, path, base.parent))
        results.append(importar_issue(conn, issue, path))
        print(json.dumps(results[-1], ensure_ascii=False), flush=True)
    if args.subir_cloudflare:
        subir_sidecars(base.parent, conn, changed_shards, {issue for issue, _ in imports})
    conn.close()
    if not results:
        print("La base ya está al día con el último boletín disponible.")
    else:
        print(json.dumps({"resultado": results}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
