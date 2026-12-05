import unittest
from urllib.parse import urlsplit, parse_qs
from server import upstream_url

class ProxyTests(unittest.TestCase):
    def test_reject_invalid_coordinates(self):
        for lat, lon in [('nan', '0'), ('0', 'inf'), ('91', '0'), ('0', '-181'), ('', '0')]:
            with self.subTest(lat=lat, lon=lon), self.assertRaises(ValueError):
                upstream_url('/api/weather', {'lat': [lat], 'lon': [lon]})

    def test_forecast_contract(self):
        url = upstream_url('/api/weather', {'lat': ['31.23'], 'lon': ['121.47']})
        self.assertEqual(urlsplit(url).hostname, 'api.open-meteo.com')
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query['timezone'], ['auto'])
        self.assertEqual(query['past_days'], ['3'])
        self.assertEqual(query['forecast_days'], ['7'])
        self.assertEqual(query['wind_speed_unit'], ['ms'])
        self.assertTrue({'sunshine_duration', 'pressure_msl', 'relative_humidity_2m', 'wind_direction_10m'}.issubset(query['hourly'][0].split(',')))
        self.assertTrue({'sunshine_duration', 'uv_index_max', 'wind_direction_10m_dominant'}.issubset(query['daily'][0].split(',')))

    def test_search_is_encoded(self):
        url = upstream_url('/api/search', {'name': ['上海&count=999']})
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query['count'], ['8'])
        self.assertEqual(query['name'], ['上海&count=999'])

    def test_unknown_route(self):
        with self.assertRaises(ValueError):
            upstream_url('/api/unknown', {})

if __name__ == '__main__':
    unittest.main()
