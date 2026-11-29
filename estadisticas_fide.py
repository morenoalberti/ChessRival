"""Consulta en FIDE el ELO por ritmo y los resultados por color del perfil."""
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlencode
from urllib.request import Request, urlopen


_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'
_cache = {}
_lock = threading.Lock()
_TTL = 3600


class EstadisticasNoDisponibles(Exception):
    pass


def _leer(url, cabeceras=None, max_bytes=4 * 1024 * 1024):
    headers = {'User-Agent': _UA, 'Accept': '*/*', 'Cache-Control': 'no-cache'}
    headers.update(cabeceras or {})
    req = Request(url, headers=headers)
    with urlopen(req, timeout=8) as response:
        data = response.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise EstadisticasNoDisponibles('La respuesta de FIDE supera el tamaño permitido.')
    return data


def _rating(html, clase):
    match = re.search(
        re.escape(clase) + r'[^\"]*"[^>]*>[\s\S]*?<p>([^<]+)</p>', html, re.I
    )
    value = match.group(1).strip() if match else ''
    return value if value.isdigit() else ''


def _numero(fila, campo):
    try:
        return max(0, int(fila.get(campo, 0)))
    except (TypeError, ValueError):
        return 0


def _bloque(titulo, sufijo, elo, fila):
    def color(prefijo):
        total = _numero(fila, f'{prefijo}_total{sufijo}')
        victorias = min(total, _numero(fila, f'{prefijo}_win_num{sufijo}'))
        tablas = min(total - victorias, _numero(fila, f'{prefijo}_draw_num{sufijo}'))
        return {
            'total': total,
            'victorias': victorias,
            'tablas': tablas,
            'derrotas': max(0, total - victorias - tablas),
        }
    return {'titulo': titulo, 'elo': elo, 'blancas': color('white'), 'negras': color('black')}


def obtener(id_fide):
    if not isinstance(id_fide, str) or not re.fullmatch(r'[1-9][0-9]{0,11}', id_fide):
        raise EstadisticasNoDisponibles('ID FIDE no válido.')
    now = time.monotonic()
    with _lock:
        item = _cache.get(id_fide)
        if item and now - item[0] < _TTL:
            return item[1]

    stamp = str(time.time_ns())
    perfil_url = f'https://ratings.fide.com/profile/{id_fide}/statistics?_={stamp}'
    ajax_url = 'https://ratings.fide.com/a_data_stats.php?' + urlencode({'id1': id_fide, 'id2': 0, '_': stamp})
    referer = f'https://ratings.fide.com/profile/{id_fide}/statistics'
    # FIDE expone el perfil y los resultados en dos URLs independientes; pídelo a la vez
    # para que un endpoint lento no alargue también la respuesta del otro.
    with ThreadPoolExecutor(max_workers=2) as pool:
        perfil_futuro = pool.submit(_leer, perfil_url)
        datos_futuro = pool.submit(_leer, ajax_url, {
            'Referer': referer,
            'X-Requested-With': 'XMLHttpRequest',
        }, 1024 * 1024)
        html = perfil_futuro.result().decode('utf-8-sig', errors='replace')
        raw = datos_futuro.result().decode('utf-8-sig', errors='replace').strip()
    try:
        datos = json.loads(raw)
    except (json.JSONDecodeError, TypeError) as ex:
        raise EstadisticasNoDisponibles('FIDE devolvió estadísticas en un formato inesperado.') from ex
    if not isinstance(datos, list) or not datos or not isinstance(datos[0], dict):
        raise EstadisticasNoDisponibles('FIDE no publicó resultados para este perfil.')

    fila = datos[0]
    if not any(_numero(fila, campo) for campo in ('white_total', 'black_total')):
        raise EstadisticasNoDisponibles('FIDE no devolvió resultados por color para este perfil.')
    elos = {
        'Standard': _rating(html, 'profile-standart'),
        'Rapid': _rating(html, 'profile-rapid'),
        'Blitz': _rating(html, 'profile-blitz'),
    }
    resultado = {
        'bloques': [
            _bloque('Total', '', '', fila),
            _bloque('Standard', '_std', elos['Standard'], fila),
            _bloque('Rapid', '_rpd', elos['Rapid'], fila),
            _bloque('Blitz', '_blz', elos['Blitz'], fila),
        ],
        'elos': {k.lower(): v for k, v in elos.items()},
        'fuente': 'FIDE',
        'parcial': False,
    }
    with _lock:
        _cache[id_fide] = (now, resultado)
        while len(_cache) > 128:
            _cache.pop(next(iter(_cache)))
    return resultado
