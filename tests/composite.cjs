const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx=vm.createContext({SunCalc:require('../public/vendor/suncalc-1.9.0.js'),windFactor:()=>1,windUnit:'m/s'});
vm.runInContext(fs.readFileSync('public/sky.js','utf8'),ctx);
vm.runInContext(fs.readFileSync('public/composite.js','utf8'),ctx);
const winterNoon = ctx.SunCalc.getTimes(new Date('2026-12-19T04:00Z'),32.06,118.78).solarNoon;
const winterSun = ctx.SunCalc.getPosition(winterNoon,32.06,118.78);
const titleGap = {left:210,right:260,y:34};
const noonPoint = ctx.skyPoint(winterSun,winterSun.altitude,362,180,titleGap);
assert.equal(noonPoint.y,titleGap.y);
assert.ok(noonPoint.x>=titleGap.left && noonPoint.x<=titleGap.right);
const horizonPoint = ctx.skyPoint({altitude:0,azimuth:-1},winterSun.altitude,362,180,titleGap);
assert.equal(horizonPoint.y,155);
const windLabel = {left:0,right:106,top:146,bottom:163};
const shifted = ctx.clearSkyPoint(horizonPoint,362,180,[windLabel],14);
assert.ok(shifted.x>=windLabel.right+14);
assert.equal(shifted.y,horizonPoint.y);
assert.equal(ctx.twilightIntensity(30,1,0,false),0);
assert.equal(ctx.twilightIntensity(-12,1,0,false),0);
const clearGlow = ctx.twilightIntensity(-2,.9,0,false);
assert.ok(clearGlow>.8);
assert.ok(ctx.twilightIntensity(-2,.9,1,true)<clearGlow*.05);
assert.ok(ctx.twilightIntensity(-2,.2,0,false)<clearGlow);
console.log('Winter sun reaches the city row, avoids readings, and twilight follows weather');

const lunarMidnight=new Date('2026-12-25T00:00:00+08:00');
for (const [now,day] of [[winterNoon,true],[lunarMidnight,false]]) {
  const passage=ctx.skyPassage(now,32.06,118.78,day);
  const {samples,index}=passage;
  assert.equal(samples[index].time,+now);
  assert.equal(samples[0].progress,0);
  assert.equal(samples.at(-1).progress,1);
  assert.ok(samples.slice(1,-1).every((p,i)=>p.altitude>0 && p.time>samples[i].time));
  const position=day ? ctx.SunCalc.getPosition : ctx.SunCalc.getMoonPosition;
  for (const end of [samples[0],samples.at(-1)]) {
    assert.ok(Math.abs(position(new Date(end.time),32.06,118.78).altitude)<.001);
  }
  const peak=day ? winterSun.altitude : Math.PI/2;
  const center=ctx.skyPoint(samples[index],peak,362,180,titleGap);
  const paths=[];
  const canvas={
    globalAlpha:1,save(){},restore(){},beginPath(){},stroke(){},setLineDash(){},
    createLinearGradient:()=>({addColorStop(){}}),
    moveTo(x,y){paths.push([[x,y]]);},lineTo(x,y){paths.at(-1).push([x,y]);},
  };
  center.x+=12;
  ctx.drawSkyTrack(canvas,passage,peak,362,180,titleGap,[],center,day);
  assert.equal(paths.length,2);
  for (const path of paths) {
    assert.deepEqual(path[0],[center.x,center.y]);
    assert.ok(path.flat().every(Number.isFinite));
  }
  assert.ok(paths[0].at(-1)[0]<center.x && paths[1].at(-1)[0]>center.x);
}
assert.equal(ctx.skyPassage(lunarMidnight,32.06,118.78,true),null);
assert.equal(ctx.skyPassage(new Date('2026-06-21T12:00Z'),85,0,true),null);
console.log('Solar and overnight lunar tracks meet at the disc and stop at the horizon');

for (const [width,height] of [[1080,320],[1080,285],[670,415]]) {
  const chart = {clientWidth:width,clientHeight:height,viewBox:{baseVal:{width:1080,height:392}}};
  const disc = {setAttribute(key,value){this[key]=value;}};
  ctx.fitChartOverlays({
    querySelector:()=>chart,
    querySelectorAll:selector=>selector==='[data-moon-disc]' ? [disc] : [],
  });
  const [,sx,sy] = disc.transform.match(/scale\((\S+) ([^)]*)\)/);
  assert.ok(Math.abs(width/1080*sx-height/392*sy)<1e-6,'the Moon stays round after resizing');
}
console.log('Lunar disc aspect ratio preserved on compressed and expanded charts');

const h={time:['2026-12-13T00:00','2026-12-13T01:00','2026-12-13T02:00'],temperature_2m:[1,null,-1],cloud_cover:[100,null,0],sunshine_duration:[0,null,1800],rain:[1,0,null],showers:[.5,0,0],snowfall:[0,2,null],wind_direction_10m:[0,null,180],wind_speed_10m:[2,null,3],is_day:[0,0,1]};
assert.equal(ctx.compositeRain(h,0),1.5);
assert.equal(ctx.compositeRain(h,2),null,'missing rain must not be presented as dry');
for(const mini of [false,true]){
  const result=ctx.compositeSvg(h,600,mini,'2026-12-13T01:15');
  assert.equal(result.rainMax,1.5);
  assert.equal(result.snowMax,2);
  assert.match(result.svg,/fill="#26c9f5"/);
  assert.match(result.svg,/fill="#fff"/);
  assert.doesNotMatch(result.svg,/NaN|undefined|Infinity/);
  assert.match(result.svg,/现在/);
}
console.log('Composite rain/snow separation, missing data, scales, and current-time marker passed');

const sameWater = {...h, rain:[10,0,0], showers:[0,0,0], snowfall:[0,7,0]};
for (const mini of [false,true]) {
  const {svg} = ctx.compositeSvg(sameWater,600,mini);
  const bars = [...svg.matchAll(/<rect [^>]*height="([^"]+)" rx="[^"]+" fill="(?:#26c9f5|#fff)"/g)];
  assert.equal(bars.length,2);
  assert.equal(bars[0][1],bars[1][1],'equal rain and snow water equivalents have equal heights');
}
console.log('Rain and snow share a water-equivalent bar scale');

const weekend = {...h,
  time:Array.from({length:72},(_,i) => `2026-12-${18+Math.floor(i/24)}T${String(i%24).padStart(2,'0')}:00`),
  temperature_2m:Array(72).fill(2),
};
for (const [width,mini] of [[300,false],[96,true]]) {
  const {svg} = ctx.compositeSvg(weekend,width,mini);
  assert.equal((svg.match(/fill="#6fa79e"/g)||[]).length,2);
  const labels = [...svg.matchAll(/<text data-date-label [^>]*fill="([^"]+)"[^>]*>([^<]+)/g)];
  assert.deepEqual(labels.map(match => match.slice(1)), [
    ['#e4effa', mini ? '五18' : '周五 12/18'],
    ['#d1eee5', mini ? '六19' : '周六 12/19'],
    ['#d1eee5', mini ? '日20' : '周日 12/20'],
  ]);
}
console.log('Weekend date colors render in the main chart and narrow overview');

assert.equal(ctx.forecastRange('2026-12-18T11:00','2026-12-21T10:00'),'12月18日 11时 — 21日 10时');
assert.equal(ctx.forecastRange('2026-12-31T18:00','2027-01-01T05:00'),'12月31日 18时 — 1月1日 05时');
assert.equal(ctx.forecastRange('2026-12-19T00:00','2026-12-19T23:00'),'12月19日 00时 — 23时');
assert.equal(ctx.compactHour('2026-12-19T10:15'),'10:15');
assert.equal(ctx.metricColor('temperature_2m',2),ctx.metricColor('apparent_temperature',2));
assert.equal(ctx.metricColor('temperature_2m',2),'#69efc3');
assert.equal(ctx.metricColor('temperature_2m',null),'inherit');
assert.match(ctx.temperatureGradient(-3,3),/#66adff,#66dcff 50%,#69efc3/);
assert.doesNotMatch(ctx.temperatureGradient(2,2),/NaN|Infinity/);
const paletteLayers = new Set(['temperature','feels','humidity','pressure']);
const full = {...weekend,apparent_temperature:Array(72).fill(-3),relative_humidity_2m:Array(72).fill(75),pressure_msl:Array(72).fill(1020)};
const render = mini => ctx.compositeSvg(full,480,mini,null,0,72,null,paletteLayers).svg;
assert.doesNotMatch(render(true),/mini-humidity|#d5adff/);
assert.match(render(false),/main-humidity/);
assert.match(render(false),/#d5adff/);
assert.equal(paletteLayers.size,4);
console.log('Compact time ranges, absolute temperature palette and simplified overview passed');

const edgeLabels = [0,177].map(x => ({
  dataset:{thermalLabel:'-9'}, getBBox:()=>({x,y:120,width:24,height:14}),
  getAttribute:()=>130, setAttribute(key,value){this[key]=value;},
}));
ctx.fitTemperatureLabels({clientWidth:200,scrollLeft:0,querySelector:()=>null,querySelectorAll:()=>edgeLabels},()=>[]);
assert.match(edgeLabels[0].transform,/translate\(4 /);
assert.match(edgeLabels[1].transform,/translate\(-5 /);
console.log('Extrema near both chart edges stay inside the viewport');

for (const [top,bottom,height,side,available] of [
  [250,530,180,'above',232], // Both sides fit, prefer above
  [100,410,180,'below',364],
  [175,560,190,'below',214],
  [205,620,205,'above',187], // Neither fits, choose more room
  [150,603,190,'below',171],
]) {
  const result = ctx.hourCardPlacement({top,bottom},height,10,782);
  assert.equal(result.side,side);
  assert.equal(result.available,available);
}
console.log('Hourly card prefers space above, falls back below and adapts to a short viewport');
