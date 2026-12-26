const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const storage = new Map();
const ctx = vm.createContext({
  localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
  windUnit:'m/s', windFactor:()=>ctx.windUnit==='km/h'?3.6:1,
  weather:code=>['',code===0?'晴':'雨']
});
for (const file of ['sky','atmosphere','composite','models','forecast']) {
  vm.runInContext(fs.readFileSync('public/'+file+'.js','utf8'),ctx);
}
const members=['ecmwf_ifs025','gfs_global','icon_global'];
const settings=ctx.validateForecastOptions({enabled:true,lines:true,members:[...members,'auto','unknown',members[0]]});
assert.deepEqual([...settings.members],members);
assert.equal(ctx.validateForecastOptions({source:'garbage',metric:'toString'}).source,'auto');
ctx.saveForecastOptions({...settings,source:'icon_global'});
assert.equal(JSON.parse(storage.get('weather-forecast-options')).source,'icon_global');

const time=Array.from({length:10},(_,i)=>new Date(Date.UTC(2026,11,31,22+i)).toISOString().slice(0,16));
const h={time,temperature_2m:time.map(()=>99),precipitation:time.map(()=>0),wind_gusts_10m:time.map(()=>3)};
const raw={time:time.slice(1)};
members.forEach((id,n)=>{
  raw['temperature_2m_'+id]=raw.time.map(()=>[-2,0,8][n]);
  raw['rain_'+id]=raw.time.map((_,i)=>i<2+n?1:0);
  raw['showers_'+id]=raw.time.map(()=>0);
  raw['precipitation_'+id]=raw['rain_'+id];
  raw['wind_gusts_10m_'+id]=raw.time.map(()=>2+n);
  raw['weather_code_'+id]=raw.time.map(()=>61);
});
raw.temperature_2m_gfs_global[2]=null;
raw.temperature_2m_ecmwf_ifs025[2]=null;
raw.temperature_2m_icon_global[3]=null;
const series = ctx.comparisonSeries(h,time[0],raw,settings);
assert.equal(series.stats[0],null);
assert.equal(series.stats[1].mean,2,'The primary reference is not an extra vote');
assert.equal(series.stats[1].low,-2);
assert.equal(series.stats[1].high,8);
assert.equal(series.stats[3],null,'A single model does not form a band');
assert.equal(series.stats[4].count,2);
assert.equal(series.stats[4].mean,-1);
assert.match(ctx.comparisonDetail(series,4),/2 项均值 -1.0/);
assert.match(ctx.comparisonBrief(series,time,0),/明天 00:00 至 明天 02:00/);
const late=ctx.comparisonSeries(h,time[2],raw,settings);
assert.equal(late.stats[1],null,'Earlier forecasts are not history');
late.members[0].rain[3]=null;
assert.doesNotMatch(ctx.comparisonBrief(late,time,2),/3 个来源/);
const separated=ctx.comparisonSeries(h,time[0],raw,settings);
separated.members[0].rain=[0,0,0,0,0,1,0];
assert.doesNotMatch(ctx.comparisonBrief(separated,time,0),/结束/,'Non-overlapping spells cannot share an end window');

for (const mini of [false,true]) {
  const plot=s=>ctx.compositeSvg(h,420,mini,time[0],0,10,null,new Set(),[],[],null,ctx.cloudProfile(h),s);
  const svg=plot(series).svg;
  assert.match(svg,/data-now-guide/);
  assert.equal(svg.match(/data-spread/g).length,2);
  assert.doesNotMatch(svg,/NaN|Infinity|undefined/);
  const rain=ctx.comparisonSeries(h,time[0],raw,{...settings,metric:'precipitation'});
  assert.doesNotMatch(plot(rain).svg,/data-spread|NaN|Infinity/);
  assert.match(plot(rain).svg,/data-comparison="precipitation"/);
  const wind=ctx.comparisonSeries(h,time[0],raw,{...settings,metric:'wind_gusts_10m'});
  ctx.windUnit='km/h';
  assert.match(ctx.comparisonDetail(wind,1),/均值 10.8/);
  assert.doesNotMatch(plot(wind).svg,/NaN|Infinity|undefined/);
}
const calls=[];
ctx.api=async url=>{calls.push(url);return {hourly:raw}};
(async()=>{
  const f={hourly:h}, location={latitude:1,longitude:2};
  const load=ctx.modelLoader(f,location,false);
  assert.equal(calls.length,0);
  await Promise.all([load(),load()]);
  assert.equal(calls.length,1);
  assert.doesNotMatch(calls[0],/qweather/);
  await ctx.modelLoader(f,location,true)();
  assert.match(calls[1],/qweather=1/);
  const refresh=ctx.modelLoader({hourly:{time:[...time]}},location,false);
  ctx.api=async()=>{throw Error('timeout')};
  await assert.rejects(refresh(),/timeout/);
  ctx.api=async()=>7;
  assert.equal(await refresh(),7);
  console.log('Forecast selection, time alignment, ranges, rain intervals, units, shared requests and retries passed');
})().catch(e=>{console.error(e);process.exitCode=1});
