import json
import os
import threading
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)

HOST = "127.0.0.1"
PORT = 8771
USER_AGENT = "LFC-TV clubhouse display"

ALOFT_LEVELS = (1000, 975, 950, 925, 900, 850, 800, 750, 700)
ALOFT_VARS = ("wind_speed", "wind_direction", "geopotential_height", "temperature")
ALOFT_HOURLY = ",".join(
    f"{var}_{level}hPa"
    for level in ALOFT_LEVELS
    for var in ALOFT_VARS
)

URLS = {
    "metar": (
        "https://aviationweather.gov/api/data/metar"
        "?ids=KHYI,KAUS,KBAZ,KEDC,KGTU,KSSF,KSAT&format=json&hours=4"
    ),
    "taf": (
        "https://aviationweather.gov/api/data/taf"
        "?ids=KHYI,KAUS&format=json"
    ),
    "forecast": (
        "https://api.open-meteo.com/v1/forecast"
        "?latitude=29.8503&longitude=-97.6724"
        "&hourly=temperature_2m,precipitation_probability,wind_speed_10m,wind_direction_10m"
        "&daily=sunrise,sunset,temperature_2m_max,temperature_2m_min,precipitation_probability_max"
        "&temperature_unit=fahrenheit&wind_speed_unit=kn"
        "&timezone=America%2FChicago&forecast_days=7"
    ),
    "grid": "https://api.weather.gov/points/29.8503,-97.6724",
    "radar": "https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json",
    "aloft": (
        "https://api.open-meteo.com/v1/forecast"
        "?latitude=29.8503&longitude=-97.6724"
        "&models=gfs_seamless&wind_speed_unit=kn"
        "&forecast_hours=3&past_hours=1"
        f"&hourly={ALOFT_HOURLY}"
    ),
    "sigmet": "https://aviationweather.gov/api/data/airsigmet?format=geojson",
    "airmet": "https://aviationweather.gov/api/data/gairmet?format=geojson",
}

REFRESH_DELAYS = {
    "metar": 60,
    "taf": 300,
    "radar": 300,
    "sigmet": 300,
    "airmet": 300,
    "grid": 900,
    "aloft": 1800,
    "forecast": 900,
}

MEDIA_EXTENSIONS = (".mp4", ".webm", ".jpg", ".jpeg", ".png")

cache = {}
lock = threading.Lock()


def refresh_one(key, url):
    while True:
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "application/json",
                },
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read()
                if raw:
                    data = json.loads(raw)
                elif key in ("airmet", "sigmet") and resp.status == 204:
                    data = {"type": "FeatureCollection", "features": []}
                else:
                    data = []

            if key == "grid":
                grid_req = urllib.request.Request(
                    data["properties"]["forecastGridData"],
                    headers={
                        "User-Agent": USER_AGENT,
                        "Accept": "application/geo+json",
                    },
                )
                with urllib.request.urlopen(grid_req, timeout=25) as resp:
                    data = json.load(resp)

            if key in ("airmet", "sigmet") and (
                not isinstance(data, dict)
                or data.get("type") != "FeatureCollection"
                or not isinstance(data.get("features"), list)
            ):
                raise ValueError("Invalid advisory GeoJSON")

            with lock:
                cache[key] = {"data": data, "fetched": time.time()}

            delay = REFRESH_DELAYS[key]
        except Exception as exc:
            print(key, str(exc), flush=True)
            delay = 30
            with lock:
                if key in cache:
                    cache[key]["error"] = str(exc)
                else:
                    cache[key] = {"error": str(exc), "fetched": 0}

        time.sleep(delay)


def refresh():
    for key, url in URLS.items():
        threading.Thread(target=refresh_one, args=(key, url), daemon=True).start()


class Handler(SimpleHTTPRequestHandler):
    def sendjson(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/api/version":
            self.sendjson({"version": "1.1"})
        elif self.path == "/api/weather":
            with lock:
                self.sendjson(cache.copy())
        elif self.path == "/api/media":
            files = [
                p.name
                for p in sorted((ROOT / "media").iterdir())
                if p.suffix.lower() in MEDIA_EXTENSIONS
            ]
            self.sendjson(files)
        elif self.path == "/api/announcements":
            self.sendjson((ROOT / "announcements.txt").read_text())
        else:
            super().do_GET()

    def do_POST(self):
        if (
            self.path != "/api/announcements"
            or self.headers.get("Origin") != f"http://{HOST}:{PORT}"
        ):
            self.send_error(403)
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            assert 0 < length < 20000
            text = json.loads(self.rfile.read(length))
            assert isinstance(text, str)
            (ROOT / "announcements.txt").write_text(text)
            self.sendjson({"ok": True})
        except Exception:
            self.send_error(400)


if __name__ == "__main__":
    threading.Thread(target=refresh, daemon=True).start()
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
