import unittest
from unittest.mock import patch
from urllib.parse import urlsplit, parse_qs
from server import upstream_url, address_fields, amap_reverse, AddressServiceError, search_fields, gcj_to_wgs

class ProxyTests(unittest.TestCase):
    def test_air_contract(self):
        url = upstream_url('/api/air', {'lat': ['32.06167'], 'lon': ['118.77778']})
        self.assertEqual(urlsplit(url).hostname, 'air-quality-api.open-meteo.com')
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query['past_days'], ['3'])
        self.assertEqual(set(query['hourly'][0].split(',')), {'pm2_5', 'pm10', 'sulphur_dioxide', 'nitrogen_dioxide', 'carbon_monoxide', 'ozone'})

    def test_reverse_contract(self):
        with patch.dict('os.environ', {'AMAP_KEY': 'test-key'}):
            url = upstream_url('/api/reverse', {'lat': ['32.06167'], 'lon': ['118.77778']})
        self.assertEqual(urlsplit(url).hostname, 'restapi.amap.com')
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query['coordsys'], ['gps'])
        self.assertEqual(query['locations'], ['118.777780,32.061670'])

    def test_missing_amap_key(self):
        with patch.dict('os.environ', {'AMAP_KEY': ''}), self.assertRaises(AddressServiceError):
            upstream_url('/api/reverse', {'lat': ['32'], 'lon': ['118']})

    def test_address_fields(self):
        result = address_fields({'regeocode': {'addressComponent': {'city': '南京市', 'province': '江苏省', 'country': '中国', 'district': '玄武区', 'streetNumber': {'street': '北京东路', 'number': '1号'}}}})
        self.assertEqual(result['name'], '南京市')
        self.assertEqual(result['district'], '玄武区')
        self.assertEqual(result['street'], '北京东路1号')
        self.assertEqual(address_fields({})['name'], '我的位置')

    def test_municipality_and_empty_arrays(self):
        result = address_fields({'regeocode': {'addressComponent': {'city': [], 'province': '北京市', 'district': '海淀区', 'township': [], 'streetNumber': {'street': [], 'number': []}}}})
        self.assertEqual(result['name'], '北京市')
        self.assertEqual(result['district'], '海淀区')
        self.assertEqual(result['street'], '')

    def test_reverse_uses_converted_coordinates(self):
        with patch.dict('os.environ', {'AMAP_KEY': 'test-key'}), patch('server.cached_fetch', return_value={'regeocode': {'addressComponent': {'city': '南京市'}}}) as fetch:
            result = amap_reverse({'locations': '118.783,32.06'})
        url = fetch.call_args.args[0]
        self.assertEqual(parse_qs(urlsplit(url).query)['location'], ['118.783000,32.060000'])
        self.assertEqual(result['addressProvider'], 'amap')
        with self.assertRaises(AddressServiceError):
            amap_reverse({'locations': 'invalid'})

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
        self.assertIn('wind_gusts_10m', query['current'][0].split(','))
        self.assertIn('wind_gusts_10m', query['hourly'][0].split(','))
        self.assertNotIn('models', query)
        self.assertTrue({'direct_radiation_instant', 'shortwave_radiation_instant',
                         'terrestrial_radiation_instant'}.issubset(query['hourly'][0].split(',')))
        self.assertTrue({'sunshine_duration', 'pressure_msl', 'relative_humidity_2m', 'wind_direction_10m', 'rain', 'showers', 'snowfall'}.issubset(query['hourly'][0].split(',')))
        self.assertTrue({'sunshine_duration', 'uv_index_max', 'wind_direction_10m_dominant', 'wind_gusts_10m_max'}.issubset(query['daily'][0].split(',')))

    def test_model_comparison_contract(self):
        url = upstream_url('/api/models', {'lat': ['69.9689'], 'lon': ['23.2717'],
                                           'models': ['custom'], 'forecast_days': ['99']})
        self.assertEqual(urlsplit(url).hostname, 'api.open-meteo.com')
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query['models'], ['ecmwf_ifs025,gfs_global,icon_global'])
        self.assertEqual(query['timezone'], ['auto'])
        self.assertEqual(query['forecast_days'], ['7'])
        self.assertEqual(query['wind_speed_unit'], ['ms'])
        self.assertEqual(set(query['daily'][0].split(',')), {
            'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'wind_gusts_10m_max'})
        with self.assertRaises(ValueError):
            upstream_url('/api/models', {'lat': ['nan'], 'lon': ['0']})

    def test_search_is_encoded(self):
        with patch.dict('os.environ', {'AMAP_KEY': 'test-key'}):
            url = upstream_url('/api/search', {'name': ['上海&count=999']})
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(urlsplit(url).hostname, 'restapi.amap.com')
        self.assertEqual(urlsplit(url).path, '/v3/geocode/geo')
        self.assertEqual(query['address'], ['上海&count=999'])

    def test_search_results_normalized_and_deduplicated(self):
        item = {'location': '118.783,32.06', 'city': '南京市', 'province': '江苏省', 'district': '鼓楼区', 'street': [], 'country': '中国', 'adcode': '320106', 'formatted_address': '江苏省南京市鼓楼区'}
        data = search_fields({'geocodes': [item, item, {'location': []}, {'location': 'nan,32'}]})
        self.assertEqual(len(data['results']), 1)
        result = data['results'][0]
        self.assertEqual(result['name'], '南京市')
        self.assertEqual(result['label'], '江苏省南京市鼓楼区')
        self.assertEqual(result['street'], '')
        self.assertNotEqual(result['longitude'], 118.783)
        self.assertNotIn('key', result)
        self.assertEqual(search_fields({}), {'results': []})

    def test_search_municipality_and_province_administered_county(self):
        for province, district, expected in [('北京市', '海淀区', '北京市'), ('湖北省', '天门市', '天门市')]:
            data = search_fields({'geocodes': [{'location': '116.404,39.915', 'city': [], 'province': province, 'district': district}]})
            self.assertEqual(data['results'][0]['name'], expected)

    def test_weather_coordinate_conversion(self):
        lon, lat = gcj_to_wgs(116.404, 39.915)
        self.assertAlmostEqual(lon, 116.3977555, places=6)
        self.assertAlmostEqual(lat, 39.9135957, places=6)
        self.assertEqual(gcj_to_wgs(-0.12, 51.5), (-0.12, 51.5))

    def test_unknown_route(self):
        with self.assertRaises(ValueError):
            upstream_url('/api/unknown', {})

if __name__ == '__main__':
    unittest.main()
