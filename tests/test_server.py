import unittest
from urllib.parse import urlsplit, parse_qs
from server import upstream_url, address_fields

class ProxyTests(unittest.TestCase):
    def test_air_contract(self):
        url = upstream_url('/api/air', {'lat': ['32.06167'], 'lon': ['118.77778']})
        self.assertEqual(urlsplit(url).hostname, 'air-quality-api.open-meteo.com')
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query['past_days'], ['3'])
        self.assertEqual(set(query['hourly'][0].split(',')), {'pm2_5', 'pm10', 'sulphur_dioxide', 'nitrogen_dioxide', 'carbon_monoxide', 'ozone'})

    def test_reverse_contract(self):
        url = upstream_url('/api/reverse', {'lat': ['32.06167'], 'lon': ['118.77778']})
        self.assertEqual(urlsplit(url).hostname, 'nominatim.openstreetmap.org')
        self.assertEqual(parse_qs(urlsplit(url).query)['addressdetails'], ['1'])

    def test_address_fields(self):
        result = address_fields({'address': {'city': '南京市', 'state': '江苏省', 'country': '中国', 'district': '玄武区', 'road': '北京东路'}})
        self.assertEqual(result['name'], '南京市')
        self.assertEqual(result['district'], '玄武区')
        self.assertEqual(result['street'], '北京东路')
        self.assertEqual(address_fields({})['name'], '我的位置')

    def test_china_admin_levels(self):
        result = address_fields({'features': [{'properties': {'geocoding': {'country_code': 'cn', 'city': '南京市', 'district': '湖南路街道', 'state': '江苏省', 'country': '中国', 'type': 'street', 'name': '中山北路', 'admin': {'level5': '南京市', 'level6': '鼓楼区', 'level8': '湖南路街道'}}}}]})
        self.assertEqual(result['name'], '南京市')
        self.assertEqual(result['district'], '鼓楼区')
        self.assertEqual(result['street'], '湖南路街道 · 中山北路')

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
