"""Current observations from the China National Environmental Monitoring Centre."""
from datetime import datetime, timedelta, timezone
import math
from urllib.parse import urlencode

BASE = 'https://air.cnemc.cn:18007/CityData/'
BEIJING = timezone(timedelta(hours=8))
FIELDS = {'pm2_5': 'PM2_5', 'pm10': 'PM10', 'sulphur_dioxide': 'SO2',
          'nitrogen_dioxide': 'NO2', 'carbon_monoxide': 'CO', 'ozone': 'O3', 'cn_aqi': 'AQI'}


def applies(query, weather_timezone):
    """Use the resolved address first, then the forecast's local timezone for bare GPS."""
    code = query.get('adcode', [''])[0]
    if len(code) == 6 and code.isascii() and code.isdigit() and code != '000000':
        return code[:2] not in ('71', '81', '82')
    if query.get('timezone', [''])[0] in ('Asia/Hong_Kong', 'Asia/Macau', 'Asia/Taipei'):
        return False
    country = query.get('country', [''])[0].strip().lower()
    if country:
        return country in ('中国', '中华人民共和国', 'cn', 'china')
    lat, lon = float(query['lat'][0]), float(query['lon'][0])
    if not (3 <= lat <= 54 and 73 <= lon <= 136):
        return False
    zone = query.get('timezone', [''])[0] or weather_timezone()
    return zone in ('Asia/Shanghai', 'Asia/Urumqi', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Kashgar')


def distance(row, lat, lon):
    try:
        y, x = float(row['Latitude']), float(row['Longitude'])
    except (KeyError, TypeError, ValueError):
        return math.inf
    if not (-90 <= y <= 90 and -180 <= x <= 180):
        return math.inf
    a = math.sin(math.radians(y-lat)/2)**2
    a += math.cos(math.radians(y))*math.cos(math.radians(lat))*math.sin(math.radians(x-lon)/2)**2
    return 12742 * math.asin(min(1, math.sqrt(a)))


def find_city(rows, query, lat, lon):
    if not isinstance(rows, list):
        raise ValueError('Invalid CNEMC directory')
    cities = [row for row in rows if isinstance(row, dict) and isinstance(row.get('Area'), str) and row['Area']
              and str(row.get('CityCode', '')).isdigit()]
    code = query.get('adcode', [''])[0]
    name = query.get('city', [''])[0].strip()
    if len(code) == 6 and code.isdigit():
        # Municipalities use the province code. Some prefectures use a county code.
        prefix = 2 if code[:2] in ('11', '12', '31', '50') else 4
        for candidate in (code, code[:prefix].ljust(6, '0')):
            for city in cities:
                if str(city['CityCode']) == candidate:
                    return city
    if name:
        for city in cities:
            if city['Area'].removesuffix('市') == name.removesuffix('市'):
                return city
    if not cities or name or (code and code != '000000'):
        raise ValueError('No matching CNEMC city')
    # Only approximate for bare coordinates. An unmatched address must not
    # silently acquire a neighbouring city's readings.
    nearest = min(cities, key=lambda row: distance(row, lat, lon))
    if distance(nearest, lat, lon) > 80:
        raise ValueError('No nearby CNEMC city')
    return nearest


def number(raw):
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value >= 0 else None


def observation(row, now):
    if not isinstance(row, dict):
        return None
    try:
        stamp = datetime.fromisoformat(row['TimePoint'])
    except (KeyError, ValueError, TypeError):
        return None
    if not stamp.tzinfo:
        stamp = stamp.replace(tzinfo=BEIJING)
    if not timedelta(0) <= now-stamp <= timedelta(hours=3):
        return None
    values = {key: number(row.get(field)) for key, field in FIELDS.items()}
    if values['cn_aqi'] is None and values['pm2_5'] is None:
        return None
    # The rest of the app uses µg/m³ for all six pollutants.
    if values['carbon_monoxide'] is not None:
        values['carbon_monoxide'] *= 1000
    return dict(values, time=stamp.astimezone(BEIJING).strftime('%Y-%m-%dT%H:%M'), interval=3600)


def air(query, fetch, now=None):
    lat, lon = float(query['lat'][0]), float(query['lon'][0])
    rows = fetch(BASE + 'GetAllCityRealTimeAQIModels', ttl=86400, timeout=5)
    city = find_city(rows, query, lat, lon)
    area, code = city['Area'], str(city['CityCode'])
    now = now or datetime.now(BEIJING)
    row = fetch(BASE + 'GetAQIDataPublishLiveInfo?' + urlencode({'cityCode': code}), timeout=5)
    if not isinstance(row, dict) or str(row.get('CityCode')) != code:
        raise ValueError('Invalid CNEMC city')
    current = observation(row, now)
    if not current:
        raise ValueError('No recent CNEMC observations')
    # Only populate the actual observation hour, never extrapolate across the forecast.
    hourly = {key: [current[key]] for key in ('time', *FIELDS)}
    return dict(source='cnemc', city=area, current=current, hourly=hourly,
                timezone='Asia/Shanghai', utc_offset_seconds=28800, aqi_standard='HJ 633-2026; CNEMC')
