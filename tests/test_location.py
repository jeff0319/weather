import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from server import AddressServiceError, location_lookup, geoapify_address


@patch.dict('os.environ', AMAP_KEY='test', GEOAPIFY_KEY='optional')
@patch('server.cached_fetch')
class LocationTests(unittest.TestCase):
    gps = {'lat': ['35.6895'], 'lon': ['139.69171']}
    tokyo = {'results': [{'name': '東京', 'country': '日本', 'country_code': 'JP', 'admin1': '东京都',
                          'latitude': 35.6895, 'longitude': 139.69171}]}

    def test_local_first(self, fetch):
        fetch.return_value = {'geocodes': [{'city': '南京市', 'location': '118.78,32.06'}]}
        result = location_lookup('/api/search', {'name': ['南京']})
        self.assertEqual(result['results'][0]['source'], 'amap')
        fetch.assert_called_once()

    def test_search_fallback(self, fetch):
        for first in ({'geocodes': []}, TimeoutError(), AddressServiceError('quota')):
            fetch.side_effect = [first, self.tokyo]
            item = location_lookup('/api/search', {'name': ['东京']})['results'][0]
            url = urlsplit(fetch.call_args.args[0])
            self.assertEqual(url.hostname, 'geocoding-api.open-meteo.com')
            self.assertEqual(parse_qs(url.query)['name'], ['Tokyo'])
            self.assertEqual(item['label'], '东京 · 东京都 · 日本')
            self.assertEqual(item['longitude'], 139.69171)

    def test_manual_global(self, fetch):
        fetch.return_value = self.tokyo
        location_lookup('/api/search', {'name': ['Tokyo'], 'scope': ['global']})
        fetch.assert_called_once()
        self.assertNotIn('amap.com', fetch.call_args.args[0])

    def test_empty_address_uses_original_coordinates(self, fetch):
        fetch.side_effect = [{'locations': '140,36'}, {'regeocode': {'addressComponent': {}}},
                             {'results': [{'city': '東京', 'country': '日本'}]}]
        result = location_lookup('/api/reverse', self.gps)
        self.assertEqual(result['addressProvider'], 'geoapify')
        url = urlsplit(fetch.call_args.args[0])
        self.assertEqual(url.hostname, 'api.geoapify.com')
        self.assertEqual(parse_qs(url.query)['lon'], ['139.691710'])
        self.assertNotIn('latitude', result)

    def test_no_keys(self, fetch):
        with patch.dict('os.environ', AMAP_KEY='', GEOAPIFY_KEY=''):
            fetch.return_value = self.tokyo
            self.assertEqual(location_lookup('/api/search', {'name': ['Tokyo']})['results'][0]['source'], 'open-meteo')
            with self.assertRaisesRegex(AddressServiceError, '保留定位坐标'):
                location_lookup('/api/reverse', self.gps)
            fetch.assert_called_once()

    def test_reverse_timeout_and_empty_backup(self, fetch):
        fetch.side_effect = [TimeoutError(), {'results': []}]
        with self.assertRaises(AddressServiceError):
            location_lookup('/api/reverse', self.gps)
        self.assertEqual(fetch.call_count, 2)

    def test_invalid_input_never_sent(self, fetch):
        with self.assertRaises(ValueError):
            location_lookup('/api/reverse', {'lat': ['nan'], 'lon': ['0']})
        with self.assertRaises(ValueError):
            location_lookup('/api/search', {'name': ['x'], 'scope': ['global']})
        fetch.assert_not_called()


class AddressDisplayTests(unittest.TestCase):
    def test_tokyo_ward(self):
        result = geoapify_address(dict(country_code='jp', state='東京都', city='新宿区',
                                       district='西新宿二丁目', street='緑の橋'))
        self.assertEqual(result['name'], '东京')
        self.assertEqual(result['district'], '新宿区 · 西新宿二丁目')
        self.assertEqual(result['street'], '緑の橋')

    def test_independent_city_in_tokyo_prefecture(self):
        result = geoapify_address(dict(country_code='jp', state='東京都', city='八王子市'))
        self.assertEqual(result['name'], '八王子市')

    def test_london_borough(self):
        item = dict(country_code='gb', city='City of Westminster', county='伦敦',
                    district='西敏', street='Whitehall', housenumber='1')
        result = geoapify_address(item)
        self.assertEqual((result['name'], result['district'], result['street']),
                         ('伦敦', '西敏', 'Whitehall 1'))
        del item['district']
        self.assertEqual(geoapify_address(item)['district'], 'City of Westminster')

    def test_aliases_respect_country(self):
        for code, expected in [('fr', '巴黎'), ('us', 'Paris')]:
            self.assertEqual(geoapify_address(dict(country_code=code, city='Paris'))['name'], expected)
