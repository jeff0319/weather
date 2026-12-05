import unittest
from server import cn_iaqi, cn_aqi, add_cn_aqi, AIR_POLLUTANTS


class ChineseAQITests(unittest.TestCase):
    def test_2026_particle_breakpoints(self):
        self.assertEqual(cn_iaqi('pm2_5', 60), 100)
        self.assertEqual(cn_iaqi('pm10', 120), 100)
        self.assertEqual(cn_iaqi('pm2_5', 115), 150)
        self.assertEqual(cn_iaqi('pm10', 250), 150)

    def test_gases_and_co_unit_conversion(self):
        self.assertEqual(cn_iaqi('nitrogen_dioxide', 200), 100)
        self.assertEqual(cn_iaqi('ozone', 200), 100)
        self.assertEqual(cn_iaqi('carbon_monoxide', 10000), 100)
        self.assertEqual(cn_iaqi('sulphur_dioxide', 900), 200)

    def test_round_concentration_half_even_then_ceil_index(self):
        self.assertEqual(cn_iaqi('pm2_5', 35.5), 52)
        self.assertEqual(cn_iaqi('pm2_5', 34.5), 49)
        self.assertEqual(cn_iaqi('ozone', 161), 52)

    def test_combined_maximum_and_missing_data(self):
        values = {key: 0 for key in AIR_POLLUTANTS}
        self.assertEqual(cn_aqi(values), 1)
        values['ozone'] = 300
        self.assertEqual(cn_aqi(values), 150)
        values['pm10'] = None
        self.assertEqual(cn_aqi(values), 150)
        values['ozone'] = 100
        self.assertIsNone(cn_aqi(values))
        self.assertIsNone(cn_aqi({}))
        self.assertIsNone(cn_iaqi('pm10', float('nan')))
        self.assertIsNone(cn_iaqi('pm10', -1))

    def test_hourly_and_current_use_same_algorithm(self):
        values = {key: 0 for key in AIR_POLLUTANTS}
        values['pm2_5'] = 60
        data = {'hourly': {'time': ['2026-12-05T12:00'], **{key: [value] for key, value in values.items()}}, 'current': values}
        result = add_cn_aqi(data)
        self.assertEqual(result['current']['cn_aqi'], 100)
        self.assertEqual(result['hourly']['cn_aqi'], [100])
        self.assertNotIn('cn_aqi', data['current'])


if __name__ == '__main__':
    unittest.main()
