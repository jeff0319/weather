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
const withQ=ctx.validateForecastOptions(settings,true);
assert.deepEqual([...withQ.members],[...members,'qweather'],'Select newly configured QWeather');
const legacy=ctx.validateForecastOptions({source:members[0],members},true);
assert.deepEqual([...legacy.members],['auto',...members.slice(1),'qweather']);
const optOut=ctx.validateForecastOptions({...legacy,members:['auto',members[1]]},true);
assert.deepEqual([...optOut.members],['auto',members[1]],'Keep explicit deselections');
assert.deepEqual([...ctx.switchPrimary(optOut,'auto').members],members.slice(0,2));
for (const initial of [settings,withQ]) {
  const ids=['auto',...initial.members];
  let options=initial;
  for (const source of [...ids.slice(1),'auto']) {
    options=ctx.switchPrimary(options,source);
    assert.deepEqual([...options.members],ids.filter(id=>id!==source));
    assert.deepEqual(Array.from(ctx.eligibleModels(source,initial.hasQ),m=>m.id),[...options.members]);
  }
}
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
raw.temperature_2m_icon_global[2]=null;
raw.temperature_2m_icon_global[3]=null;
const switched=ctx.switchPrimary(settings,'ecmwf_ifs025');
const autoHourly={temperature_2m:time.map((_,i)=>i+3)};
const alternative=ctx.comparisonSeries(h,time[1],raw,switched,autoHourly);
assert.deepEqual(Array.from(alternative.members,m=>m.id),['ecmwf_ifs025','auto','gfs_global','icon_global']);
assert.equal(alternative.members[0].values[0],null);
assert.equal(alternative.primary[1],99);
assert.equal(alternative.stats[1].mean,(99+4+0+8)/4,'Include the selected primary exactly once');
assert.equal(alternative.stats[1].count,4);
assert.equal(ctx.comparisonSeries(h,time[1],raw,switched).stats[1].count,3,'Missing Best Match cannot use the primary');
const days=['2026-12-31','2027-01-01'];
const rows=ctx.modelRows({time:days,temperature_2m_max_gfs_global:[11,12]},days,alternative.members,
  {time:[...days].reverse(),temperature_2m_max:[2,1]});
assert.deepEqual([...rows[1].temperature_2m_max],[1,2]);
assert.deepEqual([...rows[2].temperature_2m_max],[11,12]);
const series = ctx.comparisonSeries(h,time[0],raw,settings);
assert.equal(series.stats[0],null);
assert.equal(series.stats[1].mean,(99-2+0+8)/4);
assert.equal(series.stats[1].low,-2);
assert.equal(series.stats[1].high,99);
assert.equal(series.stats[3],null,'A single model does not form a band');
assert.equal(series.stats[4].count,3);
assert.equal(series.stats[4].mean,97/3);
assert.match(ctx.comparisonDetail(series,4),/3 项均值 32.3/);
assert.match(ctx.comparisonBrief(series,time,0),/明天 00:00 至 明天 02:00/);
const spread={metric:'temperature_2m',stats:[null,{low:2,high:3,count:4},{low:2,high:5,count:3},null]};
assert.match(ctx.spreadBrief(spread,time,0),/明天 00:00，3 项气温预报相差 3.0 °C/);
assert.equal(ctx.spreadBrief(spread,time,2),'','Never infer agreement from missing data');
assert.equal(ctx.spreadBrief({...spread,stats:[null,{low:1,high:1,count:1}]},time,0),'');
const splitTimes = Array.from({length:13},(_,i)=>new Date(Date.UTC(2026,11,31,22+i)).toISOString().slice(0,16));
const dry = {precip:splitTimes.map(()=>0)};
const missing = {precip:splitTimes.map(()=>null)};
const shower = {precip:splitTimes.map((_,i)=>i===8?.1:0)};
assert.equal(ctx.precipitationSplit([dry,missing],splitTimes,0),'');
assert.match(ctx.precipitationSplit([dry,missing,shower],splitTimes,0),/明天 04:00–10:00，2 项预报中有 1 项/);
ctx.windUnit='km/h';
assert.match(ctx.spreadBrief({...spread,metric:'wind_speed_10m'},time,0),/10.8 km\/h/);
ctx.windUnit='m/s';
const late=ctx.comparisonSeries(h,time[2],raw,settings);
assert.equal(late.stats[1],null,'Earlier forecasts are not history');
late.members[0].rain[3]=null;
assert.match(ctx.comparisonBrief(late,time,2),/^3 项预报/);
const separated=ctx.comparisonSeries(h,time[0],raw,settings);
separated.members[0].rain=[0,0,0,0,0,1,0];
assert.doesNotMatch(ctx.comparisonBrief(separated,time,0),/雨停/,'Non-overlapping spells cannot share an end window');

const styles=[...ctx.eligibleModels('auto',true),alternative.members[1]];
assert.equal(new Set(styles.map(m=>m.dash)).size,5,'Each source has a stable dash pattern');
assert.equal(new Set(styles.map(m=>m.color)).size,5);
const lines=ctx.comparisonPlot(alternative,i=>i*10,10,351,false);
assert.deepEqual(Array.from(lines.labels.filter(l=>l.model),l=>l.model.id),[switched.source,...switched.members]);
assert.match(lines.svg,/data-curve="ecmwf_ifs025" data-role="primary"/);
for (const model of alternative.members.slice(1)) {
  const path=lines.svg.match(new RegExp(`<path data-curve="${model.id}"[^>]*>`))[0];
  assert.ok(path.includes(`stroke-dasharray="${model.dash}"`));
  assert.ok(path.includes(`stroke="${model.color}"`));
  assert.ok(ctx.modelLineKey(model.dash).includes(`stroke-dasharray="${model.dash}"`));
}
const shiftedAuto={time:time.slice(1),temperature_2m:time.slice(1).map((_,i)=>i+2),
  rain:[0,0.7,null],showers:[0,0.2,0]};
const overview=ctx.comparisonSeries(h,time[1],raw,{...switched,lines:false},shiftedAuto);
const bestMatch=overview.members.find(m=>m.id==='auto');
assert.equal(bestMatch.values[1],2);
assert.equal(bestMatch.rain[1],0);
assert.ok(Math.abs(bestMatch.rain[2]-.9)<1e-6);
assert.equal(bestMatch.rain[3],null);
const summaryPlot=ctx.comparisonPlot(overview,i=>i,1,351,false);
assert.match(summaryPlot.svg,/<g data-member-lines opacity="0"><path data-curve="auto"[^>]*d="M[^"]+L/);
assert.match(summaryPlot.svg,/data-rain="auto"><path[^>]*\/><rect[^>]*\/><g data-wet-seg>/);
assert.equal(summaryPlot.labels.find(l=>l.model)?.model.id,switched.source);

// Jiuquan ECMWF returned six consecutive negative hourly totals and a negative daily sum.
const amounts=[0,...Array(6).fill(-.03),.4,0];
const anomalous=ctx.comparisonSeries({...h,precipitation:[-.03,...amounts]},time[0],
  {...raw,precipitation_ecmwf_ifs025:amounts},settings);
const ecmwf=anomalous.members.find(m=>m.id==='ecmwf_ifs025');
assert.deepEqual([...ecmwf.precip],[null,0,...Array(6).fill(null),.4,0]);
assert.equal(anomalous.primaryMember.precip[0],null);
assert.equal(ecmwf.values[1],-2,'Negative temperatures are valid');
const daily=ctx.modelRows({time:days,precipitation_sum_ecmwf_ifs025:[-.2,0]},days);
assert.deepEqual([...daily[0].precipitation_sum],[null,0]);
// Even if bad samples reach the renderer directly, it must advance and draw later hours.
ctx.anomalous=anomalous;
const renderRain=()=>vm.runInContext('comparisonPlot(anomalous,i=>i*10,10,351,false).svg',ctx,{timeout:500});
const cleanPlot=renderRain();
assert.match(cleanPlot,/data-rain="ecmwf_ifs025"><path[^>]*\/><rect[^>]*\/><g data-wet-seg>/);
ecmwf.precip=[null,...amounts];
assert.equal(renderRain(),cleanPlot);
delete ctx.anomalous;

for (const mini of [false,true]) {
  const plot=s=>ctx.compositeSvg(h,420,mini,time[0],0,10,null,new Set(),[],[],null,ctx.cloudProfile(h),s);
  const svg=plot(series).svg;
  assert.match(svg,/data-now-guide/);
  assert.equal(svg.match(/data-spread/g).length,2);
  assert.equal(svg.includes('data-curves'),!mini);
  assert.doesNotMatch(svg,/NaN|Infinity|undefined/);
  const rain=ctx.comparisonSeries(h,time[0],{time:raw.time},{...settings,metric:'precipitation'});
  assert.doesNotMatch(plot(rain).svg,/data-spread|NaN|Infinity/);
  assert.equal(plot(rain).svg.includes('data-curve="auto"'),!mini);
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
  const recovered={hourly:shiftedAuto,daily:{time:days}};
  const models={hourly:raw,daily:{time:days}};
  ctx.api=async url=>{calls.push(url);return url.includes('source=auto') ? recovered : models};
  const missing=ctx.modelLoader(f,location,false,true);
  const [result]=await Promise.all([missing(),missing()]);
  assert.equal(result.auto_hourly,shiftedAuto);
  assert.equal(result.auto_daily,recovered.daily);
  assert.equal((await missing()).auto_hourly,shiftedAuto);
  assert.equal(calls.filter(url=>url.includes('source=auto')).length,1);
  const complete={hourly:{time:[...time]},auto_daily:recovered.daily,auto_hourly:Object.fromEntries(
    ['temperature_2m','apparent_temperature','wind_speed_10m','wind_gusts_10m','pressure_msl',
      'precipitation','rain','showers'].map(key=>[key,time.map(()=>0)]))};
  assert.equal((await ctx.modelLoader(complete,location,false,true)()).auto_hourly,complete.auto_hourly);
  assert.equal(calls.filter(url=>url.includes('source=auto')).length,1);
  const refresh=ctx.modelLoader({hourly:{time:[...time]}},location,false);
  ctx.api=async()=>{throw Error('timeout')};
  await assert.rejects(refresh(),/timeout/);
  ctx.api=async()=>7;
  assert.equal(await refresh(),7);
  console.log('Forecast selection, time alignment, ranges, rain intervals, units, shared requests and retries passed');
})().catch(e=>{console.error(e);process.exitCode=1});
