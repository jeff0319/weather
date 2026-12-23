const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const appSource = fs.readFileSync('public/app.js','utf8');
const composite = fs.readFileSync('public/composite.js','utf8');
function section(source, start, end) {
  const a=source.indexOf(start), b=source.indexOf(end,a+start.length);
  assert.ok(a>=0 && b>a, `Missing source boundaries: ${start} / ${end}`);
  return source.slice(a,b);
}
const touch=(x,y)=>({identifier:1,clientX:x,clientY:y});

// Header stays one fixed-height grid row: weather / precipitation / time.
const header=section(composite,'  hourCard.innerHTML =','    <div class="composite-hour-celestial"');
assert.ok(!header.includes('composite-hour-context'),'No full-width precipitation row');
const readingAt=header.indexOf('composite-hour-hero');
const precipAt=header.indexOf('data-h="precipWrap"');
const timeAt=header.indexOf('composite-hour-time');
assert.ok(readingAt<precipAt && precipAt<timeAt,'Precipitation stays between weather and time');
assert.ok(header.indexOf('hour-precip-prob')<header.indexOf('hour-precip-amounts'));
const css=fs.readFileSync('public/style.css','utf8');
assert.match(section(css,'.composite-hour-head {','.composite-hour-reading {'),/grid-template-rows: 40px;/);
assert.match(section(css,'.composite-hour-precip-inline {','.composite-hour-precip-inline .hour-precip-prob'),/flex-direction: column;/);
assert.ok(!css.includes('.composite-hour-context'),'No obsolete full-width context styling');
assert.match(section(css,'.composite-hour-reading {','.composite-hour-hero {'),/flex-direction: column;/);
assert.ok(!section(css,'.composite-hour-hero {','.composite-hour-precip-inline {').includes('flex-direction: column'),'Weather stays beside the temperature');
const glass=section(css,'.composite .composite-hour-card {','.composite-hour-card[data-side=above]');
assert.match(glass,/width: min\(396px, calc\(100vw - 24px\)\);/);
assert.match(glass,/-webkit-backdrop-filter: none;/);
assert.match(glass,/(?<!-)backdrop-filter: none;/);
assert.ok(!glass.includes('blur('),'Glass must not blur the background');
console.log('Compact one-row header, central precipitation stack, side-by-side weather and clear glass passed');

// Current composite hour inspection, not the retired app.js popup.
const frames=new Map(), shown=[];
let nextFrame=0;
const inspector=vm.createContext({
  scroll:{getBoundingClientRect:()=>({left:0}),scrollLeft:0,scrollWidth:100,classList:{remove(){}}},
  n:2,selectedHour:null,hourCard:{hidden:true,dataset:{}},touchHint:{},
  paintCursor(){},showHour(i){shown.push(i);},
  requestAnimationFrame(fn){const id=++nextFrame;frames.set(id,fn);return id;},
  cancelAnimationFrame(id){frames.delete(id);},
});
vm.runInContext(section(composite,'  let pendingInspectHour =','  const hourCard ='),inspector);
vm.runInContext('inspect({clientX:10})',inspector);
assert.deepEqual(shown,[],'Hover does not open details');
vm.runInContext('detailsOpen=true; inspect({clientX:10},true)',inspector);
assert.deepEqual(shown,[0]);
for(let i=0;i<80;i++)vm.runInContext(`inspect({clientX:${i%2?70:10}})`,inspector);
assert.equal(frames.size,1,'Scrubbing is coalesced into one animation frame');
for(const [id,fn] of frames){frames.delete(id);fn();}
assert.deepEqual(shown,[0,1],'Only the newest pending hour is rendered');
vm.runInContext('inspect({clientX:10}); clearCursor()',inspector);
assert.equal(frames.size,0,'Closing cancels pending work');
assert.equal(inspector.hourCard.hidden,true);
assert.equal(vm.runInContext('detailsOpen',inspector),false);
console.log('Current hour inspection: hover, open, latest-frame coalescing and close passed');

// Native horizontal panning must remain locked throughout touch inspection.
const plotEvents={}, picker={open:true}, scrubbed=[];
let prevented=0;
const plot=vm.createContext({
  root:{querySelector:()=>picker},
  scroll:{scrollLeft:35,scrollWidth:1000,clientWidth:350,
    classList:{add(){},remove(){}},getBoundingClientRect:()=>({left:0,width:350}),
    addEventListener:(name,fn)=>{plotEvents[name]=fn;},setPointerCapture(){}},
  detailsOpen:false,touchGesture:null,pinch:null,touchHint:{},
  clearCursor(){plot.detailsOpen=false;},
  inspect(point){if(plot.detailsOpen)scrubbed.push([point.clientX,picker.open]);},
  setTimeout(fn){fn();},
});
vm.runInContext(section(composite,'  const layerPicker =','  root._hourCardEvents?.abort()'),plot);
const event=(x,y)=>({touches:[touch(x,y)],cancelable:true,preventDefault(){prevented++;}});
function tapPlot(x){const finger=touch(x,100);plotEvents.touchstart(event(x,100));plotEvents.touchend({touches:[],changedTouches:[finger],cancelable:true,preventDefault(){}});}
plotEvents.touchstart(event(100,100));plotEvents.touchmove(event(150,100));
assert.equal(prevented,0,'Closed detail permits native horizontal panning');
plotEvents.touchend({touches:[]});
tapPlot(85);
assert.deepEqual(scrubbed,[[85,false]],'Layer picker closes before opening detail');
plotEvents.click({pointerType:'touch'});
assert.equal(plot.detailsOpen,true,'Synthetic touch click is ignored');
plotEvents.touchstart(event(100,100));
for(let i=1;i<=120;i++){
  plot.scroll.scrollLeft=60;
  plotEvents.touchmove(event(100+i*2,100+i*.2));
  assert.equal(plot.scroll.scrollLeft,35,'Every horizontal step restores the locked position');
}
assert.equal(prevented,120);
assert.equal(scrubbed.length,119,'The first two moves remain inside the 4px direction-lock threshold');
plotEvents.touchend({touches:[]});
assert.equal(plot.detailsOpen,true,'Ending a scrub keeps details open');
plotEvents.touchstart(event(100,100));plotEvents.touchmove(event(100,145));
assert.equal(prevented,120,'Vertical movement is not intercepted');
plotEvents.touchcancel();
tapPlot(85);
assert.equal(plot.detailsOpen,false);
picker.open=true;plotEvents.click({pointerType:'mouse',clientX:140});
assert.equal(plot.detailsOpen,true);
assert.deepEqual(scrubbed.at(-1),[140,false]);
console.log('120-move mobile scrubbing, native panning lock, vertical scroll and tap checks passed');

// Keyboard browsing reuses the current card and skips input fields.
const keyEvents={}, keyShown=[];
const keys=vm.createContext({
  document:{addEventListener:(name,fn)=>{keyEvents[name]=fn;}},signal:undefined,
  detailsOpen:true,selectedHour:0,n:168,
  scroll:{scrollWidth:1680,clientWidth:360,scrollLeft:0},
  clearCursor(){keys.detailsOpen=false;},paintCursor(){},showHour(i){keyShown.push(i);},
});
vm.runInContext(section(composite,"  document.addEventListener('keydown'","  document.addEventListener('click'"),keys);
for(let i=0;i<200;i++)keyEvents.keydown({key:'ArrowRight',preventDefault(){}});
assert.equal(keys.selectedHour,167);
assert.equal(keyShown.length,167);
keyEvents.keydown({key:'ArrowLeft',target:{tagName:'INPUT'},preventDefault(){throw Error('Input intercepted');}});
assert.equal(keys.selectedHour,167);
for(let i=0;i<200;i++)keyEvents.keydown({key:'ArrowLeft',preventDefault(){}});
assert.equal(keys.selectedHour,0);
keyEvents.keydown({key:'Escape'});
assert.equal(keys.detailsOpen,false);
console.log('Keyboard hourly bounds, input exclusion and Escape close passed');

// Moving the guide must not access or dirty the weather SVG.
const guide=vm.createContext({cursor:{style:{setProperty(){}},hidden:true},scroll:{scrollLeft:115.25,clientWidth:360},mainChart:{step:5.125},selectedHour:null});
vm.runInContext(section(composite,'  function paintCursor()','  function fitTimelineEdges()'),guide);
for(let i=23;i<90;i++){
  guide.selectedHour=i;guide.paintCursor();
  assert.equal(guide.cursor.hidden,false);
  const x=(i+.5)*guide.mainChart.step-guide.scroll.scrollLeft;
  assert.equal(guide.cursor.style.transform,`translate3d(${x-.5}px,0,0)`);
}
guide.scroll.scrollLeft=0;guide.paintCursor();assert.ok(guide.cursor.hidden);
guide.mainChart.step=2;guide.paintCursor();assert.equal(guide.cursor.style.transform,'translate3d(178.5px,0,0)');
guide.selectedHour=null;guide.paintCursor();assert.ok(guide.cursor.hidden);
console.log('Independent HTML hour guide tracks fractional scrolling and zoom without SVG work');

const airContext=vm.createContext({URLSearchParams});
vm.runInContext(section(appSource,'function mergeAir(','async function load('),airContext);
const forecast={hourly:{time:['a','b','c']}};
airContext.mergeAir(forecast,{hourly:{time:['b','c'],cn_aqi:[10,null],pm10:[20,30],pm2_5:[5,7]},current:{cn_aqi:10}});
assert.deepEqual(Array.from(forecast.hourly.cn_aqi),[null,10,null]);
assert.deepEqual(Array.from(forecast.hourly.pm10),[null,20,30]);
airContext.mergeAir(forecast,null);
assert.deepEqual(Array.from(forecast.hourly.pm2_5),[null,null,null]);
const gpsQuery=new URLSearchParams(airContext.airQuery({name:'我的位置',autoLocated:true,latitude:32,longitude:118},'Asia/Shanghai'));
assert.equal(gpsQuery.has('gps'),false);assert.equal(gpsQuery.get('timezone'),'Asia/Shanghai');assert.equal(gpsQuery.has('city'),false);
const cityQuery=new URLSearchParams(airContext.airQuery({name:'南京市',adcode:'320106',country:'中国',latitude:32,longitude:118}));
assert.equal(cityQuery.get('adcode'),'320106');assert.equal(cityQuery.get('city'),'南京市');
airContext.mergeAir(forecast,{source:'cnemc',current:{cn_aqi:50},hourly:{time:['b'],cn_aqi:[50],pm2_5:[29]}});
assert.deepEqual(Array.from(forecast.hourly.pm2_5),[null,29,null]);assert.equal(forecast.air.current.cn_aqi,50);
console.log('Air quality timestamp alignment and unavailable-data checks passed');

const nowContext=vm.createContext({});
vm.runInContext(section(appSource,'function currentHourPosition(','const statusTimers'),nowContext);
assert.equal(nowContext.currentHourPosition(['2026-12-05T17:00','2026-12-05T18:00'],'2026-12-05T18:30'),1.5);
assert.equal(nowContext.currentHourPosition(['2026-12-05T18:00'],'2026-12-06T18:30'),null);
console.log('Current-hour timeline position checks passed');

const miniEvents={},moves=[];
const overview=vm.createContext({
  mini:{getBoundingClientRect:()=>({left:0,width:100}),querySelectorAll:()=>[],addEventListener:(name,fn)=>{miniEvents[name]=fn;},setPointerCapture(){}},
  windowBox:{contains:()=>true},drag:null,position:20,span:40,n:100,
  go:x=>moves.push([x]),setWindow:(left,right)=>moves.push([left,right])
});
vm.runInContext(section(composite,'  const hourAt = e => {','  root._refreshWindUnit ='),overview);
for(const [pointerType,edge] of [['mouse',null],['mouse','left'],['mouse','right'],['touch',null]]){
  let blocked=false,focused=false;
  const target={closest:()=>edge&&{dataset:{edge},focus(){focused=true;}}};
  const press={target,pointerType,pointerId:1,button:0,clientX:30,preventDefault(){blocked=true;}};
  miniEvents.pointerdown(press);assert.equal(blocked,pointerType==='mouse');assert.equal(focused,!!edge);
  miniEvents.pointermove({...press,clientX:35});miniEvents.pointerup(press);
}
assert.deepEqual(moves,[[25],[25,60],[20,65],[25]]);
console.log('Overview mouse drags suppress text selection and retain handle focus and touch scrolling');

async function checkAirNotice(){
  const notice={classList:{toggle(){}}};let timer;
  const app=vm.createContext({requestId:0,URLSearchParams,$:id=>id==='status'?notice:{hidden:true,classList:{add(){},remove(){}}},recordRecentPlace(){},render(){},renderAir(){},scrollToNow(){},clearTimeout(){},setTimeout(fn,delay){timer={fn,delay};},async api(url){if(url.startsWith('/api/air?'))throw Error('unavailable');return {hourly:{time:['2026-12-20T10:00']},daily:{time:['2026-12-20']}};}});
  vm.runInContext(section(appSource,'const statusTimers','async function api(')+section(appSource,'function mergeAir(',"$('search').addEventListener"),app);
  await app.load({latitude:32,longitude:118});
  assert.equal(notice.textContent,'空气质量暂时不可用');assert.equal(timer.delay,3000);timer.fn();assert.equal(notice.textContent,'');
  console.log('Air quality failure notice clears after three seconds');
}
checkAirNotice().catch(error=>{console.error(error);process.exitCode=1;});
