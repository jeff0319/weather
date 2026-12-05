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
REVERSE_LOCK = threading.Lock()
REVERSE_LAST = 0.0
USER_AGENT = 'WeatherCanvas/1.0 (+https://github.com/jeff0319/weather)'
NOMINATIM_URL = os.environ.get('NOMINATIM_URL', 'https://nominatim.openstreetmap.org/reverse')
HOURLY = 'temperature_2m,apparent_temperature,precipitation,precipitation_probability,cloud_cover,sunshine_duration,wind_speed_10m,wind_gusts_10m,weather_code,is_day,pressure_msl,relative_humidity_2m,wind_direction_10m'


def upstream_url(path, query):
    if path == '/api/search':
        name = query.get('name', [''])[0].strip()
        if not 2 <= len(name) <= 100:
            raise ValueError('请输入至少两个字符的城市名')
        return 'https://geocoding-api.open-meteo.com/v1/search?' + urlencode(dict(name=name, count=8, language='zh', format='json'))
    if path not in ('/api/weather', '/api/air', '/api/reverse'):
        raise ValueError('未知接口')
    lat, lon = float(query.get('lat', [''])[0]), float(query.get('lon', [''])[0])
    if not math.isfinite(lat) or not math.isfinite(lon) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError('无效的经纬度')
    if path == '/api/air':
        return 'https://air-quality-api.open-meteo.com/v1/air-quality?' + urlencode(dict(latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto', past_days=3, forecast_days=7, hourly='us_aqi,pm10,pm2_5', current='us_aqi,pm10,pm2_5'))
    if path == '/api/reverse':
        return NOMINATIM_URL + '?' + urlencode(dict(lat=round(lat, 4), lon=round(lon, 4), format='geocodejson', addressdetails=1, zoom=18, **{'accept-language': 'zh-CN,zh,en'}))
    return 'https://api.open-meteo.com/v1/forecast?' + urlencode(dict(latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto', forecast_days=7, past_days=3, wind_speed_unit='ms', hourly=HOURLY, current='temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m,precipitation,cloud_cover', daily='temperature_2m_max,temperature_2m_min,weather_code,precipitation_sum,precipitation_probability_max,sunrise,sunset,sunshine_duration,uv_index_max,wind_direction_10m_dominant'))


def cached_fetch(url, reverse=False):
    global REVERSE_LAST
    ttl = 86400 if reverse else 600
    def cached():
        with LOCK:
            item = CACHE.get(url)
        return item[1] if item and time.monotonic() - item[0] < ttl else None
    result = cached()
    if result is not None:
        return result
    def fetch():
        with urlopen(Request(url, headers={'User-Agent': USER_AGENT}), timeout=20) as response:
            data = json.load(response)
        with LOCK:
            if len(CACHE) >= 256:
                CACHE.pop(next(iter(CACHE)))
            CACHE[url] = (time.monotonic(), data)
        return data
    if not reverse:
        return fetch()
    with REVERSE_LOCK:
        result = cached()
        if result is not None:
            return result
        time.sleep(max(0, 1.05 - (time.monotonic() - REVERSE_LAST)))
        REVERSE_LAST = time.monotonic()
        return fetch()


def address_fields(data):
    if data.get('features'):
        geo = data['features'][0].get('properties', {}).get('geocoding', {})
        admin = geo.get('admin', {})
        china = geo.get('country_code') == 'cn'
        city = (admin.get('level5') if china else None) or geo.get('city') or geo.get('town') or geo.get('village') or geo.get('county') or '我的位置'
        district = (admin.get('level6') if china else None) or geo.get('district') or geo.get('county') or ''
        road = geo.get('street') or (geo.get('name') if geo.get('type') == 'street' else '') or ''
        street = ' · '.join(dict.fromkeys(part for part in [admin.get('level8') if china else None, road] if part and part != district))
        return dict(name=city, admin1=geo.get('state') or '', country=geo.get('country') or '', district=district, street=street)
    address = data.get('address', {})
    return dict(name=address.get('city') or address.get('town') or address.get('municipality') or address.get('village') or address.get('county') or '我的位置',
                admin1=address.get('state') or address.get('province') or '', country=address.get('country') or '',
                district=address.get('city_district') or address.get('district') or address.get('borough') or address.get('suburb') or address.get('county') or '',
                street=address.get('road') or address.get('pedestrian') or address.get('neighbourhood') or '')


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
            data = cached_fetch(url, reverse=parsed.path == '/api/reverse')
            self.respond(200, address_fields(data) if parsed.path == '/api/reverse' else data)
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
