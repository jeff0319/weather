const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ctx = vm.createContext({
  Date, Astronomy: require('../public/vendor/astronomy-2.1.19.min.js'),
  windUnit: 'm/s', windFactor: () => 1, weather: () => ['', '晴'],
  weatherGlyph: (_, day) => day ? 'sun-icon' : 'night-icon',
});
for (const file of ['sky', 'composite']) vm.runInContext(fs.readFileSync('public/' + file + '.js', 'utf8'), ctx);
ctx.bindMetricPicker = () => {};

const alta = { latitude: 69.9689, longitude: 23.2717 };
function forecast(date, offset, count, midnightSun = false) {
  const hour = i => new Date(Date.parse(date + 'T00:00Z') + i * 3600000).toISOString().slice(0, 16);
  const daily = { time: [], sunrise: [], sunset: [], temperature_2m_min: [], temperature_2m_max: [] };
  for (let i = 0; i < count; i++) {
    daily.time.push(hour(i * 24).slice(0, 10));
    daily.sunrise.push(hour(i * 24));
    daily.sunset.push(hour((i + Number(midnightSun)) * 24));
  }
  const hourly = { time: Array.from({length: count * 24}, (_, i) => hour(i)) };
  for (const field of ['temperature_2m','weather_code','cloud_cover','cloud_cover_low','cloud_cover_mid',
    'cloud_cover_high','visibility','relative_humidity_2m','precipitation_probability']) {
    hourly[field] = hourly.time.map(() => 0);
  }
  return { hourly, daily, utc_offset_seconds: offset * 3600 };
}

function charts(raw, location = alta) {
  const f = ctx.solarForecast(raw, location);
  const { hourly, daily } = f;
  const angles = ctx.celestialAngles(hourly, location.latitude, location.longitude, f.utc_offset_seconds);
  assert.ok(angles.every((a,i) => (a.clearance > 0) === Boolean(hourly.is_day[i])));
  const toX = time => 5 + (Date.parse(time + 'Z') - Date.parse(hourly.time[0] + 'Z')) / 360000;
  const plots = [false,true].map(mini => {
    const curve = ctx.solarCurve(angles,daily,toX,10,mini);
    const layers = new Set(['sunshine','celestialTimes']);
    const { svg } = ctx.compositeSvg(hourly, hourly.time.length * 10, mini, null, 0, 72, daily, layers, [], angles);
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
    assert.ok(svg.includes('-solar-arc" d="' + curve.path + '"'));
    return { svg, curve };
  });
  return { hourly, daily, plots, toX };
}

for (const [date, offset, latitude, daylight] of [
  ['2026-12-26', 1, alta.latitude, false], ['2026-06-21', 2, alta.latitude, true],
  ['2026-12-21', 1, -alta.latitude, true], ['2026-06-21', 1, -alta.latitude, false],
]) {
  const raw = forecast(date, offset, 3, daylight);
  assert.equal(ctx.solarEvents(raw.daily).length, 0, 'midnight placeholders are not events');
  const { hourly, daily, plots } = charts(raw, { ...alta, latitude });
  assert.equal(daily.solarEvents.length, 0);
  assert.ok(daily.polar.every(value => value === (daylight ? '极昼' : '极夜')));
  assert.ok(hourly.is_day.every(value => value === Number(daylight)));
  assert.equal(ctx.dailyTwilightSummary(hourly, daily, 0).length, 0);
  for (const { svg, curve } of plots) {
    assert.doesNotMatch(svg, /data-solar-event|data-horizon-dot="solar"/);
    assert.equal(svg.includes('-daylight"'), daylight);
    for (let x = 5; x <= 715; x += 0.5) {
      const y = curve.at(x).y;
      assert.ok(daylight ? y < curve.horizon : y > curve.horizon);
    }
  }
  const list = { querySelectorAll: () => [] };
  ctx.renderWeekList(list, { hourly, daily }, date);
  assert.ok(list.innerHTML.includes(daylight ? '极昼' : '极夜'));
  assert.ok(list.innerHTML.includes(daylight ? 'sun-icon' : 'night-icon'));
  assert.doesNotMatch(list.innerHTML, /朝霞|晚霞/);
  assert.equal(raw.daily.solarEvents, undefined, 'cached provider data stays intact');
}

// A single sunrise before the midnight sun, and a sunset before sunrise as it ends.
const spring = charts(forecast('2026-05-16', 2, 3, true));
assert.equal(spring.daily.solarEvents.length, 1);
assert.equal(spring.daily.solarEvents[0].kind, 'sunrise');
assert.equal(spring.daily.polar[0], null);
assert.equal(spring.daily.polar[1], '极昼');
const july = charts(forecast('2026-07-27', 2, 3, true));
assert.equal(july.daily.polar[0], '极昼');
assert.equal(ctx.dailyTwilightSummary(july.hourly, july.daily, 1).map(e=>e.key).join(), 'sunset,sunrise,sunset');

// The Sun can genuinely set in the 00:00 minute. Don't suppress it by clock alone.
const midnight = charts(forecast('2026-07-27', 2, 3, true), {...alta, longitude: 24});
for (const plot of midnight.plots) assert.match(plot.svg, /日落 00:00/);

// A brief daylight interval can fall between hourly samples, then give way to polar night.
const winter = charts(forecast('2026-11-25', 1, 2), {...alta, longitude: 19});
assert.equal(winter.daily.polar[1], '极夜');
assert.equal(winter.daily.solarEvents.length, 2);
assert.ok(winter.hourly.is_day.every(v => !v));
const [rise, set] = winter.daily.solarEvents.map(e => winter.toX(e.time));
for (const {curve, svg} of winter.plots) {
  assert.equal((svg.match(/data-solar-event=/g)||[]).length, 2);
  assert.ok(curve.at((rise+set)/2).y < curve.horizon);
  assert.ok(Math.abs(curve.at(rise).y - curve.horizon) < 1e-8);
  assert.ok(Math.abs(curve.at(set).y - curve.horizon) < 1e-8);
}
const normal = forecast('2026-04-01', 8, 1);
normal.daily.sunrise[0] = '2026-04-01T06:00';
normal.daily.sunset[0] = '2026-04-01T18:00';
assert.equal(ctx.solarForecast(normal, {latitude:32,longitude:118}), normal);
assert.equal(ctx.dailyTwilightSummary(normal.hourly,normal.daily,0).length, 2);
console.log('Polar day/night, midnight events, short days, chart paths and weekly summaries passed');
