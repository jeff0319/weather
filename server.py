"""Dependency-free weather server with a bounded Open-Meteo proxy."""
import json
import math
import os
import time
import threading
from decimal import Decimal, ROUND_HALF_EVEN, ROUND_CEILING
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
AIR_POLLUTANTS = ('pm2_5', 'pm10', 'sulphur_dioxide', 'nitrogen_dioxide', 'carbon_monoxide', 'ozone')
# HJ 633-2026 table 3: hourly reporting uses the daily PM concentration breakpoints.
CN_BREAKPOINTS = {
    'pm2_5': (0, 35, 60, 115, 150, 250, 350, 500),
    'pm10': (0, 50, 120, 250, 350, 420, 500, 600),
    'sulphur_dioxide': (0, 150, 500, 650, 800),
    'nitrogen_dioxide': (0, 100, 200, 700, 1200, 2340, 3090, 3840),
    'carbon_monoxide': (0, 5, 10, 35, 60, 90, 120, 150),
    'ozone': (0, 160, 200, 300, 400, 800, 1000, 1200),
}
CN_INDEX = (0, 50, 100, 150, 200, 300, 400, 500)


def cn_iaqi(key, value):
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or value < 0:
        return None
    concentration = Decimal(str(value))
    if key == 'carbon_monoxide':
        concentration = (concentration / 1000).quantize(Decimal('0.1'), rounding=ROUND_HALF_EVEN)
    else:
        concentration = concentration.quantize(Decimal('1'), rounding=ROUND_HALF_EVEN)
    points = CN_BREAKPOINTS[key]
    if concentration >= points[-1]:
        return CN_INDEX[len(points) - 1]
    for i in range(1, len(points)):
        if concentration <= points[i]:
            result = (concentration - points[i - 1]) * (CN_INDEX[i] - CN_INDEX[i - 1]) / (points[i] - points[i - 1]) + CN_INDEX[i - 1]
            return int(result.to_integral_value(rounding=ROUND_CEILING))


def cn_aqi(values):
    indices = [cn_iaqi(key, values.get(key)) for key in AIR_POLLUTANTS]
    valid = [value for value in indices if value is not None]
    if not valid or (len(valid) < len(indices) and max(valid) <= 100):
        return None
    return max(1, min(500, max(valid)))


def add_cn_aqi(data):
    result = dict(data)
    hourly = dict(data.get('hourly', {}))
    hourly['cn_aqi'] = [cn_aqi({key: hourly.get(key, [])[i] if i < len(hourly.get(key, [])) else None for key in AIR_POLLUTANTS}) for i in range(len(hourly.get('time', [])))]
    result['hourly'] = hourly
    result['current'] = dict(data.get('current', {}))
    result['current']['cn_aqi'] = cn_aqi(result['current'])
    result['aqi_standard'] = 'HJ 633-2026; hourly; model estimate'
    return result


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
        return 'https://air-quality-api.open-meteo.com/v1/air-quality?' + urlencode(dict(latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto', past_days=3, forecast_days=7, hourly=','.join(AIR_POLLUTANTS), current=','.join(AIR_POLLUTANTS)))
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
            if parsed.path == '/api/air':
                data = add_cn_aqi(data)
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
