import unittest
from datetime import datetime
from unittest.mock import Mock, patch

import cnemc
import server


NOW = datetime(2026, 12, 20, 21, 49, tzinfo=cnemc.BEIJING)
NANJING = dict(Area='南京市', CityCode=320100, Latitude='31.99', Longitude='118.81')
BEIJING = dict(Area='北京市', CityCode=110000, Latitude='39.9', Longitude='116.4')
CITIES = [BEIJING, NANJING]
QUERY = dict(lat=['32.06167'], lon=['118.77778'], country=['中国'], city=['南京'])
CITY = dict(NANJING, TimePoint='2026-12-20T21:00:00', PM2_5='29', PM10='50', CO='0.5',
            NO2='42', SO2='5', O3='38', AQI='50')


class Observations(unittest.TestCase):
    def test_region_for_search_and_gps(self):
        no_lookup = Mock(side_effect=AssertionError('unexpected network call'))
        self.assertTrue(cnemc.applies(QUERY, no_lookup))
        self.assertTrue(cnemc.applies({'adcode': ['110108']}, no_lookup))
        self.assertFalse(cnemc.applies({'adcode': ['810000'], 'country': ['中国']}, no_lookup))
        gps = dict(lat=['31'], lon=['121'])
        self.assertTrue(cnemc.applies(gps, lambda: 'Asia/Shanghai'))
        self.assertTrue(cnemc.applies(dict(gps, timezone=['Asia/Urumqi']), no_lookup))
        self.assertFalse(cnemc.applies(dict(gps, timezone=['Asia/Seoul']), no_lookup))
        self.assertFalse(cnemc.applies(dict(gps, country=['日本']), no_lookup))
        self.assertFalse(cnemc.applies(dict(lat=['40'], lon=['-75']), no_lookup))

    def test_city_resolves_county_municipality_and_gps(self):
        for q, expected in [({'adcode': ['320106']}, NANJING), ({'adcode': ['110108']}, BEIJING),
                            ({'city': ['南京']}, NANJING), ({}, NANJING)]:
            self.assertEqual(cnemc.find_city(CITIES, q, 32.06, 118.78), expected)
        with self.assertRaises(ValueError):
            cnemc.find_city(CITIES, {}, 29.65, 91.1)
        with self.assertRaises(ValueError):
            cnemc.find_city(CITIES, {'city': ['未覆盖城市']}, 32.06, 118.78)

    def test_official_aqi_and_observation_hour(self):
        fetch = Mock(side_effect=[CITIES, dict(CITY, AQI='53', SO2='/', O3='NA', NO2='-1')])
        a = cnemc.air(QUERY, fetch, NOW)
        self.assertTrue(fetch.call_args.args[0].endswith('cityCode=320100'))
        self.assertEqual(a['source'], 'cnemc')
        self.assertEqual(a['current']['cn_aqi'], 53)  # Never recompute the published value.
        self.assertEqual(a['current']['carbon_monoxide'], 500)
        self.assertEqual(a['hourly']['time'], ['2026-12-20T21:00'])
        self.assertEqual(a['hourly']['pm2_5'], [29])
        for key in ('sulphur_dioxide', 'nitrogen_dioxide', 'ozone'):
            self.assertIsNone(a['current'][key])

    def test_coordinates_and_search_use_identical_city_report(self):
        for params in (QUERY, dict(lat=QUERY['lat'], lon=QUERY['lon']), dict(QUERY, adcode=['320106'])):
            fetch = Mock(side_effect=[CITIES, CITY])
            a = cnemc.air(params, fetch, NOW)
            self.assertEqual(a['city'], '南京市')
            self.assertEqual(a['current']['pm2_5'], 29)
            self.assertEqual(a['current']['cn_aqi'], 50)
            self.assertEqual(fetch.call_count, 2)
            self.assertEqual(fetch.call_args.args[0], cnemc.BASE + 'GetAQIDataPublishLiveInfo?cityCode=320100')

    def test_invalid_timestamps_or_invalid_city(self):
        for row in [None, dict(CITY, CityCode=110000), dict(CITY, TimePoint='yesterday'),
                    dict(CITY, TimePoint='2026-12-20T18:00:00'), dict(CITY, TimePoint='2026-12-20T22:00:00'),
                    dict(CITY, PM2_5='NaN', AQI='—')]:
            with self.assertRaises(ValueError):
                cnemc.air(QUERY, Mock(side_effect=[CITIES, row]), NOW)

    def test_domestic_outage_does_not_substitute_model(self):
        with patch('server.cached_fetch', side_effect=TimeoutError()) as fetch:
            with self.assertRaises(TimeoutError):
                server.air_quality(QUERY, 'model')
            self.assertEqual(fetch.call_count, 1)
            self.assertTrue(fetch.call_args.args[0].startswith(cnemc.BASE))

    def test_foreign_query_preserves_model(self):
        with patch('server.cached_fetch', return_value={'current': {'pm2_5': 11}}) as fetch:
            result = server.air_quality(dict(lat=['35.68'], lon=['139.69']), 'model')
        fetch.assert_called_once_with('model')
        self.assertEqual(result['source'], 'cams')
        self.assertEqual(result['current']['pm2_5'], 11)

    def test_transient_failure_reuses_only_recent_measurement(self):
        url = cnemc.BASE + 'GetAQIDataPublishLiveInfo?cityCode=320100'
        with patch.dict(server.CACHE, {url: (-99999, CITY)}, clear=True), patch('server.urlopen', side_effect=TimeoutError()):
            cached = server.cached_fetch(url)
            self.assertIsNotNone(cnemc.observation(cached, NOW))
            self.assertIsNone(cnemc.observation(cached, NOW.replace(day=21)))
            with self.assertRaises(TimeoutError):
                server.cached_fetch('https://example.org/')


if __name__ == '__main__':
    unittest.main()
