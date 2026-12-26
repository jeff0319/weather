"""Dependency-free weather server with bounded upstream caches."""
import cnemc
import forecasts
import datetime
import email.utils
import gzip
import json
import math
import os
import time
import threading
from decimal import Decimal, ROUND_HALF_EVEN
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from http.client import HTTPException
from urllib.parse import urlsplit, parse_qs, urlencode
from urllib.request import urlopen, Request
from urllib.error import URLError

ROOT = os.path.join(os.path.dirname(__file__), 'public')
ENV_PATH = os.path.join(os.path.dirname(__file__), '.env')
CACHE = {}


def load_dotenv(path=ENV_PATH):
    """Load KEY=VALUE pairs from a local .env file without overriding existing env vars."""
    try:
        with open(path, 'r', encoding='utf-8-sig') as f:
            lines = f.readlines()
    except OSError:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        key = key.strip()
        if key.startswith('export '):
            key = key[7:].strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value
INFLIGHT = {}
STATIC_GZIP_CACHE = {}
LOCK = threading.Lock()
REVERSE_LOCK = threading.Lock()
REVERSE_LAST = 0.0
USER_AGENT = 'WeatherCanvas/1.0 (+https://github.com/jeff0319/weather)'
HOURLY = 'temperature_2m,apparent_temperature,precipitation,rain,showers,snowfall,precipitation_probability,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,sunshine_duration,uv_index,wind_speed_10m,wind_gusts_10m,weather_code,is_day,pressure_msl,relative_humidity_2m,wind_direction_10m'
# Use instantaneous radiation to match the timestamps of the cloud layers.
HOURLY += ',direct_radiation_instant,shortwave_radiation_instant,terrestrial_radiation_instant'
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
CN_SCALED_BREAKPOINTS = {
    key: tuple(p * 10 for p in pts) if key == 'carbon_monoxide' else pts
    for key, pts in CN_BREAKPOINTS.items()
}
CN_INDEX = (0, 50, 100, 150, 200, 300, 400, 500)
GZIP_EXTENSIONS = ('.html', '.css', '.js', '.svg', '.json', '.txt')


class AddressServiceError(Exception):
    pass


def amap_key():
    key = os.environ.get('AMAP_KEY', '').strip()
    if not key:
        raise AddressServiceError('未配置高德 AMAP_KEY，请在服务器 .env 中设置 Web 服务 API Key')
    return key


def cn_iaqi(key, value):
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or value < 0:
        return None
    if key == 'carbon_monoxide':
        c = int((Decimal(str(value)) / 100).to_integral_value(rounding=ROUND_HALF_EVEN)) if isinstance(value, float) else round(Decimal(value) / 100)
    else:
        c = int(Decimal(str(value)).to_integral_value(rounding=ROUND_HALF_EVEN)) if isinstance(value, float) else value
    points = CN_SCALED_BREAKPOINTS[key]
    if c >= points[-1]:
        return CN_INDEX[len(points) - 1]
    for i in range(1, len(points)):
        hi = points[i]
        if c <= hi:
            lo = points[i - 1]
            return CN_INDEX[i - 1] + -(-((c - lo) * (CN_INDEX[i] - CN_INDEX[i - 1])) // (hi - lo))


def _combine_iaqi(indices):
    valid = [value for value in indices if value is not None]
    if not valid or (len(valid) < len(AIR_POLLUTANTS) and max(valid) <= 100):
        return None
    return max(1, min(500, max(valid)))


def cn_aqi(values):
    return _combine_iaqi([cn_iaqi(key, values.get(key)) for key in AIR_POLLUTANTS])


def add_cn_aqi(data):
    result = dict(data)
    hourly = dict(data.get('hourly', {}))
    n = len(hourly.get('time', ()))
    iaqi_cols = [
        [cn_iaqi(key, col[i]) if i < len(col) else None for i in range(n)]
        for key, col in ((k, hourly.get(k, ())) for k in AIR_POLLUTANTS)
    ]
    hourly['cn_aqi'] = [_combine_iaqi(row) for row in zip(*iaqi_cols)] if n else []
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
        return 'https://restapi.amap.com/v3/geocode/geo?' + urlencode(dict(key=amap_key(), address=name, output='JSON'))
    if path not in ('/api/weather', '/api/air', '/api/reverse', '/api/models'):
        raise ValueError('未知接口')
    lat, lon = float(query.get('lat', [''])[0]), float(query.get('lon', [''])[0])
    if not math.isfinite(lat) or not math.isfinite(lon) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError('无效的经纬度')
    if path == '/api/models':
        # Independent from the main forecast: only fetched when the panel opens.
        return 'https://api.open-meteo.com/v1/forecast?' + urlencode(dict(
            latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto',
            forecast_days=7, wind_speed_unit='ms', models=','.join(forecasts.MODELS),
            hourly=forecasts.COMPARISON_FIELDS,
            daily='temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max'))
    if path == '/api/air':
        return 'https://air-quality-api.open-meteo.com/v1/air-quality?' + urlencode(dict(latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto', past_days=3, forecast_days=7, hourly=','.join(AIR_POLLUTANTS), current=','.join(AIR_POLLUTANTS)))
    if path == '/api/reverse':
        return 'https://restapi.amap.com/v3/assistant/coordinate/convert?' + urlencode(dict(key=amap_key(), locations=f'{lon:.6f},{lat:.6f}', coordsys='gps', output='JSON'))
    return 'https://api.open-meteo.com/v1/forecast?' + urlencode(dict(latitude=round(lat, 4), longitude=round(lon, 4), timezone='auto', forecast_days=7, past_days=3, wind_speed_unit='ms', hourly=HOURLY, current='temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,wind_gusts_10m,relative_humidity_2m,precipitation,rain,showers,snowfall,cloud_cover', daily='temperature_2m_max,temperature_2m_min,weather_code,precipitation_sum,precipitation_probability_max,sunrise,sunset,sunshine_duration,uv_index_max,wind_direction_10m_dominant,wind_gusts_10m_max'))


def cached_fetch(url, reverse=False, *, ttl=600, timeout=20, headers=None):
    global REVERSE_LAST
    if reverse:
        ttl = 86400
    def cached():
        with LOCK:
            item = CACHE.get(url)
            if item and time.monotonic() - item[0] < ttl:
                CACHE[url] = CACHE.pop(url)
                return item[1]
        return None
    result = cached()
    if result is not None:
        return result
    def fetch():
        request = Request(url, headers={'User-Agent': USER_AGENT})
        for key, value in (headers or {}).items():
            request.add_unredirected_header(key, value)
        with urlopen(request, timeout=timeout) as response:
            if headers and response.headers.get('Content-Encoding', '').lower() == 'gzip':
                data = json.loads(gzip.decompress(response.read()))
            else:
                data = json.load(response)
        if isinstance(data, dict) and data.get('status') == '0':
            code = data.get('infocode')
            message = {'10001': '高德 Key 无效，请检查 Web 服务 API Key', '10003': '高德接口调用额度已用完', '10004': '高德接口调用过于频繁，请稍后重试', '10005': '高德 Key 的 IP 白名单限制了当前服务器', '10009': '高德 Key 的服务类型不匹配，请使用 Web 服务 API Key'}.get(code, '高德地址服务请求失败，请检查 Key、权限及配额')
            raise AddressServiceError(message)
        now_mono = time.monotonic()
        with LOCK:
            CACHE.pop(url, None)
            if len(CACHE) >= 256:
                expired = next((k for k, (t, _) in CACHE.items() if now_mono - t >= 86400), None)
                CACHE.pop(expired if expired is not None else next(iter(CACHE)))
            CACHE[url] = (now_mono, data)
        return data
    if not reverse:
        with LOCK:
            item = CACHE.get(url)
            if item and time.monotonic() - item[0] < ttl:
                CACHE[url] = CACHE.pop(url)
                return item[1]
            event = INFLIGHT.get(url)
            is_leader = event is None
            if is_leader:
                event = threading.Event()
                INFLIGHT[url] = event
        if not is_leader:
            event.wait(timeout=timeout + 2)
            result = cached()
            if result is not None:
                return result
            # Leader failed or timed out; fall through to perform a direct attempt.
        try:
            return fetch()
        except (OSError, HTTPException, ValueError) as error:
            # CNEMC timestamps are checked again before serving a cached reading.
            if url.startswith(cnemc.BASE):
                with LOCK:
                    previous = CACHE.get(url)
                if previous:
                    return previous[1]
                raise ValueError('CNEMC unavailable') from error
            raise
        finally:
            if is_leader:
                with LOCK:
                    INFLIGHT.pop(url, None)
                    event.set()
    with REVERSE_LOCK:
        result = cached()
        if result is not None:
            return result
        time.sleep(max(0, 1.05 - (time.monotonic() - REVERSE_LAST)))
        REVERSE_LAST = time.monotonic()
        return fetch()


def address_fields(data):
    address = data.get('regeocode', {}).get('addressComponent', {})
    def text(value):
        return value if isinstance(value, str) else ''
    province = text(address.get('province'))
    district = text(address.get('district'))
    city = text(address.get('city')) or (province if province in ('北京市', '上海市', '天津市', '重庆市') else district) or province or '我的位置'
    number = address.get('streetNumber')
    number = number if isinstance(number, dict) else {}
    road = text(number.get('street')) + text(number.get('number'))
    street = ' · '.join(dict.fromkeys(part for part in [text(address.get('township')), road] if part and part != district))
    return dict(name=city, admin1=province, country=text(address.get('country')), adcode=text(address.get('adcode')),
                district=district, street=street, addressProvider='amap')


def amap_reverse(converted):
    location = converted.get('locations', '')
    try:
        lon, lat = map(float, location.split(','))
        if not math.isfinite(lat) or not math.isfinite(lon) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError()
    except (ValueError, AttributeError):
        raise AddressServiceError('高德坐标转换失败，请稍后重试') from None
    url = 'https://restapi.amap.com/v3/geocode/regeo?' + urlencode(dict(key=amap_key(), location=f'{lon:.6f},{lat:.6f}', extensions='base', radius=1000, output='JSON'))
    data = cached_fetch(url, reverse=True, timeout=4)
    if not isinstance(data.get('regeocode'), dict):
        raise AddressServiceError('高德未返回地址，请稍后重试')
    address = address_fields(data)
    if address['name'] == '我的位置':
        raise AddressServiceError('高德未返回有效地址')
    return address


def gcj_to_wgs(lon, lat):
    """Approximate inverse for weather-grid queries; adapted from wandergis/coordtransform.

    The MIT License (MIT). Copyright (c) 2015 记忆的残骸.
    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:
    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.
    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE. Source: https://github.com/wandergis/coordtransform
    """
    if not (73.66 < lon < 135.05 and 3.86 < lat < 53.55):
        return lon, lat
    x, y, pi = lon - 105, lat - 35, math.pi
    common = (20 * math.sin(6 * x * pi) + 20 * math.sin(2 * x * pi)) * 2 / 3
    dlat = -100 + 2*x + 3*y + .2*y*y + .1*x*y + .2*math.sqrt(abs(x)) + common
    dlat += (20*math.sin(y*pi) + 40*math.sin(y*pi/3))*2/3
    dlat += (160*math.sin(y*pi/12) + 320*math.sin(y*pi/30))*2/3
    dlon = 300 + x + 2*y + .1*x*x + .1*x*y + .1*math.sqrt(abs(x)) + common
    dlon += (20*math.sin(x*pi) + 40*math.sin(x*pi/3))*2/3
    dlon += (150*math.sin(x*pi/12) + 300*math.sin(x*pi/30))*2/3
    rad = lat*pi/180
    magic = 1 - .00669342162296594323 * math.sin(rad)**2
    dlat = dlat*180/((6378245*(1-.00669342162296594323))/(magic*math.sqrt(magic))*pi)
    dlon = dlon*180/(6378245/math.sqrt(magic)*math.cos(rad)*pi)
    return lon-dlon, lat-dlat


def search_fields(data):
    results, seen = [], set()
    for item in data.get('geocodes', []):
        location = item.get('location')
        try:
            lon, lat = map(float, location.split(','))
            if not math.isfinite(lon) or not math.isfinite(lat) or not (-180 <= lon <= 180 and -90 <= lat <= 90):
                continue
        except (ValueError, AttributeError):
            continue
        def text(key):
            return item.get(key) if isinstance(item.get(key), str) else ''
        province, district = text('province'), text('district')
        name = text('city') or (province if province in ('北京市', '上海市', '天津市', '重庆市') else district) or province
        label = text('formatted_address') or ' · '.join(filter(None, [text('province'), name, text('district')]))
        identity = (text('adcode'), location, label)
        if not name or identity in seen:
            continue
        seen.add(identity)
        lon, lat = gcj_to_wgs(lon, lat)
        results.append(dict(name=name, admin1=text('province'), country=text('country') or '中国', district=text('district'), street=text('street'), label=label, latitude=lat, longitude=lon, adcode=text('adcode'), source='amap'))
        if len(results) >= 8:
            break
    return {'results': results}


def location_text(item, key):
    value = item.get(key)
    return value.strip() if isinstance(value, str) else ''


CITY_NAMES = {
    'jp': {'東京': '东京', 'tokyo': '东京', 'ōsaka': '大阪', 'osaka': '大阪', 'kyoto': '京都'},
    'gb': {'london': '伦敦', '倫敦': '伦敦', 'greater london': '伦敦', '大伦敦': '伦敦'},
    'us': {'new york': '纽约', 'new york city': '纽约', '紐約': '纽约',
           'los angeles': '洛杉矶', 'san francisco': '旧金山'},
    'fr': {'paris': '巴黎'},
    'de': {'berlin': '柏林'},
    'kr': {'seoul': '首尔', '서울': '首尔'},
    'sg': {'singapore': '新加坡'},
}


def city_name(code, name):
    return CITY_NAMES.get(code, {}).get(name.casefold(), name)


def global_search(name):
    # GeoNames indexes Japan's capital as 東京. Simplified 东京 only matches villages in China.
    if name == '东京':
        name = 'Tokyo'
    url = 'https://geocoding-api.open-meteo.com/v1/search?' + urlencode(
        dict(name=name, count=8, language='zh', format='json'))
    data = cached_fetch(url, timeout=6)
    results = []
    for item in data.get('results', []):
        if not isinstance(item, dict):
            continue
        city = city_name(location_text(item, 'country_code').lower(), location_text(item, 'name'))
        try:
            lat, lon = float(item['latitude']), float(item['longitude'])
        except (KeyError, TypeError, ValueError):
            continue
        if not city or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        region = location_text(item, 'admin1')
        country = location_text(item, 'country') or location_text(item, 'country_code')
        label = ' · '.join(dict.fromkeys(filter(None, [city, region, country])))
        results.append(dict(name=city, admin1=region, country=country, label=label,
                            latitude=lat, longitude=lon, source='open-meteo',
                            district='', street='', adcode=''))
    return {'results': results}


def geoapify_reverse(query, key):
    # Always use the original GPS coordinates, never AMap's converted values.
    url = 'https://api.geoapify.com/v1/geocode/reverse?' + urlencode(dict(
        lat=f"{float(query['lat'][0]):.6f}", lon=f"{float(query['lon'][0]):.6f}",
        lang='zh', format='json', limit=1, apiKey=key))
    data = cached_fetch(url, reverse=True, timeout=6)
    for item in data.get('results', []):
        if not isinstance(item, dict):
            continue
        address = geoapify_address(item)
        if address:
            return address
    raise AddressServiceError('未找到地址，已保留定位坐标')


def geoapify_address(item):
    def field(key):
        return location_text(item, key)

    code = field('country_code').lower()
    city, state, county = field('city'), field('state'), field('county')
    district = field('district') or field('suburb')
    name = city_name(code, city or county or district or state)
    if not name:
        return None

    # Tokyo's special wards and London's boroughs can occupy the city field.
    if code == 'jp' and state in ('東京都', '东京都', 'Tokyo', 'Tokyo Metropolis'):
        state = '东京都'
        if city.endswith(('区', '區', '-ku', ' Ward')):
            name = '东京'
            ward = city.replace('區', '区')
            district = ' · '.join(dict.fromkeys(filter(None, [ward, district.replace('區', '区')])))
    elif code == 'gb' and city_name(code, county) == '伦敦':
        name = '伦敦'
        if city_name(code, city) != name:
            district = field('district') or city or field('suburb')

    return dict(name=name, admin1=state, country=field('country'),
                district=district if district != name else '',
                street=' '.join(filter(None, [field('street'), field('housenumber')])),
                adcode='', addressProvider='geoapify', addressVersion=2)


LOCATION_ERRORS = (AddressServiceError, OSError, HTTPException, ValueError, TypeError, AttributeError)


def location_lookup(path, query):
    # Validate input before handling upstream failures (including a missing key).
    try:
        url = upstream_url(path, query)
    except AddressServiceError:
        url = None
    reverse = path == '/api/reverse'
    force_global = not reverse and query.get('scope') == ['global']
    if url and not force_global:
        try:
            data = cached_fetch(url, reverse=reverse, timeout=4)
            if reverse:
                return amap_reverse(data)
            result = search_fields(data)
            if result['results']:
                return result
        except LOCATION_ERRORS:
            pass
    try:
        if not reverse:
            return global_search(query['name'][0].strip())
        key = os.environ.get('GEOAPIFY_KEY', '').strip()
        if key:
            return geoapify_reverse(query, key)
    except LOCATION_ERRORS:
        if not reverse:
            raise AddressServiceError('地点搜索暂不可用，请稍后重试') from None
    raise AddressServiceError('地址解析暂不可用，已保留定位坐标')


def air_quality(query, model_url):
    # Legacy coordinate-only requests can reuse the weather lookup for the time zone.
    def weather_timezone():
        return cached_fetch(upstream_url('/api/weather', query)).get('timezone')
    if cnemc.applies(query, weather_timezone):
        return cnemc.air(query, cached_fetch)
    return dict(add_cn_aqi(cached_fetch(model_url)), source='cams')


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def accepts_gzip(self):
        return 'gzip' in self.headers.get('Accept-Encoding', '').lower()

    def end_headers(self):
        parsed = urlsplit(self.path)
        if not parsed.path.startswith('/api/'):
            if parsed.query.startswith('v=') or parsed.path.startswith('/vendor/'):
                self.send_header('Cache-Control', 'public, max-age=31536000, immutable')
            elif parsed.path in ('', '/', '/index.html') or parsed.path.endswith('.html'):
                self.send_header('Cache-Control', 'no-cache')
            else:
                self.send_header('Cache-Control', 'public, max-age=300')
        super().end_headers()

    def serve_static_gzip(self):
        if not self.accepts_gzip() or 'Range' in self.headers:
            return False
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            index = os.path.join(path, 'index.html')
            if not os.path.isfile(index):
                return False
            path = index
        if not path.endswith(GZIP_EXTENSIONS) or not os.path.isfile(path):
            return False
        try:
            st = os.stat(path)
        except OSError:
            return False
        ims = self.headers.get('If-Modified-Since')
        if ims:
            try:
                ims_dt = email.utils.parsedate_to_datetime(ims)
                if ims_dt.tzinfo is None:
                    ims_dt = ims_dt.replace(tzinfo=datetime.timezone.utc)
                file_dt = datetime.datetime.fromtimestamp(int(st.st_mtime), datetime.timezone.utc)
                if file_dt <= ims_dt:
                    self.send_response(HTTPStatus.NOT_MODIFIED)
                    self.end_headers()
                    return True
            except (TypeError, ValueError, OverflowError):
                pass
        try:
            key = (path, st.st_mtime_ns, st.st_size)
            with LOCK:
                body = STATIC_GZIP_CACHE.get(key)
                if body is not None:
                    STATIC_GZIP_CACHE[key] = STATIC_GZIP_CACHE.pop(key)
            if body is None:
                with open(path, 'rb') as f:
                    raw = f.read()
                body = gzip.compress(raw, compresslevel=6)
                with LOCK:
                    STATIC_GZIP_CACHE.pop(key, None)
                    if len(STATIC_GZIP_CACHE) >= 64:
                        STATIC_GZIP_CACHE.pop(next(iter(STATIC_GZIP_CACHE)))
                    STATIC_GZIP_CACHE[key] = body
        except OSError:
            return False
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header('Content-Type', self.guess_type(path))
            self.send_header('Content-Encoding', 'gzip')
            self.send_header('Vary', 'Accept-Encoding')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Last-Modified', self.date_time_string(st.st_mtime))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass
        return True

    def do_GET(self):
        parsed = urlsplit(self.path)
        if not parsed.path.startswith('/api/'):
            if self.serve_static_gzip():
                return
            try:
                return super().do_GET()
            except (BrokenPipeError, ConnectionResetError):
                return
        try:
            query = parse_qs(parsed.query)
            if parsed.path in ('/api/search', '/api/reverse'):
                return self.respond(200, location_lookup(parsed.path, query))
            if parsed.path == '/api/weather' and query.get('source', ['auto'])[0] not in ('auto', 'qweather', *forecasts.MODELS):
                return self.respond(400, {'error': '不支持的天气来源'})
            url = upstream_url(parsed.path, query)
        except AddressServiceError as error:
            return self.respond(503, {'error': str(error)})
        except (ValueError, TypeError):
            return self.respond(400, {'error': '城市名或经纬度无效'})
        try:
            if parsed.path == '/api/air':
                payload = air_quality(query, url)
            elif parsed.path == '/api/weather':
                payload = forecasts.primary(url, query.get('source', ['auto'])[0], cached_fetch)
            elif parsed.path == '/api/models':
                payload = forecasts.comparison(url, query.get('qweather') == ['1'], cached_fetch)
            else:
                payload = cached_fetch(url)
        except AddressServiceError as error:
            return self.respond(503, {'error': str(error)})
        except (URLError, TimeoutError, OSError, HTTPException, ValueError):
            return self.respond(502, {'error': '天气服务暂时不可用，请稍后重试'})
        self.respond(200, payload)

    def respond(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        compressed = len(body) > 512 and self.accepts_gzip()
        if compressed:
            body = gzip.compress(body, compresslevel=5)
        try:
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            if compressed:
                self.send_header('Content-Encoding', 'gzip')
                self.send_header('Vary', 'Accept-Encoding')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass


if __name__ == '__main__':
    load_dotenv()
    port = int(os.environ.get('PORT', '8080'))
    print(f'Weather Canvas: http://localhost:{port}', flush=True)
    ThreadingHTTPServer(('0.0.0.0', port), Handler).serve_forever()
