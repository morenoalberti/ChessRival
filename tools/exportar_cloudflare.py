"""Prepara las bases SQLite de ChessRival en fragmentos consultables desde un Worker y R2.

    python tools/exportar_cloudflare.py BaseDatos/Basedatos.sqlite BaseDatos/Aperturas.sqlite BaseDatos/cloudflare-export

El resultado se mantiene local. No lo sube a Cloudflare; la subida se realiza por separado.
"""
import argparse
import heapq
import gzip
import hashlib
import json
import os
import shutil
import sqlite3
import struct
import sys
import time
import unicodedata
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import mega_sqlite

MEGA_SHARDS = 256
BOOK_BITS = 11
BOOK_SHARDS = 1 << BOOK_BITS
BOOK_SIGNATURE_MAX = 23


def uri(path):
    return Path(path).resolve().as_uri() + "?mode=ro"


def sha_name(name):
    # Conserva la lógica de búsqueda por palabras de mega_sqlite y permite cualquier orden de nombre/apellidos.
    if not name.isascii():
        name = "".join(c for c in unicodedata.normalize("NFD", name) if not unicodedata.category(c).startswith("M"))
    words = set()
    for word in __import__("re").sub(r"[\W\d_]+", " ", name.lower()).split():
        for pair in ("ij", "iy", "ii", "yi", "yj", "yy"):
            word = word.replace(pair, "i")
        words.add(word.replace("y", "i"))
    canonical = " ".join(sorted(words))
    return hashlib.sha256(canonical.encode("utf-8")).digest()


def new_dir(root, name):
    path = root / name
    path.mkdir(parents=True, exist_ok=True)
    return path


def write_mega(source, root):
    started = time.time()
    db = sqlite3.connect(uri(source), uri=True)
    db.execute("PRAGMA cache_size=-65536")
    names = new_dir(root, "mega/name")
    fide_dir = new_dir(root, "mega/fide")
    data_dir = new_dir(root, "mega/data")
    index_dir = new_dir(root, "mega/index")
    data_files = [open(data_dir / f"{n:03x}.bin", "wb") for n in range(MEGA_SHARDS)]
    index_files = [open(index_dir / f"{n:03x}.bin", "wb") for n in range(MEGA_SHARDS)]
    offsets = [0] * MEGA_SHARDS
    names_by_shard = [[] for _ in range(256)]
    fide_by_shard = [[] for _ in range(MEGA_SHARDS)]
    san = dict(db.execute("SELECT id, san FROM san"))
    players = db.execute("SELECT id,nombre,fide_id FROM jugadores ORDER BY id").fetchall()
    info = dict(db.execute("SELECT clave,valor FROM info"))
    exported = 0
    written_ids = set()
    max_candidates = 330

    def finish(player_id, row_entries, count, no_readable):
        nonlocal exported
        shard = player_id % MEGA_SHARDS
        payload = gzip.compress(json.dumps({"candidatas": count, "noLegibles": no_readable, "partidas": row_entries}, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), compresslevel=6, mtime=0)
        offset = offsets[shard]
        data_files[shard].write(payload)
        index_files[shard].write(struct.pack(">QQI", player_id, offset, len(payload)))
        offsets[shard] += len(payload)
        exported += 1
        written_ids.add(player_id)
        return offset

    def grupos(columna, indice, color):
        # Estos índices están ordenados por jugador y fecha; recorremos todas las partidas en secuencia,
        # manteniendo solo las 330 más recientes de cada jugador en memoria.
        cursor = db.execute(f"SELECT {columna},id,fecha FROM partidas INDEXED BY {indice} ORDER BY {columna},fecha,id")
        current_id, count, heap = None, 0, []
        for player_id, game_id, date in cursor:
            if player_id != current_id:
                if current_id is not None:
                    yield current_id, count, [(d, i, color) for d, i in sorted(heap, reverse=True)]
                current_id, count, heap = player_id, 0, []
            count += 1
            key = (str(date).replace("?", "0"), game_id)
            if len(heap) < max_candidates:
                heapq.heappush(heap, key)
            elif key > heap[0]:
                heapq.heapreplace(heap, key)
        if current_id is not None:
            yield current_id, count, [(d, i, color) for d, i in sorted(heap, reverse=True)]

    blanco = iter(grupos("blancas", "partidas_blancas", "B"))
    negro = iter(grupos("negras", "partidas_negras", "N"))
    wb, bn = next(blanco, None), next(negro, None)
    batch = []

    def vaciar_batch():
        nonlocal exported, batch
        if not batch:
            return
        ids = sorted({game_id for _, _, games in batch for _, game_id, _ in games})
        details = {}
        for start in range(0, len(ids), 15000):
            part = ids[start:start + 15000]
            placeholders = ",".join("?" for _ in part)
            sql = f"""SELECT p.id,p.fecha,b.nombre,n.nombre,p.resultado,p.elo_blancas,p.elo_negras,
                t.evento,t.sitio,p.ronda,p.eco,p.fen,b.fide_id,n.fide_id,p.jugadas
                FROM partidas p JOIN jugadores b ON b.id=p.blancas JOIN jugadores n ON n.id=p.negras
                JOIN torneos t ON t.id=p.torneo WHERE p.id IN ({placeholders})"""
            details.update((row[0], row) for row in db.execute(sql, part))
        for player_id, count, games in batch:
            games.sort(reverse=True)
            entries, unreadable = [], 0
            for _, game_id, color in games:
                row = details.get(game_id)
                if not row or not row[-1]:
                    unreadable += 1
                    continue
                try:
                    moves = list(mega_sqlite.decodificar(row[-1], san))
                except (KeyError, IndexError, TypeError):
                    unreadable += 1
                    continue
                if "--" in moves:
                    unreadable += 1
                    continue
                entries.append({"pgn": mega_sqlite._pgn(row[1:14], moves), "color": color})
                if len(entries) >= 300:
                    break
            finish(player_id, entries, count, unreadable)
            if exported % 25000 == 0:
                print(f"Mega: {exported:,}/{len(players):,} jugadores · {time.time()-started:.0f}s", flush=True)
        batch = []

    processed = 0
    while wb or bn:
        pid = min(wb[0] if wb else 1 << 63, bn[0] if bn else 1 << 63)
        count, games = 0, []
        if wb and wb[0] == pid:
            count += wb[1]; games.extend(wb[2]); wb = next(blanco, None)
        if bn and bn[0] == pid:
            count += bn[1]; games.extend(bn[2]); bn = next(negro, None)
        batch.append((pid, count, games)); processed += 1
        if len(batch) >= 500:
            vaciar_batch()
        if processed % 25000 == 0:
            print(f"Mega: recorridos {processed:,}/{len(players):,} jugadores · {time.time()-started:.0f}s", flush=True)
    vaciar_batch()

    # Build the name and FIDE indexes from the authoritative player table. Index records are fixed size and hash-sorted.
    # Include every player, even one with no readable games, so searches return an empty result rather than a false miss.
    for player_id, name, fide_id in players:
        digest = sha_name(name)
        names_by_shard[digest[0]].append((digest, player_id))
        if fide_id:
            fide_by_shard[int(fide_id) % MEGA_SHARDS].append((int(fide_id), player_id))
        if player_id not in written_ids:
            finish(player_id, [], 0, 0)
    # El SQL incluye primero los jugadores con partidas y después se añaden los que no tienen ninguna.
    # Ordena cada índice para que el Worker pueda localizar un ID mediante búsqueda binaria.
    for f in index_files:
        f.close()
    for path in index_dir.glob("*.bin"):
        with open(path, "rb") as f:
            records = [f.read(20) for _ in range(path.stat().st_size // 20)]
        records.sort(key=lambda rec: rec[:8])
        with open(path, "wb") as f:
            f.writelines(records)
    for shard, rows in enumerate(names_by_shard):
        rows.sort()
        with open(names / f"{shard:02x}.bin", "wb") as f:
            for digest, player_id in rows:
                f.write(digest)
                f.write(struct.pack(">Q", player_id))
    for shard, rows in enumerate(fide_by_shard):
        rows.sort()
        with open(fide_dir / f"{shard:03x}.bin", "wb") as f:
            for fide_id, player_id in rows:
                f.write(struct.pack(">QQ", fide_id, player_id))
    for f in data_files:
        f.close()
    db.close()
    return {"jugadores": len(players), "partidas": int(info.get("guardadas", 0)), "origen": info.get("origen", "Base de datos"), "segundos": round(time.time()-started, 1)}


def book_shard(signature):
    # 8 high bits from byte 0 and 3 high bits from byte 1.
    if len(signature) < 2:
        raise ValueError("La firma de posición no contiene los bytes del prefijo del fragmento.")
    return (signature[0] << 3) | (signature[1] >> 5)


def write_book(source, root):
    started = time.time()
    db = sqlite3.connect(uri(source), uri=True)
    index_dir, data_dir = new_dir(root, "book/index"), new_dir(root, "book/data")
    seen = 0
    current = None
    idx = data = None
    offset = 0
    for signature, moves, games, wins, losses, draws in db.execute("SELECT firma,jugadas,partidas,ganadas,perdidas,tablas FROM posiciones ORDER BY firma"):
        signature = bytes(signature)
        shard = book_shard(signature)
        if shard != current:
            if idx:
                idx.close(); data.close()
            current = shard
            idx = open(index_dir / f"{shard:03x}.bin", "wb")
            data = open(data_dir / f"{shard:03x}.bin", "wb")
            offset = 0
        moves = bytes(moves)
        record = bytes((len(moves),)) + moves + struct.pack(">IIII", games, wins, losses, draws)
        data.write(record)
        if len(signature) > BOOK_SIGNATURE_MAX:
            raise ValueError(f"Firma de posición demasiado larga: {len(signature)}")
        idx.write(bytes((len(signature),)) + signature.ljust(BOOK_SIGNATURE_MAX, b"\0") + struct.pack(">IH", offset, len(record)))
        offset += len(record)
        seen += 1
        if seen % 2_000_000 == 0:
            print(f"Libro: {seen:,}/24,643,475 posiciones · {time.time()-started:.0f}s", flush=True)
    if idx:
        idx.close(); data.close()
    db.close()
    return {"posiciones": seen, "segundos": round(time.time()-started, 1)}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("mega")
    parser.add_argument("libro")
    parser.add_argument("destino")
    args = parser.parse_args()
    root = Path(args.destino).resolve()
    if root.exists() and any(root.iterdir()):
        sys.exit(f"La carpeta de destino no está vacía: {root}")
    root.mkdir(parents=True, exist_ok=True)
    started = time.time()
    mega = write_mega(args.mega, root)
    book = write_book(args.libro, root)
    manifest = {"version": 1, "mega": mega, "libro": book, "generado": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    (root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    total = sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
    print(json.dumps({"manifest": manifest, "bytes": total, "gb": round(total / 1e9, 3), "segundos": round(time.time()-started, 1)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
