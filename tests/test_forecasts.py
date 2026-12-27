import datetime as dt
import gzip
import io
import json
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

import forecasts
import server


class ForecastTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict('os.environ', {'QWEATHER_HOST': '', 'QWEATHER_KEY': ''})
        env.start()
        self.addCleanup(env.stop)
        query = {'lat': ['32.06167'], 'lon': ['118.77778']}
        self.url = server.upstream_url('/api/weather', query)
        self.compare = server.upstream_url('/api/models', query)
        self.start = dt.datetime(2026, 12, 30, 23)
        self.times = [(self.start + dt.timedelta(hours=i)).isoformat(timespec='minutes') for i in range(50)]
        self.base = {
            'timezone': 'Asia/Shanghai', 'utc_offset_seconds': 28800,
            'current': {'time': '2026-12-31T01:15', 'temperature_2m': 6},
            'hourly': {'time': self.times, **{k: [0] * 50 for k in server.HOURLY.split(',')}},
            'daily': {'time': ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
                      'temperature_2m_max': [13, 14, 9, 10], 'precipitation_sum': [0, 0, 0, 0]},
        }
        self.config = {'QWEATHER_HOST': 'https://example.xy.qweatherapi.com/', 'QWEATHER_KEY': 'test-secret'}

    def sample(self, hours=48):
        return {
            'metadata': {'attributions': ['https://developer.qweather.com/attribution.html']},
            'hours': [{
                'forecastTime': (self.start + dt.timedelta(hours=i-8)).isoformat(timespec='minutes') + 'Z',
                'temperature': {'value': i, 'unit': '°C'},
                'feelsLike': {'value': 5, 'unit': '°C'}, 'condition': {'code': '305'},
                'wind': {'speed': {'value': 18, 'unit': 'km/h'}, 'direction': {'degree': 210}},
                'windGust': {'value': 9, 'unit': 'm/s'}, 'visibility': {'value': 6, 'unit': 'km'},
                'humidity': .61, 'cloudCover': .45,
                'precipitation': {'amount': {'value': 2 if i == 49 else 1, 'unit': 'mm'},
                                  'probability': .25, 'type': 'rain'},
            } for i in range(2, 2+hours)]}

    def test_config_is_optional(self):
        with patch.dict('os.environ', self.config):
            self.assertEqual(forecasts.qweather_host(), 'example.xy.qweatherapi.com')
            fetch = Mock(return_value=self.base)
            result = forecasts.primary(self.url, 'auto', fetch)
            self.assertTrue(result['qweather_enabled'])
            self.assertNotIn('qweather_issue', result)
            self.assertNotIn('auto_hourly', result)
            self.assertNotIn('auto_daily', result)
            fetch.assert_called_once()
        fetch = Mock(return_value=self.base)
        auto = forecasts.primary(self.url, 'qweather', fetch)
        self.assertFalse(auto['qweather_enabled'])
        self.assertNotIn('qweather_issue', auto)
        self.assertEqual(auto['fallback_from'], 'qweather')
        fetch.assert_called_once()

    def test_misconfiguration_explained_without_sending_or_exposing_credentials(self):
        for host, key, issue in (
            ('weather.example.org', 'private-test-key', 'invalid_host'),
            ('', 'private-test-key', 'missing_host'),
            ('example.xy.qweatherapi.com', '', 'missing_key'),
        ):
            with self.subTest(issue=issue), patch.dict('os.environ', QWEATHER_HOST=host, QWEATHER_KEY=key):
                for source in ('auto', 'qweather'):
                    fetch = Mock(return_value=self.base)
                    result = forecasts.primary(self.url, source, fetch)
                    self.assertFalse(result['qweather_enabled'])
                    self.assertEqual(result['qweather_issue'], issue)
                    self.assertEqual(result['source'], 'auto')
                    self.assertNotIn('private-test-key', json.dumps(result))
                    if host:
                        self.assertNotIn(host, json.dumps(result))
                    fetch.assert_called_once()
                    self.assertEqual(fetch.call_args.args[0], self.url)

    def test_untrusted_url_never_receives_auth(self):
        for host in ('bad.host', 'evil.org/path.qweatherapi.com', 'evil.org?q.qweatherapi.com',
                     'foo.qweatherapi.com@evil.org', 'http://abc.qweatherapi.com'):
            with self.subTest(host=host), patch.dict('os.environ', dict(self.config, QWEATHER_HOST=host)):
                self.assertFalse(forecasts.qweather_host())

    def test_individual_model_joins_by_time_without_modifying_cache(self):
        for source in forecasts.MODELS:
            extra = {'hourly': {'time': self.times[2:6][::-1], 'temperature_2m': [9, None, -1, 3]},
                     'daily': {'time': ['2027-01-01'], 'temperature_2m_max': [23]}}
            fetch = Mock(side_effect=[self.base, extra])
            result = forecasts.primary(self.url, source, fetch)
            self.assertEqual(result['source'], source)
            self.assertEqual(fetch.call_count, 2)
            for key in forecasts.COMPARISON_FIELDS.split(','):
                self.assertEqual(result['auto_hourly'][key], self.base['hourly'][key])
            self.assertEqual(result['auto_daily'], self.base['daily'])
            params = parse_qs(urlsplit(fetch.call_args.args[0]).query)
            self.assertEqual(params['models'], [source])
            self.assertNotIn('past_days', params)
            self.assertEqual(result['hourly']['temperature_2m'][:6], [0, 0, 0, -1, 0, 9])
            self.assertEqual(result['daily']['temperature_2m_max'], [13, 14, 23, 10])
            self.assertEqual(self.base['hourly']['temperature_2m'], [0]*50)
            self.assertEqual(self.base['daily']['temperature_2m_max'][2], 9)
            self.assertEqual(result['current'], self.base['current'])

    def test_qweather_time_and_units(self):
        raw = self.sample()
        fetch = Mock(side_effect=[self.base, raw])
        with patch.dict('os.environ', self.config):
            result = forecasts.primary(self.url, 'qweather', fetch)
        self.assertEqual(result['source'], 'qweather')
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(result['auto_hourly']['temperature_2m'], self.base['hourly']['temperature_2m'])
        self.assertEqual(result['auto_daily'], self.base['daily'])
        self.assertIn('hourly/32.06/118.78?hours=168', fetch.call_args.args[0])
        self.assertEqual(fetch.call_args.kwargs['headers']['X-QW-Api-Key'], 'test-secret')
        self.assertNotIn('test-secret', fetch.call_args.args[0] + json.dumps(result))
        h = result['hourly']
        self.assertEqual(h['temperature_2m'][:4], [0, 0, 0, 3])
        self.assertEqual(h['wind_speed_10m'][3], 5)
        self.assertEqual(h['wind_gusts_10m'][3], 9)
        self.assertEqual(h['visibility'][3], 6000)
        self.assertEqual(h['relative_humidity_2m'][3], 61)
        self.assertEqual(h['weather_code'][3], 61)
        self.assertEqual(h['precipitation_probability'][3], 25)
        self.assertEqual(result['daily']['precipitation_sum'][2], 25)
        self.assertEqual(result['daily']['temperature_2m_max'][2], 48)
        self.assertEqual(result['qweather_credits'], raw['metadata']['attributions'])

    def test_qweather_comparison_does_not_fill_gaps_with_auto(self):
        raw = self.sample()
        raw['hours'][2]['precipitation']['type'] = 'snow'
        raw['hours'].pop(1)
        with patch.dict('os.environ', self.config):
            result = forecasts.comparison(self.compare, True, Mock(side_effect=[self.base, raw]))
        self.assertEqual(result['hourly']['temperature_2m_qweather'][:5], [None, None, 2, None, 4])
        self.assertEqual(result['hourly']['rain_qweather'][4], 0)
        self.assertIsNone(result['hourly']['snowfall_qweather'][4])
        self.assertIsNone(result['daily']['temperature_2m_max_qweather'][1])
        self.assertEqual(result['daily']['precipitation_sum_qweather'][2], 25)
        self.assertNotIn('rain_qweather', self.base['hourly'])

    def test_fallback_on_missing_data_or_failure(self):
        for source in ('qweather', 'gfs_global'):
            for failure in (TimeoutError(), {}, {'hours': []}, {'hourly': {'time': []}}):
                with patch.dict('os.environ', self.config):
                    result = forecasts.primary(self.url, source, Mock(side_effect=[self.base, failure]))
                    self.assertEqual(result['source'], 'auto')
                    self.assertEqual(result['fallback_from'], source)
                    self.assertEqual(result['hourly'], self.base['hourly'])
        with patch.dict('os.environ', self.config):
            result = forecasts.comparison(self.compare, True, Mock(side_effect=[self.base, TimeoutError()]))
            self.assertTrue(result['qweather_unavailable'])
            self.assertEqual(result['daily'], self.base['daily'])

    def test_cache_handles_gzip_and_auth_without_redirect_forwarding(self):
        raw = self.sample(2)
        response = io.BytesIO(gzip.compress(json.dumps(raw).encode()))
        response.headers = {'Content-Encoding': 'gzip'}
        with patch.dict(server.CACHE, clear=True), patch('server.urlopen', return_value=response) as get:
            for _ in range(2):
                self.assertEqual(server.cached_fetch('https://example.xy.qweatherapi.com/',
                                                     headers={'X-QW-Api-Key': 'dummy'}), raw)
            get.assert_called_once()
            request = get.call_args.args[0]
            self.assertEqual(request.get_header('X-qw-api-key'), 'dummy')
            self.assertNotIn('X-qw-api-key', request.headers)


if __name__ == '__main__':
    unittest.main()
