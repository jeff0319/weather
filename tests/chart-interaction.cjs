const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('public/app.js','utf8');
const nodes = {'hour-detail':{hidden:true,dataset:{},style:{},getBoundingClientRect:()=>({height:200})},'hour-content':{innerHTML:''},charts:{querySelectorAll:()=>[{setAttribute(){}}]}};
const h={time:['2026-12-05T00:00','2026-12-05T01:00']};
for(const key of ['temperature_2m','apparent_temperature','precipitation','precipitation_probability','wind_speed_10m','wind_gusts_10m','sunshine_duration','cloud_cover','pressure_msl','relative_humidity_2m','weather_code'])h[key]=[1,2];
const context=vm.createContext({$:id=>nodes[id],data:{hourly:h},W:100,L:0,indices:[0,1],hourWidth:()=>50,x:i=>i*50,detailOpen:false,selectedHour:null,innerWidth:1000,innerHeight:800,num:v=>String(v),windFactor:()=>1,windUnit:'m/s',weather:()=>['','晴']});
vm.runInContext(source.slice(source.indexOf('function x('),source.indexOf('function bounds(')),context);
const start=source.indexOf('function hideCursor()');
const end=source.indexOf("document.addEventListener('click'",start);
vm.runInContext(source.slice(start,end),context);
const svg={getBoundingClientRect:()=>({left:0,width:100,top:300,bottom:465})};
context.trackHour(svg,{clientX:10,clientY:300});
assert.equal(nodes['hour-detail'].hidden,true,'hover must not open popup');
vm.runInContext('detailOpen=true',context);
context.trackHour(svg,{clientX:10,clientY:300});
assert.equal(nodes['hour-detail'].hidden,false);
assert.match(nodes['hour-content'].innerHTML,/00:00/);
context.trackHour(svg,{clientX:70,clientY:300});
assert.match(nodes['hour-content'].innerHTML,/01:00/,'moving must update open popup');
vm.runInContext('detailOpen=false',context);
context.trackHour(svg,{clientX:70,clientY:300});
assert.equal(nodes['hour-detail'].hidden,true,'second click closes popup');
console.log('Chart hover, open, move, close checks passed');

for (const [rect,side] of [[{top:50,bottom:215},'below'],[{top:560,bottom:725},'above'],[{top:300,bottom:465},'below']]) {
  const pos=context.detailPosition(rect,200,360,180,1000,800);
  assert.equal(pos.side,side);
  if(side==='above') assert.ok(pos.top+180<=rect.top-10);
  else assert.ok(pos.top>=rect.bottom+10);
}
console.log('Popup stays above or below the active chart');

// Mobile touch events retain their original target even when Pointer Events are cancelled.
const listeners = {}, options = {};
let updates = 0, prevented = 0;
const gestureContext = vm.createContext({detailOpen:false,trackHour(){updates++;},hideCursor(){}});
vm.runInContext(source.slice(source.indexOf('function bindChartGestures('), source.indexOf('function hideCursor()')),gestureContext);
gestureContext.bindChartGestures({addEventListener:(event,handler,opts)=>{listeners[event]=handler;options[event]=opts;}});
const touch=(x,y)=>({identifier:1,clientX:x,clientY:y});
const event=(x,y)=>({touches:[touch(x,y)],cancelable:true,preventDefault(){prevented++;}});
assert.equal(options.touchmove.passive,false,'horizontal inspection needs a cancellable touchmove');
listeners.touchstart(event(100,100));listeners.touchmove(event(130,100));
assert.equal(updates,0,'closed detail must allow native horizontal scrolling');
assert.equal(prevented,0);
listeners.touchend();listeners.click({clientX:130,clientY:100});
assert.equal(vm.runInContext('detailOpen',gestureContext),false,'drag must not open detail');
listeners.touchstart(event(100,100));listeners.touchend();listeners.click({clientX:100,clientY:100});
assert.equal(vm.runInContext('detailOpen',gestureContext),true);
updates=0;
listeners.touchstart(event(100,100));listeners.touchmove(event(100,140));
assert.equal(updates,0,'vertical drag must not scrub');
assert.equal(prevented,0,'vertical drag must remain native');
listeners.touchcancel();
listeners.touchstart(event(100,100));
for(let i=1;i<=50;i++)listeners.touchmove(event(100+i*5,100+i));
assert.equal(updates,50,'diagonal drift must not freeze horizontal scrubbing');
assert.equal(prevented,50,'every horizontal inspection move must prevent native takeover');
listeners.touchend();listeners.click({clientX:350,clientY:150});
assert.equal(vm.runInContext('detailOpen',gestureContext),true,'ending a drag must keep detail open');
listeners.touchstart(event(150,105));listeners.touchend();listeners.click({clientX:150,clientY:105});
assert.equal(vm.runInContext('detailOpen',gestureContext),false,'tap must close detail');
const beforeMultiTouch=updates;
listeners.touchstart({touches:[touch(100,100),{identifier:2,clientX:200,clientY:100}]});
listeners.touchmove(event(150,100));
assert.equal(updates,beforeMultiTouch,'multi-touch must not inspect an arbitrary finger');
console.log('Mobile scrolling, 50-move scrubbing, native takeover prevention, and tap checks passed');

const airContext=vm.createContext({URLSearchParams});
vm.runInContext(source.slice(source.indexOf('function mergeAir('),source.indexOf('async function load(')),airContext);
const forecast={hourly:{time:['a','b','c']}};
airContext.mergeAir(forecast,{hourly:{time:['b','c'],cn_aqi:[10,null],pm10:[20,30],pm2_5:[5,7]},current:{cn_aqi:10}});
assert.deepEqual(Array.from(forecast.hourly.cn_aqi),[null,10,null]);
assert.deepEqual(Array.from(forecast.hourly.pm10),[null,20,30]);
airContext.mergeAir(forecast,null);
assert.deepEqual(Array.from(forecast.hourly.pm2_5),[null,null,null]);
const gpsQuery=new URLSearchParams(airContext.airQuery({name:'我的位置',autoLocated:true,latitude:32,longitude:118},'Asia/Shanghai'));
assert.equal(gpsQuery.has('gps'),false);
assert.equal(gpsQuery.get('timezone'),'Asia/Shanghai');
assert.equal(gpsQuery.has('city'),false);
const cityQuery=new URLSearchParams(airContext.airQuery({name:'南京市',adcode:'320106',country:'中国',latitude:32,longitude:118}));
assert.equal(cityQuery.get('adcode'),'320106');
assert.equal(cityQuery.get('city'),'南京市');
assert.equal(cityQuery.has('gps'),false);
airContext.mergeAir(forecast,{source:'cnemc',current:{cn_aqi:50},hourly:{time:['b'],cn_aqi:[50],pm2_5:[29]}});
assert.deepEqual(Array.from(forecast.hourly.pm2_5),[null,29,null]);
assert.equal(forecast.air.current.cn_aqi,50);
console.log('Air quality timestamp alignment and unavailable-data checks passed');

const nowContext=vm.createContext({});
vm.runInContext(source.slice(source.indexOf('function currentHourPosition('),source.indexOf('const iconStat')),nowContext);
assert.equal(nowContext.currentHourPosition(['2026-12-05T17:00','2026-12-05T18:00'],'2026-12-05T18:30'),1.5);
assert.equal(nowContext.currentHourPosition(['2026-12-05T18:00'],'2026-12-06T18:30'),null);
console.log('Current-hour timeline position checks passed');

// Bars are centered on their timestamp; cumulative values retain explicit period labels.
const intervalContext=vm.createContext({L:44,hourWidth:()=>15});
vm.runInContext(source.slice(source.indexOf('function x('),source.indexOf('function bounds(')),intervalContext);
for(const key of ['precipitation','sunshine_duration']){
 const bar=intervalContext.barGeometry(14,key);
 assert.equal(bar.left+bar.width/2,intervalContext.x(14));
 assert.equal(bar.width,9);
 assert.equal(intervalContext.hourAtPosition(intervalContext.x(14),key,24),14);
}
const windBar=intervalContext.barGeometry(14,'wind_speed_10m');
assert.equal(windBar.left+windBar.width/2,intervalContext.x(14));
assert.equal(intervalContext.precedingHour('2026-12-06T14:00'),'13:00–14:00');
assert.equal(intervalContext.precedingHour('2026-12-06T00:00'),'12-05 23:00–12-06 00:00');
console.log('Centered bars, hit testing, and accumulation period labels verified');

// A mobile chart tap prevents the synthetic click. The layer picker must already
// be closed when the selected hour is rendered, without a document click.
const composite = fs.readFileSync('public/composite.js','utf8');
const plotEvents = {}, picker = {open:true}, shown = [];
const plot = vm.createContext({
  root:{querySelector:()=>picker}, scroll:{addEventListener:(name,fn)=>{plotEvents[name]=fn;}},
  detailsOpen:false, touchGesture:null, pinch:null, touchHint:{},
  clearCursor(){plot.detailsOpen=false;},
  inspect(point){if (plot.detailsOpen) shown.push([point.clientX,picker.open]);},
});
vm.runInContext(composite.slice(composite.indexOf('  const layerPicker ='),composite.indexOf('  root._hourCardEvents?.abort()')),plot);
function tapPlot(x) {
  const finger = touch(x,100);
  plotEvents.touchstart({touches:[finger]});
  plotEvents.touchend({touches:[],changedTouches:[finger],cancelable:true,preventDefault(){}});
}
tapPlot(85);
assert.deepEqual(shown,[[85,false]]);
plotEvents.click({pointerType:'touch'});
assert.equal(plot.detailsOpen,true);
tapPlot(85);
assert.equal(plot.detailsOpen,false);
picker.open = true;
plotEvents.click({pointerType:'mouse',clientX:140});
assert.deepEqual(shown,[[85,false],[140,false]]);
console.log('Touch and mouse both dismiss layers before opening hourly details');

// Scrubbing may move only the HTML guide. No SVG access is provided here:
// dirtying the cloud image at each previous hour left stripes on iPhone.
const guide=vm.createContext({
  cursor:{style:{},hidden:true},scroll:{scrollLeft:115.25,clientWidth:360},
  mainChart:{step:5.125},selectedHour:null
});
vm.runInContext(composite.slice(composite.indexOf('  function paintCursor()'),
  composite.indexOf('  function fitTimelineEdges()')),guide);
for (let i=23;i<90;i++) {
  guide.selectedHour=i;
  guide.paintCursor();
  assert.equal(guide.cursor.hidden,false);
  const x=(i+.5)*guide.mainChart.step-guide.scroll.scrollLeft;
  assert.equal(guide.cursor.style.transform,`translate3d(${x-.5}px,0,0)`);
}
guide.scroll.scrollLeft=0;
guide.paintCursor();
assert.ok(guide.cursor.hidden,'the guide cannot escape the viewport');
guide.mainChart.step=2;
guide.paintCursor();
assert.equal(guide.cursor.style.transform,'translate3d(178.5px,0,0)');
guide.selectedHour=null;
guide.paintCursor();
assert.ok(guide.cursor.hidden);
console.log('Independent hour guide tracks scrubbing, fractional scrolling, zoom and dismissal');

const miniEvents={}, moves=[];
const overview=vm.createContext({
  mini:{
    getBoundingClientRect:()=>({left:0,width:100}),querySelectorAll:()=>[],
    addEventListener:(name,fn)=>{miniEvents[name]=fn;},setPointerCapture(){}
  },
  windowBox:{contains:()=>true},drag:null,position:20,span:40,n:100,
  go:x=>moves.push([x]),setWindow:(left,right)=>moves.push([left,right])
});
vm.runInContext(composite.slice(composite.indexOf('  const hourAt = e => {'),
  composite.indexOf("  root.querySelector('.composite-layer-options').addEventListener")),overview);
for (const [pointerType,edge] of [['mouse',null],['mouse','left'],['mouse','right'],['touch',null]]) {
  let blocked=false,focused=false;
  const target={closest:()=>edge && {dataset:{edge},focus(){focused=true;}}};
  const press={target,pointerType,pointerId:1,button:0,clientX:30,preventDefault(){blocked=true;}};
  miniEvents.pointerdown(press);
  assert.equal(blocked,pointerType==='mouse');
  assert.equal(focused,!!edge);
  miniEvents.pointermove({...press,clientX:35});
  miniEvents.pointerup(press);
}
assert.deepEqual(moves,[[25],[25,60],[20,65],[25]]);
console.log('Overview mouse drags suppress text selection and retain handle focus and touch scrolling');

async function checkAirNotice() {
  const notice={classList:{toggle(){}}};
  let timer;
  const app=vm.createContext({
    requestId:0,URLSearchParams,$:id=>id==='status'?notice:{hidden:true},
    render(){},renderAir(){},scrollToNow(){},clearTimeout(){},
    setTimeout(fn,delay){timer={fn,delay};},
    async api(url) {
      if (url.startsWith('/api/air?')) throw Error('unavailable');
      return {hourly:{time:['2026-12-20T10:00']},daily:{time:['2026-12-20']}};
    }
  });
  vm.runInContext(source.slice(source.indexOf('const statusTimers'),source.indexOf('async function api('))+
    source.slice(source.indexOf('function mergeAir('),source.indexOf("$('search').addEventListener")),app);
  await app.load({latitude:32,longitude:118});
  assert.equal(notice.textContent,'空气质量暂时不可用');
  assert.equal(timer.delay,3000);
  timer.fn();
  assert.equal(notice.textContent,'');
  console.log('Air quality failure notice clears after three seconds');
}
checkAirNotice().catch(error=>{console.error(error);process.exitCode=1;});
