"""Dependency-free weather server with a bounded Open-Meteo proxy."""
import json
import math
import os
import time
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs, urlencode
from urllib.request import urlopen, Request
from urllib.error import URLError

ROOT = os.path.join(os.path.dirname(__file__), 'public')
CACHE = {}
LOCK = threading.Lock()
HOURLY = 'temperature_2m,apparent_temperature,precipitation,precipitation_probability,cloud_cover,sunshine_duration,wind_speed_10m,wind_gusts_10m,weather_code,is_day,pressure_msl,relative_humidity_2m,wind_direction_10m'


def upstream_url(path, query):
    if path == '/api/search':
        name = query.get('name', [''])[0].strip()
        if not 2 <= len(name) <= 100:
            raise ValueError('请输入至少两个字符的城市名')
        return 'https://geocoding-api.open-meteo.com/v1/search?' + urlencode(dict(name=name, count=8, language='zh', format='json'))
    if path != '/api/weather':
        raise ValueError('未知接口')
    lat, lon = float(query.get('lat', [''])[0]), float(query.get('lon', [''])[0])
    if not math.isfinite(lat) or not math.isfinite(lon) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError('无效的经纬度')
    return 'https://api.open-meteo.com/v1/forecast?' + urlencode(dict(latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto', forecast_days=7, past_days=3, wind_speed_unit='ms', hourly=HOURLY, current='temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m,precipitation,cloud_cover', daily='temperature_2m_max,temperature_2m_min,weather_code,precipitation_sum,precipitation_probability_max,sunrise,sunset,sunshine_duration,uv_index_max,wind_direction_10m_dominant'))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        parsed = urlsplit(self.path)
        if not parsed.path.startswith('/api/'):
            return super().do_GET()
        try:
            url = upstream_url(parsed.path, parse_qs(parsed.query))
        except (ValueError, TypeError):
            return self.respond(400, {'error': '城市名或经纬度无效'})
        try:
            with LOCK:
                cached = CACHE.get(url)
            if cached and time.monotonic() - cached[0] < 600:
                return self.respond(200, cached[1])
            with urlopen(Request(url, headers={'User-Agent': 'WeatherCanvas/1.0'}), timeout=20) as response:
                data = json.load(response)
            with LOCK:
                if len(CACHE) >= 256:
                    CACHE.pop(next(iter(CACHE)))
                CACHE[url] = (time.monotonic(), data)
            self.respond(200, data)
        except (URLError, TimeoutError, OSError, ValueError):
            self.respond(502, {'error': '天气服务暂时不可用，请稍后重试'})

    def respond(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    port = int(os.environ.get('PORT', '8080'))
    print(f'Weather Canvas: http://localhost:{port}', flush=True)
    ThreadingHTTPServer(('0.0.0.0', port), Handler).serve_forever()
