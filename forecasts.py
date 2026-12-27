"""Forecast sources. Preserve the automatic timeline, history and current reading."""
import datetime as dt
import math
import os
import re
from http.client import HTTPException
from urllib.parse import parse_qs, urlencode, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MODELS = ('ecmwf_ifs025', 'gfs_global', 'icon_global')
COMPARISON_FIELDS = ('temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,'
                     'pressure_msl,precipitation,rain,showers,weather_code')
OPTIONAL_ERRORS = (OSError, HTTPException, ValueError, EOFError, KeyError, TypeError, AttributeError, IndexError)


def _qweather_config():
    """Return the trusted destination and a public diagnostic without credentials."""
    raw = os.getenv('QWEATHER_HOST', '').strip()
    key = os.getenv('QWEATHER_KEY', '').strip()
    if not raw:
        return '', 'missing_host' if key else None
    host = raw.lower().removeprefix('https://').rstrip('/')
    if not re.fullmatch(r'(?:[a-z0-9-]+\.)+qweatherapi\.com', host):
        return '', 'invalid_host'
    if not key:
        return '', 'missing_key'
    return host, None


def qweather_host():
    return _qweather_config()[0]


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _condition(code):
    # QWeather condition icons to the nearest WMO weather category.
    try:
        code = int(code)
    except (TypeError, ValueError):
        return None
    if code in (100, 150):
        return 0
    if code in (101, 102, 103, 151, 152, 153):
        return 2
    if code == 104:
        return 3
    if code in (302, 303, 304):
        return 99 if code == 304 else 95
    if code in (300, 301, 350, 351):
        return 80 if code in (300, 350) else 81
    if code in (313, 405, 406, 456):
        return 66
    if 300 <= code < 400:
        return 61 if code in (305, 309, 314, 399) else 63 if code in (306, 315) else 65
    if 400 <= code < 500:
        return 71 if code in (400, 407, 457, 499) else 73 if code in (401, 408) else 75
    if code in (500, 501, 509, 510, 514, 515):
        return 45
    return None


def _quantity(field, unit):
    if not isinstance(field, dict) or not _finite(field.get('value')):
        return None
    value = field['value']
    if field.get('unit') == unit:
        return value
    if unit == 'm/s' and field.get('unit') == 'km/h':
        return value / 3.6
    if unit == 'm' and field.get('unit') == 'km':
        return value * 1000
    return None


def _percent(value):
    return round(value * 100) if _finite(value) and 0 <= value <= 1 else None


def _qweather_hour(row):
    wind = row.get('wind') or {}
    precip = row.get('precipitation') or {}
    amount = _quantity(precip.get('amount'), 'mm')
    kind = precip.get('type')
    values = {
        'temperature_2m': _quantity(row.get('temperature'), '°C'),
        'apparent_temperature': _quantity(row.get('feelsLike'), '°C'),
        'wind_speed_10m': _quantity(wind.get('speed'), 'm/s'),
        'wind_direction_10m': (wind.get('direction') or {}).get('degree'),
        'wind_gusts_10m': _quantity(row.get('windGust'), 'm/s'),
        'weather_code': _condition((row.get('condition') or {}).get('code')),
        'relative_humidity_2m': _percent(row.get('humidity')),
        'precipitation': amount,
        'precipitation_probability': _percent(precip.get('probability')),
        'cloud_cover': _percent(row.get('cloudCover')),
        'pressure_msl': _quantity(row.get('pressure'), 'hPa'),
        'visibility': _quantity(row.get('visibility'), 'm'),
        'uv_index': row.get('uvIndex')
    }
    if amount is not None:
        # No snow depth can be inferred from a water-equivalent amount.
        values.update(rain=amount if kind == 'rain' else 0 if kind == 'snow' or amount == 0 else None,
                      showers=0, snowfall=0 if kind == 'rain' or amount == 0 else None)
    return values


def _daily(hourly, days):
    # An interval ending at midnight belongs to the preceding day. Use the
    # timestamp itself so a missing hour can't shift the next reading.
    dates = [t[:10] for t in hourly['time']]
    period_dates = [(dt.datetime.fromisoformat(t) - dt.timedelta(hours=1)).date().isoformat()
                    for t in hourly['time']]
    output = {'time': days}
    for target, key, reduce in (
        ('temperature_2m_max', 'temperature_2m', max),
        ('temperature_2m_min', 'temperature_2m', min),
        ('wind_gusts_10m_max', 'wind_gusts_10m', max),
        ('precipitation_sum', 'precipitation', sum),
        ('precipitation_probability_max', 'precipitation_probability', max),
        ('uv_index_max', 'uv_index', max)
    ):
        values = hourly.get(key, [])
        interval = key in ('precipitation', 'wind_gusts_10m', 'precipitation_probability')
        daily = []
        for day in days:
            samples = [v for date, v in zip(period_dates if interval else dates, values)
                       if date == day and _finite(v)]
            daily.append(reduce(samples) if len(samples) == 24 else None)
        output[target] = daily
    return output


def _qweather(url, base, fetch):
    host = qweather_host()
    if not host:
        raise ValueError('QWeather unavailable')
    params = parse_qs(urlsplit(url).query)
    lat, lon = (float(params[key][0]) for key in ('latitude', 'longitude'))
    endpoint = f'https://{host}/weather/v1/hourly/{lat:.2f}/{lon:.2f}?hours=168&lang=zh'
    raw = fetch(endpoint, timeout=7, headers={'X-QW-Api-Key': os.environ['QWEATHER_KEY'].strip(),
                                             'Accept-Encoding': 'gzip'})
    if not isinstance(raw, dict) or not isinstance(raw.get('hours'), list):
        raise ValueError('Missing hourly data')
    try:
        zone = ZoneInfo(base['timezone'])
    except (ZoneInfoNotFoundError, KeyError):
        zone = dt.timezone(dt.timedelta(seconds=base['utc_offset_seconds']))
    rows = {}
    for row in raw['hours']:
        try:
            when = dt.datetime.fromisoformat(row['forecastTime'].replace('Z', '+00:00'))
            if when.tzinfo is None:
                continue
            stamp = when.astimezone(zone).strftime('%Y-%m-%dT%H:%M')
            rows[stamp] = _qweather_hour(row)
        except (KeyError, TypeError, AttributeError, ValueError):
            continue
    # Keep the last midnight available for the final daily precipitation sum.
    times = sorted(rows)
    hourly = {'time': times}
    for key in {k for row in rows.values() for k in row}:
        hourly[key] = [rows.get(t, {}).get(key) for t in times]
    covered = set(base['hourly']['time'])
    if not any(t in covered and _finite(v) for t, v in zip(times, hourly.get('temperature_2m', []))):
        raise ValueError('No matching QWeather hours')
    daily = _daily(hourly, base['daily']['time'])
    aligned = {'time': base['hourly']['time']}
    for key in hourly.keys() - {'time'}:
        aligned[key] = [rows.get(t, {}).get(key) for t in aligned['time']]
    credits = (raw.get('metadata') or {}).get('attributions', [])
    return {'hourly': aligned, 'daily': daily,
            'qweather_credits': [s for s in credits if isinstance(s, str)]}


def _overlay(base, extra, start):
    # The shared cache contains the raw upstream objects. Never edit their lists.
    indices = {t: i for i, t in enumerate(extra['time'])}
    output = dict(base)
    for key in (base.keys() & extra.keys()) - {'time'}:
        values = extra[key]
        if not isinstance(values, list):
            continue
        column = list(base[key])
        for i, stamp in enumerate(base['time']):
            j = indices.get(stamp)
            if stamp < start or j is None or j >= len(values):
                continue
            value = values[j]
            if _finite(value) or (key in ('rain', 'snowfall') and 'precipitation' in extra
                                  and _finite(extra['precipitation'][j])):
                column[i] = value
        output[key] = column
    return output


def primary(url, source, fetch):
    base = fetch(url, timeout=14 if source != 'auto' else 20)
    host, issue = _qweather_config()
    result = dict(base, source='auto', qweather_enabled=bool(host))
    if issue:
        result['qweather_issue'] = issue
    if source == 'auto':
        return result
    try:
        if source == 'qweather':
            extra = _qweather(url, base, fetch)
        elif source in MODELS:
            parsed = urlsplit(url)
            params = parse_qs(parsed.query)
            params.pop('past_days', None)
            params.pop('current', None)
            params['models'] = [source]
            extra = fetch(parsed._replace(query=urlencode(params, doseq=True)).geturl(), timeout=7)
        else:
            raise ValueError('Unknown source')
        start = base['current']['time']
        hourly = extra['hourly']
        future = set(base['hourly']['time'])
        if not any(t >= start and t in future and _finite(v)
                   for t, v in zip(hourly['time'], hourly['temperature_2m'])):
            raise ValueError('No future forecast')
        merged = _overlay(base['hourly'], hourly, start)
        daily = _overlay(base['daily'], extra['daily'], start[:10])
        if source == 'qweather':
            # Today includes the elapsed part of the day from the automatic timeline.
            daily = _overlay(daily, _daily(merged, daily['time']), start[:10])
            result['qweather_credits'] = extra['qweather_credits']
        # A different primary replaces future values in the main timeline.
        # Keep Best Match available as a distinct comparison without another request.
        result['auto_hourly'] = {key: base['hourly'][key] for key in COMPARISON_FIELDS.split(',')
                                 if key in base['hourly']}
        result['auto_daily'] = base['daily']
        result.update(hourly=merged, daily=daily, source=source)
    except OPTIONAL_ERRORS:
        result['fallback_from'] = source
    return result


def comparison(url, include_qweather, fetch):
    base = fetch(url, timeout=14 if include_qweather else 20)
    if not include_qweather:
        return base
    try:
        extra = _qweather(url, base, fetch)
        result = dict(base, qweather_credits=extra['qweather_credits'])
        for period in ('hourly', 'daily'):
            result[period] = dict(base[period])
            result[period].update({k + '_qweather': v for k, v in extra[period].items() if k != 'time'})
        return result
    except OPTIONAL_ERRORS:
        return dict(base, qweather_unavailable=True)
