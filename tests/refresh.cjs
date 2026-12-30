const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync('public/app.js', 'utf8');
const view = { span: 24, hourOpen: true };
const elements = {
  updated: {textContent: '更新于 10:00'}, search: {hidden:true}, locate:{}, refresh:{setAttribute(){}},
  weather: {classList:{add(){},remove(){}}}, composite: {_viewState:()=>view, _interacting:()=>false}
};

let now = 1700000000000;
const minute = 60000;
const place = { name:'Alta', latitude:69.9689, longitude:23.2717, autoLocated:true };
const forecast = (name) => ({name, current:{time:'2026-12-31T23:45'},
  hourly:{time:['2026-12-31T23:00']}, daily:{time:['2026-12-31']}});
let readWeather = () => forecast('new');
const requests = [], renders = [];
const ctx = vm.createContext({
  Date:class extends Date { static now(){ return now; } },
  URLSearchParams, $:name=>elements[name], requestId:0,
  place, data:forecast('old'), document:{hidden:false}, navigator:{onLine:true},
  render:v=>renders.push(v), renderAir(){}, recordRecentPlace(){}, status(){},
  async api(url) {
    requests.push(url);
    if(url.startsWith('/api/air?')) return {current:{cn_aqi:50}};
    if(url.startsWith('/api/weather?')) return readWeather();
    throw Error('Unexpected request');
  },
});
vm.runInContext(source.slice(source.indexOf('function mergeAir('),source.indexOf("$('search').addEventListener")),ctx);
const settle = () => new Promise(resolve=>setImmediate(resolve));
(async()=>{
  ctx.document.hidden=true;
  ctx.refreshIfDue();
  ctx.document.hidden=false;
  ctx.navigator.onLine=false;
  ctx.refreshIfDue();
  ctx.navigator.onLine=true;
  elements.search.hidden=false;
  ctx.refreshIfDue();
  elements.search.hidden=true;
  elements.composite._interacting=()=>true;
  ctx.refreshIfDue();
  assert.equal(requests.length,0);
  elements.composite._interacting=()=>false;
  ctx.refreshIfDue();
  ctx.refreshIfDue();
  await settle();
  assert.equal(requests.length,2);
  assert.equal(requests.some(url=>url.includes('reverse')),false);
  assert.equal(renders[0],view);
  assert.equal(ctx.data.name,'new');
  assert.equal(ctx.data.air.current.cn_aqi,50);
  now+=14*minute;
  ctx.refreshIfDue();
  assert.equal(requests.length,2);

  now+=minute;
  readWeather=()=>{throw Error('timeout')};
  ctx.refreshIfDue();
  await settle();
  assert.match(elements.updated.textContent,/更新失败/);
  assert.equal(ctx.data.name,'new');
  assert.equal(elements.refresh.disabled,false);
  now+=3*minute;
  let finish;
  readWeather=()=>new Promise(resolve=>{finish=resolve;});
  ctx.refreshIfDue();
  elements.search.hidden=false;
  finish(forecast('deferred'));
  await settle();
  assert.equal(ctx.data.name,'new');
  elements.search.hidden=true;
  ctx.refreshIfDue();
  readWeather=()=>forecast('Berlin');
  await ctx.load({name:'Berlin',latitude:52,longitude:13});
  finish(forecast('late response'));
  await settle();
  assert.equal(ctx.place.name,'Berlin');
  assert.equal(ctx.data.name,'Berlin');
  assert.equal(renders.length,2);
  await ctx.refreshWeather();
  assert.equal(renders.at(-1),view,'Manual refresh preserves the same view as automatic refresh');
  const target = {name:'酒泉',latitude:39.73,longitude:98.5};
  readWeather=()=>{throw Error('timeout')};
  await ctx.load(target);
  assert.equal(ctx.place.name,'Berlin');
  assert.match(elements.refresh.title,/酒泉/);
  readWeather=()=>forecast('酒泉');
  await ctx.refreshWeather();
  assert.match(requests.at(-1),/lat=39.73&lon=98.5/);
  assert.equal(ctx.place.name,'酒泉');
  assert.equal(renders.at(-1),null,'Do not carry another city’s view into a retry');
  assert.equal(elements.refresh.title,'刷新天气');

  let located, denied;
  ctx.closeLocationSearch=()=>{};
  ctx.window={isSecureContext:true};
  ctx.navigator.geolocation={getCurrentPosition(ok,fail){located=ok;denied=fail;}};
  vm.runInContext(source.slice(source.indexOf("$('locate').onclick"),source.indexOf("$('choose-skin')")),ctx);
  elements.locate.onclick();
  assert.equal(elements.locate.disabled,true);
  await ctx.load(place);
  assert.equal(elements.locate.disabled,false);
  const count=requests.length;
  located({coords:{latitude:32,longitude:118}});
  denied({code:1});
  assert.equal(requests.length,count,'A late GPS fix cannot override a newer selection');
  assert.equal(ctx.place.name,place.name);
  console.log('Refresh timing, offline and interaction deferral, retry and stale city responses passed');
})().catch(error=>{console.error(error); process.exitCode=1});
