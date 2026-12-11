import json
import os
import shutil
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)

# Roku TV ECP power control (leave ROKU_TV_IP empty to disable)
ROKU_TV_IP = ''          # e.g. '192.168.1.50'
ROKU_HDMI_INPUT = ''     # e.g. 'HDMI1', 'HDMI2', 'HDMI3' (optional; selected on wake)
ROKU_PORT = 8060
ROKU_TIMEZONE = 'America/Chicago'
ROKU_OFF_HOUR = 22       # 10:00 PM local time
ROKU_ON_HOUR = 7         # 7:00 AM local time

STATIC_FILES = {
    '/': 'index.html',
    '/index.html': 'index.html',
    '/admin.html': 'admin.html',
}
STATIC_DIRS = ('css', 'js', 'media')

cache = {}
lock = threading.Lock()

URLS = {
    'metar': (
        'https://aviationweather.gov/api/data/metar'
        '?ids=KHYI,KAUS,KBAZ,KEDC,KGTU,KSSF,KSAT,KT20,K3T5,KGYB&format=json&hours=4'
    ),
    'taf': 'https://aviationweather.gov/api/data/taf?ids=KAUS',
    'forecast': (
        'https://api.open-meteo.com/v1/forecast'
        '?latitude=29.8503&longitude=-97.6724'
        '&hourly=temperature_2m,precipitation_probability,wind_speed_10m,wind_direction_10m'
        '&daily=sunrise,sunset,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
        '&temperature_unit=fahrenheit&wind_speed_unit=kn'
        '&timezone=America%2FChicago&forecast_days=7'
    ),
    'grid': 'https://api.weather.gov/points/29.8503,-97.6724',
    'radar': 'https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json',
    'aloft': (
        'https://api.open-meteo.com/v1/forecast'
        '?latitude=29.8503&longitude=-97.6724'
        '&models=gfs_seamless&wind_speed_unit=kn'
        '&forecast_hours=3&past_hours=1&hourly='
        + ','.join(
            f'{v}_{h}hPa'
            for h in (1000, 975, 950, 925, 900, 850, 800, 750, 700)
            for v in ('wind_speed', 'wind_direction', 'geopotential_height', 'temperature')
        )
    ),
    'sigmet': 'https://aviationweather.gov/api/data/airsigmet?format=geojson',
    'airmet': 'https://aviationweather.gov/api/data/gairmet?format=geojson',
}


def refresh_one(k, url):
    while True:
        try:
            req = urllib.request.Request(
                url,
                headers={
                    'User-Agent': 'LFC-TV clubhouse display',
                    'Accept': 'text/plain' if k == 'taf' else 'application/json',
                },
            )
            with urllib.request.urlopen(req, timeout=20) as r:
                raw = r.read()
                if k == 'taf':
                    data = raw.decode('utf-8', errors='replace').replace('\r\n', '\n').strip()
                elif raw:
                    data = json.loads(raw)
                elif k in ('airmet', 'sigmet') and r.status == 204:
                    data = {'type': 'FeatureCollection', 'features': []}
                else:
                    data = []

            if k == 'grid':
                grid_req = urllib.request.Request(
                    data['properties']['forecastGridData'],
                    headers={
                        'User-Agent': 'LFC-TV clubhouse display',
                        'Accept': 'application/geo+json',
                    },
                )
                with urllib.request.urlopen(grid_req, timeout=25) as r:
                    data = json.load(r)

            if k in ('airmet', 'sigmet') and (
                not isinstance(data, dict)
                or data.get('type') != 'FeatureCollection'
                or not isinstance(data.get('features'), list)
            ):
                raise ValueError('Invalid advisory GeoJSON')

            with lock:
                cache[k] = {'data': data, 'fetched': time.time()}

            delay = {
                'metar': 300,
                'taf': 600,
                'radar': 300,
                'sigmet': 300,
                'airmet': 300,
                'grid': 900,
                'aloft': 1800,
                'forecast': 900,
            }[k]
        except Exception as e:
            print(k, str(e), flush=True)
            delay = 30
            with lock:
                if k in cache:
                    cache[k]['error'] = str(e)
                else:
                    cache[k] = {'error': str(e), 'fetched': 0}

        time.sleep(delay)


def refresh():
    for k, url in URLS.items():
        threading.Thread(target=refresh_one, args=(k, url), daemon=True).start()


def _normalize_roku_input(value):
    raw = (value or '').strip()
    if not raw:
        return ''
    compact = raw.replace(' ', '')
    upper = compact.upper()
    if upper.startswith('INPUTHDMI') and upper[9:].isdigit():
        return f'InputHDMI{upper[9:]}'
    if upper.startswith('HDMI') and upper[4:].isdigit():
        return f'InputHDMI{upper[4:]}'
    if compact.isdigit():
        return f'InputHDMI{compact}'
    return compact


def roku_enabled():
    return bool((ROKU_TV_IP or '').strip())


def roku_keypress(key):
    ip = (ROKU_TV_IP or '').strip()
    if not ip:
        return False
    url = f'http://{ip}:{ROKU_PORT}/keypress/{urllib.parse.quote(key, safe="")}'
    req = urllib.request.Request(url, data=b'', method='POST')
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            r.read()
        print(f'roku keypress {key} -> {ip} OK', flush=True)
        return True
    except Exception as e:
        print(f'roku keypress {key} -> {ip} failed: {e}', flush=True)
        return False


def roku_power_off():
    if not roku_enabled():
        return False
    return roku_keypress('PowerOff')


def roku_power_on():
    if not roku_enabled():
        return False
    ok = roku_keypress('PowerOn')
    hdmi_key = _normalize_roku_input(ROKU_HDMI_INPUT)
    if ok and hdmi_key:
        time.sleep(2)
        roku_keypress(hdmi_key)
    return ok


def roku_power_scheduler():
    if not roku_enabled():
        return
    tz = ZoneInfo(ROKU_TIMEZONE)
    last_off_date = None
    last_on_date = None
    print(
        f'roku scheduler enabled for {ROKU_TV_IP.strip()} '
        f'(off {ROKU_OFF_HOUR:02d}:00, on {ROKU_ON_HOUR:02d}:00 {ROKU_TIMEZONE})',
        flush=True,
    )
    while True:
        now = datetime.now(tz)
        today = now.date()
        if now.hour == ROKU_OFF_HOUR and now.minute < 5 and last_off_date != today:
            if roku_power_off():
                last_off_date = today
        elif now.hour == ROKU_ON_HOUR and now.minute < 5 and last_on_date != today:
            if roku_power_on():
                last_on_date = today
        time.sleep(20)


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.svg': 'image/svg+xml',
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def sendjson(self, data):
        b = json.dumps(data).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def resolve_static_path(self, raw_path):
        path = urllib.parse.unquote(urllib.parse.urlsplit(raw_path).path)
        if path in STATIC_FILES:
            candidate = (ROOT / STATIC_FILES[path]).resolve()
            return candidate if candidate.is_file() else None

        parts = Path(path.lstrip('/')).parts
        if len(parts) >= 2 and parts[0] in STATIC_DIRS:
            base = (ROOT / parts[0]).resolve()
            candidate = (ROOT / Path(*parts)).resolve()
            try:
                candidate.relative_to(base)
            except ValueError:
                return None
            if candidate.is_file():
                return candidate
        return None

    def send_static_file(self, file_path, head_only=False):
        ctype = self.guess_type(str(file_path))
        stat = file_path.stat()
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(stat.st_size))
        self.end_headers()
        if not head_only:
            with file_path.open('rb') as f:
                shutil.copyfileobj(f, self.wfile)

    def do_HEAD(self):
        path = urllib.parse.urlsplit(self.path).path
        if path in ('/api/version', '/api/weather'):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.end_headers()
            return
        file_path = self.resolve_static_path(self.path)
        if file_path is None:
            self.send_error(404, 'File not found')
            return
        self.send_static_file(file_path, head_only=True)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == '/api/version':
            self.sendjson({'version': '2.0'})
        elif path == '/api/weather':
            with lock:
                self.sendjson(cache.copy())
        else:
            file_path = self.resolve_static_path(self.path)
            if file_path is None:
                self.send_error(404, 'File not found')
                return
            self.send_static_file(file_path)


if __name__ == '__main__':
    threading.Thread(target=refresh, daemon=True).start()
    if roku_enabled():
        threading.Thread(target=roku_power_scheduler, daemon=True).start()
    ThreadingHTTPServer(('127.0.0.1', 8780), Handler).serve_forever()
