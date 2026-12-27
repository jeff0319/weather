const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync('public/' + file + '.js', 'utf8');
const ctx = vm.createContext({
  Date, windUnit: 'm/s', windFactor: () => ctx.windUnit === 'km/h' ? 3.6 : 1,
  weather: code => ['', code == null ? '暂无数据' : '雨']
});
for (const file of ['sky', 'atmosphere', 'composite', 'insights', 'models']) vm.runInContext(read(file), ctx);

function timeline(rain, options = {}) {
  const values = [0, ...rain];
  const zero = values.map(() => 0);
  return {
    time: values.map((_, i) => new Date(Date.UTC(2026,11,31,22+i)).toISOString().slice(0,16)),
    temperature_2m: values.map(() => 10), weather_code: zero, rain: values, showers: zero,
    precipitation: values, snowfall: zero, wind_gusts_10m: zero, ...options
  };
}
function brief(h, overrides = {}) {
  return ctx.weatherBrief(h, 0, {temperature_2m:10, time:'2026-12-31T22:30', ...overrides}, ctx.precipitationHours(h,0));
}
const night = timeline([0,2,1,0,0,0]);
assert.match(brief(night), /23:00 起有雨，预计明天 01:00 前后结束。6 小时累计降水 3.0 mm/);
assert.match(brief(timeline([1,1,0]), {rain:1}), /本轮降雨预计明天 00:00 前后结束/);
assert.match(brief(timeline([1,1,0,1])), /暂歇/);
assert.match(brief(timeline([0,0]), {rain:.3}), /本小时内结束/);
assert.match(brief(timeline([1,1,1,1,1,1,1,1,0])), /明天 06:00 前后结束/);
assert.match(brief(timeline([1,1,1])), /至少持续到/);
assert.doesNotMatch(brief(timeline([1,null,0])), /结束|暂歇/);
assert.match(brief(timeline([0,0], {snowfall:[0,1,0]})), /有雪/);
assert.match(brief(timeline([0,0], {precipitation:[0,1,0]})), /有降水/);
const dry = timeline([0,0,0,0,0,0]);
assert.match(brief(dry), /预计无降水/);
assert.match(brief({...dry,temperature_2m:[10,9,8,7,6,5,4]}), /降温约 6°/);
assert.match(brief({...dry,precipitation_probability:[0,0,0,80]}), /最高 80%/);
assert.match(brief({...dry,weather_code:[0,95,0,0,0,0]}), /雷暴/);
const windy = {...dry, wind_speed_10m:[1,2,3,4,5,6,7], wind_gusts_10m:[1,2,13,null,8,9,10]};
const metrics = ctx.hourMetrics(windy);
const today={current:{time:'2026-12-26T23:15',temperature_2m:0,wind_speed_10m:5},hourly:{
  time:['2026-12-26T23:00','2026-12-27T00:00'],temperature_2m:[3,4],
  precipitation_probability:[10,20],pressure_msl:[1000,1010],rain:[1,2]}};
assert.equal(ctx.weekCurrentValue(today,'temperature_2m'),0);
assert.equal(ctx.weekCurrentValue(today,'pressure_msl'),1000);
assert.equal(ctx.weekCurrentValue(today,'precipitation_probability'),20);
assert.equal(ctx.weekCurrentValue(today,'rain'),null);
assert.equal(ctx.weekCurrentValue(today,'uv_index'),null);
assert.equal(ctx.weekCurrentValue(today,'wind_speed_10m'),5);
assert.equal(metrics.valueAt(2,'wind_gusts_10m'),13);
assert.match(brief(windy), /阵风可达 13.0 m\/s/);
ctx.windUnit = 'km/h';
assert.equal(ctx.weekCurrentValue(today,'wind_speed_10m'),18);
assert.match(brief(windy), /阵风可达 46.8 km\/h/);
assert.equal(metrics.format(metrics.valueAt(2,'wind_gusts_10m'),'wind_gusts_10m'),'46.8 km/h');
assert.equal(metrics.valueAt(3,'wind_gusts_10m'), null);
assert.doesNotMatch(ctx.windReading(5,null), /阵风/);
for (const mini of [false,true]) {
  const svg = layers => ctx.compositeSvg(windy,420,mini,null,0,7,null,new Set(layers)).svg;
  assert.doesNotMatch(svg(['wind']), /data-gust-line/);
  assert.match(svg(['gust']), /data-gust-line d="M[^"]+M/);
  assert.doesNotMatch(svg(['gust','wind']), /NaN|Infinity|undefined/);
}

const dates = ['2026-12-26','2026-12-27','2026-12-28'];
const daily = {time:[dates[1],dates[0]], temperature_2m_max_ecmwf_ifs025:[0,-5],
  temperature_2m_max_gfs_global:[null,2], precipitation_sum_gfs_global:[0,0],
  precipitation_sum_icon_global:[null,0], wind_gusts_10m_max_icon_global:[3,10]};
const rows = ctx.modelRows(daily,dates);
assert.deepEqual(Array.from(rows[0].temperature_2m_max),[-5,0,null]);
assert.match(ctx.modelSpread(rows,0,'temperature_2m_max'),/2 个模型.*7.0°C/);
assert.match(ctx.modelSpread(rows,1,'temperature_2m_max'),/仅 1/);
assert.match(ctx.modelSpread(rows,2,'temperature_2m_max'),/暂无数据/);
assert.match(ctx.modelSpread(rows,0,'precipitation_sum'),/无降水/);
assert.match(ctx.modelTable(rows,0),/36.0/);
assert.doesNotMatch(ctx.modelChart(rows,dates,0,'temperature_2m_min'),/NaN|Infinity|undefined/);
console.log('Cross-midnight rain, missing values, gusts and model comparison passed');
