"""Descarga los nuevos boletines TWIC y sincroniza sus partidas a Cloudflare R2.

Se ejecuta desde GitHub Actions, sin depender del PC local ni de la SQLite grande.
Requiere las variables R2_ACCOUNT_ID, R2_ACCESS_KEY_ID y R2_SECRET_ACCESS_KEY.
"""
from __future__ import annotations

import concurrent.futures
import gzip
import hashlib
import io
import json
import os
import re
import sys
import urllib.request
import zipfile
from collections import defaultdict

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

sys.path.insert(0, os.path.dirname(__file__))
from mega_a_sqlite import leer_partidas, linea_principal

ARCHIVO_TWIC = "https://theweekinchess.com/twic"
ZIP_TWIC = "https://theweekinchess.com/zips/twic{}g.zip"
BUCKET = "chessrival-bases"
MANIFEST_KEY = "twic/manifest.json"
UA = "ChessRival personal TWIC updater/1.0"


def cliente_r2():
    account = os.environ.get("R2_ACCOUNT_ID", "").strip()
    access = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    if not all((account, access, secret)):
        raise RuntimeError("Faltan los secretos de acceso de R2 en GitHub Actions.")
    return boto3.client(
        "s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
        region_name="auto", aws_access_key_id=access, aws_secret_access_key=secret,
        config=Config(signature_version="s3v4", retries={"max_attempts": 5}),
    )


def get_objeto(s3, key: str) -> bytes | None:
    try:
        return s3.get_object(Bucket=BUCKET, Key=key)["Body"].read()
    except ClientError as ex:
        code = ex.response.get("Error", {}).get("Code", "")
        if code in {"NoSuchKey", "404", "NotFound"}:
            return None
        raise


def obtener_manifest(s3) -> dict:
    raw = get_objeto(s3, MANIFEST_KEY)
    if raw is None:
        raise RuntimeError("No existe el manifiesto TWIC en R2; no se iniciará una importación completa por error.")
    data = json.loads(raw)
    if not isinstance(data.get("ultimaEdicion"), int):
        raise RuntimeError("El manifiesto TWIC de R2 no contiene una última edición válida.")
    return data


def ultima_edicion() -> int:
    request = urllib.request.Request(ARCHIVO_TWIC, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=30) as response:
        html = response.read().decode("utf-8", "replace")
    issues = [int(n) for n in re.findall(r"/zips/twic(\d+)g\.zip", html, re.I)]
    if not issues:
        raise RuntimeError("No pude identificar la última edición en el archivo TWIC.")
    return max(issues)


def descargar_pgn(issue: int) -> str:
    request = urllib.request.Request(ZIP_TWIC.format(issue), headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=120) as response:
        raw = response.read()
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        files = [name for name in archive.namelist() if name.lower().endswith(".pgn")]
        if len(files) != 1:
            raise RuntimeError(f"TWIC {issue}: se esperaba un PGN dentro del ZIP y se encontraron {len(files)}.")
        return archive.read(files[0]).decode("utf-8-sig", "replace")


def fragmentos_pgn(issue: int, pgn: str) -> dict[int, dict[str, list[dict]]]:
    changed: dict[int, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    count = 0
    for headers, movetext in leer_partidas(io.StringIO(pgn)):
        tokens = list(linea_principal(movetext))
        if not tokens:
            continue
        count += 1
        result = headers.get("Result", "*")
        moves = " ".join(tokens)
        move_line = moves + (" " if moves else "") + result
        tags = []
        for name, value in headers.items():
            value = value.replace("\\", "\\\\").replace('"', '\\"')
            tags.append(f'[{name} "{value}"]')
        game_pgn = "\n".join(tags) + "\n\n" + move_line
        key = hashlib.sha256("|".join((
            headers.get("Date", ""), headers.get("WhiteFideId", ""),
            headers.get("BlackFideId", ""), result, move_line,
        )).encode("utf-8")).hexdigest()
        for color, tag in (("B", "WhiteFideId"), ("N", "BlackFideId")):
            fide = headers.get(tag, "")
            if fide.isdigit():
                changed[int(fide) % 256][fide].append({"key": key, "issue": issue, "pgn": game_pgn, "color": color})
    if not count:
        raise RuntimeError(f"TWIC {issue}: el PGN no contiene partidas legibles.")
    print(f"TWIC {issue}: {count} partidas PGN; {len(changed)} fragmentos FIDE afectados.", flush=True)
    return changed


def actualizar_fragmento(s3, shard: int, update: dict[str, list[dict]]) -> None:
    key = f"twic/fide/{shard:03x}.json.gz"
    raw = get_objeto(s3, key)
    if raw is None:
        data = {"players": {}}
    else:
        data = json.loads(gzip.decompress(raw).decode("utf-8"))
    players = data.setdefault("players", {})
    for fide, entries in update.items():
        current = players.setdefault(fide, [])
        known = {item.get("key") for item in current}
        current.extend(item for item in entries if item["key"] not in known)
        current.sort(key=lambda item: (item.get("issue", 0), item.get("key", "")))
    packed = gzip.compress(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), compresslevel=6, mtime=0)
    s3.put_object(Bucket=BUCKET, Key=key, Body=packed, ContentType="application/gzip")


def main() -> None:
    s3 = cliente_r2()
    manifest = obtener_manifest(s3)
    last = manifest["ultimaEdicion"]
    latest = ultima_edicion()
    if latest <= last:
        print(f"TWIC ya está al día (boletín {last}).", flush=True)
        return
    if latest - last > 20:
        raise RuntimeError(f"Hay {latest - last} ediciones pendientes; se cancela por seguridad para revisar el desfase.")

    merged: dict[int, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    processed = list(manifest.get("boletines", []))
    for issue in range(last + 1, latest + 1):
        for shard, players in fragmentos_pgn(issue, descargar_pgn(issue)).items():
            for fide, games in players.items():
                merged[shard][fide].extend(games)
        processed.append(issue)

    def update(item):
        shard, players = item
        actualizar_fragmento(s3, shard, players)
        return shard

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for shard in pool.map(update, merged.items()):
            print(f"R2: fragmento {shard:03x} sincronizado.", flush=True)

    manifest.update({"ultimaEdicion": latest, "boletines": sorted(set(processed)), "fragmentos": 256})
    s3.put_object(Bucket=BUCKET, Key=MANIFEST_KEY,
                  Body=json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
                  ContentType="application/json", CacheControl="no-cache")
    print(f"Actualización TWIC completada hasta el boletín {latest}.", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        raise
