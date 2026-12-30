const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx=vm.createContext({Date,Astronomy:require('../public/vendor/astronomy-2.1.19.min.js'),windFactor:()=>1,windUnit:'m/s'});
vm.runInContext(fs.readFileSync('public/sky.js','utf8'),ctx);
vm.runInContext(fs.readFileSync('public/atmosphere.js','utf8'),ctx);
vm.runInContext(fs.readFileSync('public/composite.js','utf8'),ctx);
assert.equal(ctx.trendStart(89,24,260,false),85);
assert.equal(ctx.trendStart(89,72,260,false),77);
assert.equal(ctx.trendStart(89,168,240,false),72);
assert.equal(ctx.trendStart(89,24,260,true),89);
assert.equal(ctx.trendStart(2,24,260,false),0);
assert.equal(ctx.trendStart(239,72,240,true),168);
const nanjing = new ctx.Astronomy.Observer(32.06,118.78,0);
const winterNoon = ctx.skyBodies(new Date('2026-12-19T04:00Z'),32.06,118.78).noon;
const winterSun = ctx.skyPosition(winterNoon,nanjing,'Sun');
const trackTop=28;
const noonPoint=ctx.skyPoint({...winterSun,progress:.5},362,180,trackTop);
assert.ok(Math.abs(noonPoint.y-(159-131*Math.sin(winterSun.altitude)))<1e-10);
assert.ok(noonPoint.y>trackTop,'Winter noon is below the zenith, not stretched to the top');
assert.equal(noonPoint.x,362/2,'The midpoint of the daily track is centered');
const horizonPoint=ctx.skyPoint({altitude:0,progress:0},362,180,trackTop);
assert.equal(horizonPoint.y,159);
for (const width of [292,312,332,362,412,520]) {
  const height=width<340 ? 210 : 180;
  for (const instant of [winterNoon,new Date('2026-12-20T16:00+08:00'),new Date('2026-12-25T00:00+08:00')]) {
    const sky=ctx.skyBodies(instant,32.06,118.78);
    for (const body of ctx.skyLayout(sky,width,height)) {
      const {radius,top,passage,light,solar}=body;
      assert.equal(light.opacity,ctx.skyLight(sky,solar,1,24000).opacity);
      for (const sample of passage.samples) {
        const {x,y}=ctx.skyPoint(sample,width,height,top);
        assert.ok(x>=radius && x<=width-radius && y>=10+radius && y<=height-5-radius,
          'the entire disc stays clear of the canvas fade');
      }
    }
  }
}
assert.equal(ctx.twilightIntensity(30,1,0,false),0);
assert.equal(ctx.twilightIntensity(-12,1,0,false),0);
const clearGlow = ctx.twilightIntensity(-2,.9,0,false);
assert.ok(clearGlow>.8);
assert.ok(ctx.twilightIntensity(-2,.9,1,true)<clearGlow*.05);
assert.ok(ctx.twilightIntensity(-2,.2,0,false)<clearGlow);
console.log('Unobstructed sky tracks keep weather-based brightness across viewport widths');

const lunarMidnight=new Date('2026-12-25T00:00:00+08:00');
for (const [now,day] of [[winterNoon,true],[lunarMidnight,false]]) {
  const passage=ctx.skyPassage(now,32.06,118.78,day);
  const {samples,index}=passage;
  assert.equal(samples[index].time,+now);
  assert.equal(samples[0].progress,0);
  assert.equal(samples.at(-1).progress,1);
  assert.ok(samples.slice(1,-1).every((p,i)=>p.altitude>0 && p.time>samples[i].time));
  const position=date=>ctx.skyPosition(date,nanjing,day?'Sun':'Moon');
  for (const end of [samples[0],samples.at(-1)]) {
    assert.ok(Math.abs(position(new Date(end.time)).clearance)<.001);
  }
  const center=ctx.skyPoint(samples[index],362,180,trackTop);
  const paths=[], stops=[];
  const canvas={
    globalAlpha:1,save(){},restore(){},beginPath(){},stroke(){},setLineDash(){},
    createLinearGradient:()=>({addColorStop(position,color){stops.push([position,color]);}}),
    fillRect(){assert.fail('Horizon ends must fade without anchor ticks');},
    moveTo(x,y){paths.push([[x,y]]);},lineTo(x,y){paths.at(-1).push([x,y]);},
  };
  ctx.drawSkyTrack(canvas,passage,362,180,trackTop,day);
  assert.equal(paths.length,2);
  assert.deepEqual(stops.map(([at])=>at),[0,.04,.96,1]);
  for (const i of [0,3]) assert.match(stops[i][1],/00$/);
  for (const path of paths) {
    assert.deepEqual(path[0],[center.x,center.y]);
    assert.ok(path.flat().every(Number.isFinite));
    const direction=path===paths[0]?-1:1;
    path.forEach((coords,i)=>{
      const p=ctx.skyPoint(samples[index+direction*i],362,180,trackTop);
      assert.deepEqual(coords,[p.x,p.y]);
    });
  }
  assert.ok(paths[0].at(-1)[0]<center.x && paths[1].at(-1)[0]>center.x);
}
assert.equal(ctx.skyPassage(lunarMidnight,32.06,118.78,true),null);
const polar=ctx.skyPassage(new Date('2026-06-21T12:00Z'),85,0,true);
assert.ok(polar.samples.every(sample=>sample.altitude>0),'polar daylight must not show a false sunset');
console.log('Solar and overnight lunar tracks meet at the disc and stop at the horizon');

const skyAt=time=>ctx.skyBodies(new Date(time+'+08:00'),32.06,118.78);
// Independent reference, Nanjing local time (timeanddate.com, Sun/Moon tables,
// December 2026). Allow for minute precision and small differences in city coordinates.
const dec20=skyAt('2026-12-20T16:00');
for (const [passage,rise,set] of [
  [dec20.solar,'2026-12-20T07:00','2026-12-20T17:03'],
  [dec20.lunar,'2026-12-20T13:28','2026-12-21T03:39'],
]) {
  for (const [point,expected] of [[passage.samples[0],rise],[passage.samples.at(-1),set]]) {
    assert.ok(Math.abs(point.time-Date.parse(expected+'+08:00'))<90000,expected);
  }
}
const overnight=skyAt('2026-12-21T01:00').lunar;
for (const i of [0,-1]) {
  assert.ok(Math.abs(overnight.samples.at(i).time-dec20.lunar.samples.at(i).time)<1000);
}
const together=skyAt('2026-12-19T16:00');
const newMoon=skyAt('2026-12-09T12:00');
assert.ok(newMoon.illumination.fraction<.015);
for (const sky of [together,newMoon]) {
  const items=ctx.skyLayout(sky,362,180);
  assert.equal(items.length,2);
  const [sun,moon]=items;
  assert.ok(sun.solar && !moon.solar);
  for (const {center,passage,top} of items) {
    assert.deepEqual(center,ctx.skyPoint(passage.samples[passage.index],362,180,top));
  }
  const strokes=[];
  ctx.drawSkyTracks({
    globalAlpha:1,save(){},restore(){},beginPath(){},stroke(){strokes.push(this.globalAlpha);},
    createLinearGradient:()=>({addColorStop(){}}),setLineDash(){},moveTo(){},lineTo(){},arc(){},fill(){},
  },items,362,180);
  assert.equal(strokes.length,4,'both tracks need a past and future even at new moon');
}
const midday=skyAt('2026-12-19T12:00'),night=skyAt('2026-12-24T23:30');
for (const [solar,times] of [
  [true,['2026-12-20T07:04','2026-12-20T12:02','2026-12-20T16:59']],
  [false,['2026-12-24T17:16','2026-12-25T00:45','2026-12-25T08:07']]
]) {
  for (const time of times) {
    const scene=skyAt(time);
    const body=ctx.skyLayout(scene,362,180).find(item=>item.solar===solar);
    const expected=ctx.skyRadii(scene,362)[solar?'solar':'lunar'];
    assert.ok(Math.abs(body.radius-expected)<1e-8,'Hero radius matches true scaled angular radius at every altitude');
  }
}
assert.ok(midday.solar && !midday.lunar);
assert.ok(!night.solar && night.lunar);
const near=ctx.skyRadii(night,362),far=ctx.skyRadii(newMoon,362);
assert.ok(near.lunar>far.lunar && near.lunar/near.solar<1.15);
assert.ok(ctx.skyClarity(.5,.5,0,0,false)<ctx.skyClarity(.5,0,0,.5,false));
assert.equal(ctx.skyClarity(1,1,1,1,true),0);
assert.equal(ctx.skyClarity(1,1,0,0,false),0);
assert.ok(ctx.skyClarity(.9,0,0,.9,false)>.5,'high cloud alone can transmit moonlight');
assert.ok(ctx.skyClarity(.9,0,.9,0,false)<ctx.skyClarity(.9,0,0,.9,false));
const cloudyNight=skyAt('2026-12-21T19:53');
const nanjingWeather=ctx.skyWeather({time:'2026-12-21T19:45',weather_code:3,cloud_cover:85},{
  time:['2026-12-21T19:00','2026-12-21T20:00'],visibility:[13620,13600],
  cloud_cover_low:[0,0],cloud_cover_mid:[30,0],cloud_cover_high:[13,98]
});
const [visibleMoon]=ctx.skyLayout(cloudyNight,362,180,nanjingWeather.clarity,nanjingWeather.visibility);
assert.ok(!visibleMoon.solar && visibleMoon.light.opacity>.6 && visibleMoon.light.opacity<1);
assert.equal(ctx.skyLight(cloudyNight,false,nanjingWeather.clarity,300).opacity,0);
for (const solar of [true,false]) {
  const light=ctx.skyLight(solar ? midday : night,solar,.5,24000);
  assert.ok(light.opacity>.5 && light.opacity<1,'boost a partially obscured disc');
}
const hidden=ctx.skyLayout(together,362,180,0,24000);
assert.equal(hidden.length,2);
assert.ok(hidden.every(body=>body.light.opacity===0));
const cloudStrokes=[];
ctx.drawSkyTracks({
  globalAlpha:1,save(){},restore(){},beginPath(){},stroke(){cloudStrokes.push(this.globalAlpha);},
  createLinearGradient:()=>({addColorStop(){}}),setLineDash(){},moveTo(){},lineTo(){},
  arc(){assert.fail('hidden discs must not cut holes in the tracks');},
},hidden,362,180);
assert.equal(cloudStrokes.length,4);
ctx.drawSkyBodies({save(){assert.fail('hidden discs must not leave a silhouette');}},together,hidden);
const flareCanvas={
  spots:0, save(){},restore(){},createRadialGradient:()=>({addColorStop(){}}),
  fillRect(){this.spots++;}
};
const lensTest=sky=>ctx.drawLensFlare(flareCanvas,sky,362,180);
lensTest(hidden);
lensTest(ctx.skyLayout(night,362,180));
const sunny=ctx.skyLayout(midday,362,180);
assert.equal(flareCanvas.spots,0,'no reflections in overcast skies or moonlight');
lensTest(sunny);
assert.ok(flareCanvas.spots>0,'direct sunshine produces a reflection');
assert.equal(ctx.skyLight(newMoon,false,1,24000).opacity,0);
assert.equal(ctx.skyLight(together,true,1,100).opacity,0);
for (const solar of [true,false]) {
  const visible=angle=>ctx.skyLight({...night,[solar?'sun':'moon']:{altitude:angle*Math.PI/180}},solar,1,24000);
  assert.ok(visible(2).rgb[2]<visible(12).rgb[2] && visible(12).rgb[2]<visible(60).rgb[2]);
}
assert.ok(near.lunar>12 && near.solar>12 && near.lunar<16 && near.solar<16);
console.log('Independent Sun and Moon visibility, angular sizes and layered cloud cover passed');

for (const [width,height] of [[1080,320],[1080,285],[670,415]]) {
  const chart = {clientWidth:width,clientHeight:height,viewBox:{baseVal:{width:1080,height:405}}};
  const disc = {setAttribute(key,value){this[key]=value;}};
  ctx.fitChartOverlays({
    querySelector:selector=>selector==='svg'?chart:null,
    querySelectorAll:selector=>selector==='[data-moon-disc]' ? [disc] : [],
  });
  const [,sx,sy] = disc.transform.match(/scale\((\S+) ([^)]*)\)/);
  assert.ok(Math.abs(width/1080*sx-height/405*sy)<1e-6,'the Moon stays round after resizing');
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
  assert.match(result.svg,/<g data-now-guide><title>现在 01:15<\/title>/);
  assert.doesNotMatch(result.svg,/data-now-tag|data-now-pointer|>现在<\/text>/);
  const id=mini?'mini':'main';
  const line=result.svg.match(/<path d="M350 0V\d+" stroke="url\(#([^)]+)\)"[^>]*stroke-dasharray="([^"]+)"/);
  assert.ok(line,'The guide follows the fractional hour even when temperature is missing');
  assert.equal(line[1],id+'-now-line');
  assert.equal(line[2],mini?'none':'3 2.5');
  const gradient=result.svg.split('id="'+line[1]+'"')[1].split('</linearGradient>')[0];
  const opacity=[...gradient.matchAll(/stop-opacity="([^"]+)"/g)].map(m=>Number(m[1]));
  assert.ok(opacity[0]<opacity[1] && opacity.at(-1)<opacity.at(-2),'Both ends of the guide fade');
  if (mini) assert.doesNotMatch(result.svg,/data-now-cap|data-now-anchor/);
  else assert.match(result.svg,/data-now-cap transform="translate\(350 [^)]+\)"><g data-now-anchor>\s*<circle/);
}
const wetChart = ctx.compositeSvg(h,600,false,h.time[0]);
assert.deepEqual(wetChart.airRatios,ctx.compositeSvg(h,600).airRatios,
  'The current-time label must not compress the curves during rain');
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
assert.equal(ctx.metricColor('temperature_2m',26),'#d8eb77');
assert.equal(ctx.metricColor('temperature_2m',null),'inherit');
assert.match(ctx.temperatureGradient(-3,3),/#67caff 50%/);
assert.doesNotMatch(ctx.temperatureGradient(2,2),/NaN|Infinity/);
const paletteLayers = new Set(['temperature','feels','humidity','pressure']);
const full = {...weekend,apparent_temperature:Array(72).fill(-3),relative_humidity_2m:Array(72).fill(75),pressure_msl:Array(72).fill(1020)};
const render = mini => ctx.compositeSvg(full,480,mini,null,0,72,null,paletteLayers).svg;
for (const mini of [false,true]) {
  const svg=render(mini), id=mini?'mini':'main';
  assert.ok(svg.includes('id="'+id+'-humidity"'));
  assert.match(svg,/#d5adff/);
  assert.ok(svg.includes('stroke="url(#'+id+'-temp)" stroke-opacity='));
}
assert.equal(paletteLayers.size,4);
console.log('Compact time ranges, absolute temperature palette and synchronized overview passed');

const edgeLabels = [0,177,260].map(x => ({
  dataset:{thermalLabel:'-9'}, getBBox:()=>({x,y:120,width:24,height:14}),
  getAttribute:key=>key==='x'?x+12:130, setAttribute(key,value){this[key]=value;},
}));
const edgeContainer={clientWidth:200,scrollLeft:0,querySelector:()=>null,querySelectorAll:()=>edgeLabels};
for (const left of [0,90,0]) {
  ctx.fitTemperatureLabels(edgeContainer,{curveBands:()=>[],labelTop:97,labelBottom:285},left);
  assert.deepEqual(edgeLabels.map(label=>label.visibility),left===0
    ? ['visible','visible','hidden'] : ['hidden','visible','visible']);
  for (const label of edgeLabels.filter(label=>label.visibility==='visible')) {
    assert.match(label.transform,/translate\(0 /,'Unobstructed extrema stay at their hour when panning');
  }
}
console.log('Extrema retain their time positions and reappear when panning back');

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

const lightHours = {
  time:['2026-12-20T08:00','2026-12-20T12:00','2026-12-20T17:00'],
  cloud_cover:[100,0,100],cloud_cover_low:[100,0,0],cloud_cover_high:[0,0,100],
  sunshine_duration:[3600,3600,3600],uv_index:[3,9,3],rain:[0,0,1],showers:[0,0,0],
};
const angles = ctx.celestialAngles(lightHours,32.06,118.78,28800);
assert.ok(angles[1].altitude>angles[0].altitude && angles[2].afternoon);
const clouds = lightHours.time.map((_,i)=>ctx.cloudSample(lightHours,i));
assert.ok(clouds[0].density>clouds[2].density);
const cloudAt=(low,mid,high,cover=100)=>ctx.cloudSample({
  cloud_cover:[cover],cloud_cover_low:[low],cloud_cover_mid:[mid],cloud_cover_high:[high]
},0);
const lowDeck=cloudAt(100,0,0), midDeck=cloudAt(0,100,0), highDeck=cloudAt(0,0,100);
const deepDeck=cloudAt(100,100,100);
assert.deepEqual(cloudAt(50,null,50,null),cloudAt(50,null,50,75));
assert.equal(cloudAt(50,null,50,0).opacity,0);
const depth=sample=>sample.above+sample.below;
assert.ok(highDeck.above>midDeck.above && midDeck.above>lowDeck.above);
assert.ok(highDeck.below<midDeck.below && midDeck.below<lowDeck.below);
assert.ok(depth(deepDeck)>depth(lowDeck) && depth(lowDeck)>depth(highDeck));
assert.ok(depth(cloudAt(50,0,0,50))<depth(lowDeck));
assert.equal(depth(cloudAt(0,0,0,0)),0);
assert.ok([lowDeck,midDeck,highDeck,deepDeck,cloudAt(null,null,null)].every(
  c=>c.above>0 && c.above<=1 && c.below>0 && c.below<=1));
const sunThrough=(direct,global,incident)=>ctx.cloudSample({
  cloud_cover:[100],cloud_cover_high:[100],direct_radiation_instant:[direct],
  shortwave_radiation_instant:[global],terrestrial_radiation_instant:[incident]
},0);
assert.ok(sunThrough(275,494,800).opacity<highDeck.opacity);
assert.ok(sunThrough(0,80,800).opacity>highDeck.opacity);
assert.ok(highDeck.opacity<lowDeck.opacity*.4);
assert.equal(sunThrough(0,0,0).opacity,highDeck.opacity);
assert.equal(sunThrough(null,450,800).opacity,highDeck.opacity);
const radiation=(beam,global,incident=800)=>({
  direct_radiation_instant:[beam],shortwave_radiation_instant:[global],
  terrestrial_radiation_instant:[incident]
});
for (const deck of [highDeck,lowDeck,deepDeck]) {
  assert.equal(ctx.solarTransmission(radiation(0,200),0,deck),0);
  assert.equal(ctx.solarTransmission(radiation(0,35,65),0,deck),0);
  assert.equal(ctx.solarTransmission(radiation(256,400),0,deck),.5,'use ground beam once');
  assert.equal(ctx.solarTransmission(radiation(null,300),0,deck),1-deck.opacity);
  assert.equal(ctx.solarTransmission(radiation(15,50,80),0,deck),1-deck.opacity);
}
const indirect=(beam,global)=>ctx.ambientLight(radiation(beam,global),0,deepDeck,45,false).opacity;
assert.ok(indirect(0,220)>indirect(170,220) && indirect(0,90)>0);
const smoothCover=values=>ctx.cloudProfile({time:values,cloud_cover:values,cloud_cover_low:values});
const smoothed=smoothCover([10,10,100,10,10,0,100]);
assert.ok(depth(smoothed[2])<depth(lowDeck)*.6 && depth(smoothed[2])>depth(smoothed[1]));
assert.equal(smoothed[2].cover,1);
assert.equal(smoothed[5].opacity,0);
assert.equal(depth(smoothed[4]),depth(smoothCover([10,10,100,10,10,0,10])[4]));
assert.ok(smoothCover([100,100,100,100,100]).every(c=>Math.abs(depth(c)-depth(lowDeck))<1e-12));
function cloudPixels(samples,altitude=30) {
  const width=samples.length*16, height=80;
  const pixels=new Uint8ClampedArray(4*width*height);
  ctx.trendCloudPixels(samples,samples.map(()=>({altitude})),width,height,pixels);
  return pixels;
}
const gapPixels=cloudPixels(clouds);
const alphaColumn=x=>Array.from({length:80},(_,y)=>gapPixels[4*(48*y+x)+3]);
assert.ok(alphaColumn(8).some(Boolean) && alphaColumn(40).some(Boolean));
assert.ok(alphaColumn(23).every(v=>!v) && alphaColumn(24).every(v=>!v),'clear hour separates cloud banks');
const cloudySpan=Array(12).fill(deepDeck);
const lit=cloudPixels(cloudySpan), dark=cloudPixels(cloudySpan,-15);
assert.deepEqual(lit,cloudPixels(cloudySpan),'same forecast renders stable cloud texture');
const rows=pixels=>Array.from({length:80},(_,y)=>{
  let sum=0;
  for (let x=0;x<192;x++) sum+=pixels[(y*192+x)*4+3];
  return sum;
});
assert.deepEqual(rows(lit),rows(dark),'lighting changes the tint without moving the clouds');
assert.notDeepEqual(lit,dark);
const highRows=rows(cloudPixels(Array(12).fill(highDeck)));
const lowRows=rows(cloudPixels(Array(12).fill(lowDeck)));
assert.ok(rows(lit).filter(v=>v>0).length>lowRows.filter(v=>v>0).length);
assert.ok(highRows.findLastIndex(Boolean)<lowRows.findLastIndex(Boolean));
const shadeAt=(opaque)=>{
  const width=60,height=24,data=new Uint8ClampedArray(width*height*4);
  const image={width,height,data:data.map((_,i)=>i%4===3 && opaque(Math.floor(i/4)%width) ? 255 : 0)};
  ctx.projectCloudShade(image,{width,height,data});
  return (x,y)=>data[4*(x+y*width)+3];
};
const shade=shadeAt(x=>x>=26 && x<=34);
assert.equal(shade(30,0),0,'shadow starts beneath the cloud');
assert.ok(shade(30,6)>shade(30,23),'shadows soften as they descend');
assert.equal(shade(20,6),0,'gaps admit the direct light');
assert.equal(shadeAt(()=>true)(30,6),0,'uniform cloud already accounted for by radiation');
for (const mini of [false,true]) {
  const id = mini?'mini':'main';
  const plot=h=>ctx.compositeSvg(h,300,mini,null,0,3,null,new Set(['clouds'])).svg;
  const ribbon=plot(lightHours);
  assert.match(ribbon,/href="#trend-clouds"/);
  const shadowPlot=ctx.compositeSvg(lightHours,300,mini,null,0,3,null,new Set(['clouds','sunshine']),[],angles).svg;
  assert.match(shadowPlot,/href="#trend-cloud-shade"/);
  assert.doesNotMatch(shadowPlot,/data-hour-cursor/,'the moving guide must stay outside the cloud SVG');
  for (const id of ['trend-clouds','trend-cloud-shade']) {
    const transform=shadowPlot.split('href="#'+id+'"')[1].match(/scale\((\S+) ([^)]+)\)/);
    assert.equal(Number(transform[1])*lightHours.time.length*12,300,'native texture spans the timeline');
  }
  assert.doesNotMatch(ribbon,/href="#trend-cloud-shade"/);
  assert.doesNotMatch(plot({...lightHours,cloud_cover:[0,0,0]}),/href="#trend-clouds"/);
  const glow = ctx.sunshineLayer(lightHours,clouds,angles,10,id,mini,ctx.solarCurve(angles,null,null,10,mini));
  const strip = glow.split('id="'+id+'-solar-tone"')[1].split('</linearGradient>')[0];
  // Compare cloud decks at the same elevation. Color and transmitted light use separate gradients.
  const level = angles.map(()=>angles[1]);
  const light = ctx.sunshineLayer(lightHours,clouds,level,10,id,mini,ctx.solarCurve(level,null,null,10,mini));
  const mask = light.split('id="'+id+'-solar-light"')[1].split('</linearGradient>')[0];
  const gains = [...mask.matchAll(/stop-opacity="([\d.]+)"/g)].map(m=>Number(m[1]));
  assert.ok(gains[0]<gains[2] && gains[2]<gains[1],'low clouds attenuate sunshine more than high clouds');
  assert.ok(strip.includes(ctx.solarColor(Math.sin(angles[0].clearance),true)));
  assert.ok(strip.includes(ctx.solarColor(Math.sin(angles[2].clearance),false)));
  const uv = ctx.ultravioletLayer(lightHours,10,id,mini,100);
  assert.ok(uv.includes('url(#'+id+'-uv-wet)') && uv.includes('url(#'+id+'-uv-dry)'));
  assert.doesNotMatch(glow+ribbon+uv,/NaN|Infinity|undefined/);
  const firstBar = data => ctx.ultravioletLayer(data,10,id,mini,100).match(/<path d="([^"]+)"/)[1];
  assert.equal(firstBar(lightHours),firstBar({...lightHours,uv_index:[3,12,3]}));
}
assert.ok(ctx.uvRatio(3)<ctx.uvRatio(9));
assert.equal(ctx.uvRatio(16),1);
console.log('Cloud gaps, solar colors, attenuation and fixed UV scales passed in both charts');

const readings=[4,4,5,12,-3,1,1,null,0,2];
const curve=ctx.hourlyCurve(readings,i=>i*10,t=>t,20);
assert.equal(curve.path.split('M').length-1,2);
assert.equal(curve.area.split('Z').length-1,2);
assert.equal(curve.at(6,.5),null);
assert.equal(curve.at(7,.5),null);
for (let i=0;i<readings.length-1;i++) {
  const a=readings[i],b=readings[i+1];
  if (a===null || b===null) continue;
  assert.equal(curve.at(i,0),a);
  assert.equal(curve.at(i,1),b);
  for (let j=1;j<100;j++) {
    const t=curve.at(i,j/100);
    assert.ok(t>=Math.min(a,b) && t<=Math.max(a,b),'curve cannot invent a new extreme');
  }
}
const trend={
  time:Array.from({length:168},(_,i)=>new Date(Date.UTC(2026,11,19,i)).toISOString().slice(0,16)),
  temperature_2m:Array.from({length:168},(_,i)=>Math.sin(i*Math.PI/12)*6),
};
const nowTime=trend.time[9].slice(0,14)+'30';
const weekChart=ctx.compositeSvg(trend,360,false,nowTime);
assert.doesNotMatch(weekChart.svg,/data-time-tick/);
assert.equal((weekChart.svg.match(/data-date-label/g)||[]).length,7);
assert.equal((weekChart.svg.match(/data-series="temperature"/g)||[]).length,14);
assert.match(weekChart.svg,/data-now-dot/);
assert.match(weekChart.svg,/id="main-air" d="M[^"]*C/);
const smallChart=ctx.compositeSvg(trend,320,true,nowTime);
assert.match(smallChart.svg,/id="mini-air" d="M[^"]*C/);
assert.match(smallChart.svg,/data-now-dot/);
assert.doesNotMatch(smallChart.svg,/data-now-tag/);
assert.doesNotMatch(ctx.compositeSvg(trend,360,false,nowTime,0,168,null,new Set(['wind'])).svg,/data-now-dot|id="main-air"/);
const threeDays=ctx.compositeSvg(trend,840,false,nowTime,0,72);
assert.match(threeDays.svg,/data-time-tick [^>]*>06<\/text>/);
assert.doesNotMatch(threeDays.svg,/>00:00<\/text>/);
const datePill={dataset:{start:'0',span:'120',fullWidth:'50'},setAttribute(k,v){this[k]=v;},previousElementSibling:{setAttribute(k,v){this[k]=v;}}};
ctx.centerDate(datePill);
assert.equal(datePill.x,60);
assert.equal(datePill.previousElementSibling.x,35);
datePill.dataset.start='120';
ctx.centerDate(datePill);
assert.equal(datePill.x,180);
assert.equal(datePill.previousElementSibling.x,155);
assert.equal(datePill.visibility,'visible');
console.log('Monotone hourly curves, gaps, now markers and centered day labels passed');

const wholeMoonPosition = svg => svg.match(/data-moon-phase transform="([^"]+)"/)[1];
for (const [latitude,longitude,offset] of [[32.06167,118.77778,28800],[-33.87,151.21,39600],[40.71,-74.01,-18000]]) {
  const passages=ctx.lunarPeriods(trend.time,latitude,longitude,offset);
  assert.ok(passages.length>=6);
  for (const passage of passages) {
    const instant=new Date(Date.parse(passage.peak+'Z')-offset*1000);
    const sky=ctx.skyBodies(instant,latitude,longitude);
    assert.equal(passage.illumination.fraction,sky.illumination.fraction);
    const symbol=ctx.moonSymbol(passage);
    const degrees=Number(symbol.match(/rotate\(([^ ]+) 10 10\)/)[1]);
    assert.ok(Math.abs(degrees*Math.PI/180-sky.rotation)<1e-10);
    assert.ok(symbol.includes('照亮 '+Math.round(sky.illumination.fraction*100)+'%'));
    assert.ok(passage.peak>=passage.from && passage.peak<=passage.to);
  }
  const passage=passages[1];
  const day={sunset:[passage.peak]};
  const layer=new Set(['daylight','celestialTimes']);
  for (const width of [350,1050]) {
    const {svg}=ctx.compositeSvg(trend,width,false,null,0,168,day,layer,[passage]);
    const [,x,y,scale]=svg.match(/data-moon-phase transform="translate\((\S+) (\S+)\) scale\(([^)]+)\)/);
    const hour=(Date.parse(passage.peak+'Z')-Date.parse(trend.time[0]+'Z'))/3600000;
    assert.ok(Number(y)+19*Number(scale)<39,'Moon stays above the horizon and sunset label');
    assert.match(svg,/data-solar-event="sunset"/);
    assert.match(svg,/viewBox="0 0 [0-9]+ 405"/);
    const alone=ctx.compositeSvg(trend,width,false,null,0,168,null,layer,[passage]).svg;
    assert.equal(wholeMoonPosition(svg),wholeMoonPosition(alone));
    assert.ok(Math.abs(Number(x)+10*Number(scale)-(hour+.5)*width/168)<1e-6);
  }
}
console.log('Moon illumination, local tilt and chart time agree with the sky across hemispheres and time zones');

const solarDay={sunrise:['2026-12-19T07:00'],sunset:['2026-12-19T17:03']};
const coincidentMoon={...ctx.lunarPeriods(trend.time,32.06,118.78,28800)[1],peak:solarDay.sunset[0]};
for (const hours of [24,72,168]) {
  const width=292*trend.time.length/hours;
  const renderSky=(daily,layers)=>ctx.compositeSvg(trend,width,false,null,0,hours,daily,new Set(layers),[coincidentMoon]).svg;
  const sky=renderSky(solarDay,['daylight','celestialTimes']);
  assert.equal(wholeMoonPosition(sky),wholeMoonPosition(renderSky(null,['daylight'])));
  assert.match(sky,/viewBox="0 0 [\d.]+ 405"/);
  assert.equal((sky.match(/data-solar-event=/g)||[]).length,2);
  if (hours < 168) {
    assert.match(sky,/data-lunar-event="moonrise"/);
    assert.match(sky,/data-celestial-time="lunar"[^>]+y="53"/);
  }
  for (const kind of ['solar','lunar']) {
    const dots=[...sky.matchAll(new RegExp('data-horizon-dot="'+kind+'" cx="([^"]+)" cy="39"','g'))];
    const labels=[...sky.matchAll(new RegExp('data-celestial-time="'+kind+'" x="([^"]+)"','g'))];
    assert.ok(dots.length>0);
    assert.deepEqual(dots.map(m=>m[1]),labels.map(m=>m[1]));
  }
  assert.doesNotMatch(sky,/data-symbol|data-solar-symbol/);
  assert.ok(sky.includes('>07:00</text>') && sky.includes('>17:03</text>'));
  assert.equal(sky.includes('y="24" text-anchor="middle" fill="#ffb28c"'),hours===168);
  assert.doesNotMatch(renderSky(solarDay,['daylight']),/data-solar-event|data-lunar-event/);
  assert.doesNotMatch(renderSky(solarDay,['celestialTimes']),/data-moon-phase/);
  assert.doesNotMatch(renderSky(solarDay,['sunshine']),/data-solar-event|data-lunar-event|data-moon-phase/);
  const shortDay=renderSky({...solarDay,sunset:['2026-12-19T07:20']},['celestialTimes']);
  assert.match(shortDay,/y="24"[^>]*>07:20<\/text>/);
}
console.log('Moon and solar tracks, responsive symbols and independent daylight/time controls passed');

const overcastHours={...lightHours,sunshine_duration:[0,0,0]};
const skyAngles=ctx.celestialAngles(overcastHours,32.06,118.78,28800);
assert.ok(skyAngles[1].altitude>30,'diffuse light also needs solar height on cloudy days');
const clear={cover:0,density:0}, overcast={cover:1,density:1};
const noonLight=ctx.ambientLight({},0,clear,35,false);
const morningLight=ctx.ambientLight({},0,clear,7,false);
assert.ok(noonLight.opacity>morningLight.opacity);
assert.notEqual(morningLight.color,ctx.ambientLight({},0,clear,7,true).color);
assert.equal(ctx.ambientLight({},0,clear,-5,false).opacity,0);
assert.ok(ctx.ambientLight({},0,overcast,35,false).opacity<noonLight.opacity);
assert.notEqual(ctx.ambientLight({rain:[1]},0,overcast,30,false).color,
  ctx.ambientLight({snowfall:[1]},0,overcast,30,false).color);
const dayHours={...trend,sunshine_duration:trend.time.map(()=>0)};
const allAngles=ctx.celestialAngles(dayHours,32.06,118.78,28800);
const dayTimes={...solarDay,time:['2026-12-19']};
function assertNowGuide(svg,time,x) {
  const guides=[...svg.matchAll(/data-now-guide><title>现在 ([^<]+)<\/title>\s*<path d="M(\S+) 0V/g)];
  assert.equal(guides.length,1);
  assert.equal(guides[0][1],time.slice(11,16));
  assert.ok(Math.abs(Number(guides[0][2])-x)<1e-8);
  assert.doesNotMatch(svg,/data-solar-now|data-lunar-now|data-moon-leader|data-moon-offset/);
}
const toX=time=>time.includes('17:03')?87.75:37.5;
assert.notEqual(ctx.solarColor(.05,true),ctx.solarColor(.05,false));
for (const mini of [false,true]) {
  const curve=ctx.solarCurve(allAngles,dayTimes,toX,5,mini);
  const noon=curve.points.find(p=>p.x===62.5);
  assert.ok(Math.abs(curve.horizon-noon.y-(mini?9:32)*noon.height)<1e-8);
  for (const x of [37.5,87.75]) assert.equal(curve.at(x).y,curve.horizon);
  assert.ok(curve.at(2.5).y>curve.horizon && curve.at(50).y<curve.horizon);
  assert.ok(curve.at(50).rising && !curve.at(76).rising);
  for (const sign of [-1,1]) {
    const polarCurve=ctx.solarCurve([.2,.5,1.1,1.5].map(a=>({clearance:a*sign})),null,null,5,mini);
    assert.ok(polarCurve.points.every((p,i,pts)=>!i || sign*(pts[i-1].y-p.y)>0));
  }
  for (const [clock,x] of [['09:30',50],['02:30',15],['17:03',87.75]]) {
    const {svg}=ctx.compositeSvg(dayHours,840,mini,'2026-12-19T'+clock,0,72,dayTimes,new Set(['sunshine','daylight','temperature']),[],allAngles);
    assertNowGuide(svg,'2026-12-19T'+clock,x);
    assert.ok(svg.includes('-solar-arc" d="'+curve.path+'"'));
    assert.equal(Math.sign(curve.at(x).y-curve.horizon),clock==='02:30'?1:clock==='17:03'?0:-1);
    assert.doesNotMatch(svg,/NaN|undefined|Infinity/);
  }
  const id=mini?'mini':'main';
  const arcFor=h=>ctx.compositeSvg(h,840,mini,null,0,72,dayTimes,new Set(['sunshine']),[],allAngles).svg;
  const cloudy=arcFor({...dayHours,cloud_cover:trend.time.map(()=>100),cloud_cover_low:trend.time.map(()=>100)});
  assert.match(cloudy,/data-horizon/);
  const clearDay=arcFor({...dayHours,sunshine_duration:trend.time.map(()=>3600)});
  const arc=svg=>svg.match(/-solar-arc" d="([^"]+)"/)[1];
  assert.equal(arc(cloudy),arc(clearDay),'clouds and sunshine minutes must not interrupt the astronomical path');
  assert.equal(arc(cloudy).split('M').length-1,1);
  assert.doesNotMatch(cloudy,/NaN|undefined|Infinity/);
  const {svg}=ctx.compositeSvg(dayHours,840,mini,null,0,72,dayTimes,new Set(['daylight']),[],allAngles);
  assert.ok(svg.includes('fill="url(#'+id+'-daylight)" mask="url(#'+id+'-day-mask)" opacity="'+(mini?'0.6':'1')+'"'));
  assert.doesNotMatch(svg,/NaN|undefined|Infinity/);
  const daylight=svg.split('id="'+id+'-daylight">')[1].split('</linearGradient>')[0];
  const offsets=[...daylight.matchAll(/offset="([^"]+)"/g)].map(m=>Number(m[1]));
  assert.ok(offsets.every((v,i)=>v>=0 && v<=1 && (!i || v>=offsets[i-1])));
  assert.ok(Math.abs(offsets[0]-7.5/168)<1e-6);
}
for (const hours of [24,72,168]) {
  const {svg}=ctx.compositeSvg(trend,360*168/hours,false,null,0,hours,dayTimes);
  assert.match(svg,/data-date-label [^>]+font-size="11"/);
  if (hours<168) {
    assert.doesNotMatch(svg,/data-solar-symbol/);
    assert.match(svg,/data-time-tick data-celestial-time="solar" [^>]+y="35"[^>]+font-size="10\.2"/);
  }
}
console.log('Solar-height shading, weather tints, reduced overview light and consistent type sizes passed');

const periods=ctx.lunarPeriods(trend.time,32.06,118.78,28800);
const completeArcs=periods.filter(p=>!p.peakClipped);
assert.ok(periods[0].peakClipped && periods.at(-1).peakClipped);
assert.equal(ctx.phaseForPassage(periods[0],null,null),null);
assert.equal(ctx.phaseForPassage(periods.at(-1),null,null),null);
assert.equal(ctx.phaseForPassage(periods[0],null,trend.time[0]).time,trend.time[0]);
const lunarX=time=>{
  const hour=(Date.parse(time+'Z')-Date.parse(trend.time[0]+'Z'))/3600000;
  return hour>=0 && hour<trend.time.length ? (hour+.5)*5 : null;
};
const arc=ctx.lunarCurve(allAngles,periods,lunarX,5);
const crossing=periods.findIndex(p=>p.rise.startsWith('2026-12-20'));
const passage=periods[crossing];
// JPL Horizons, 118.77778 E / 32.06167 N, airless AZ/EL and illuminated fraction,
// 2026-12-20 UTC+8. Bright limb measured clockwise from screen right.
const tonight=ctx.lunarPeriods(trend.time,32.06167,118.77778,28800)[crossing];
assert.equal(tonight.peak,'2026-12-20T20:31');
const beforePeak=ctx.lunarAppearance(new Date('2026-12-20T19:16+08:00'),32.06167,118.77778);
for (const [appearance,degrees,fraction] of [[beforePeak,-32.1273,.8226836],[tonight,16.1229,.8255535]]) {
  assert.ok(Math.abs(appearance.rotation*180/Math.PI-degrees)<.02);
  assert.ok(Math.abs(appearance.illumination.fraction-fraction)<.0001);
}
const peakSvg=ctx.compositeSvg(dayHours,840,false,'2026-12-20T12:00',0,72,dayTimes,
  new Set(['daylight','moon']),[tonight],allAngles).svg;
assert.match(peakSvg,/月弧最高点 12-20 20:31/);
assert.match(peakSvg,/rotate\(16\.12\d+ 10 10\)/);
assert.equal(arc.horizon,ctx.solarCurve(allAngles,dayTimes,toX,5,false).horizon);
assert.equal(arc.at(lunarX(passage.rise)).y,arc.horizon);
assert.equal(arc.at(lunarX(passage.set)).y,arc.horizon);
assert.ok(arc.at(lunarX('2026-12-20T16:00')).rising);
assert.ok(!arc.at(lunarX('2026-12-21T00:00')).rising);
assert.ok(arc.at(lunarX('2026-12-21T00:00')).y<arc.horizon);
assert.ok(arc.at(lunarX('2026-12-20T08:00')).y>arc.horizon);
assert.equal(arc.path.split('M').length-1,1,'one continuous moon path crosses the horizon');
for (let i=0;i<allAngles.length;i++) {
  const expected=ctx.skyPosition(new Date(trend.time[i]+'+08:00'),nanjing,'Moon').clearance;
  const point=arc.at((i+.5)*5);
  if (point && Math.abs(expected)>.02) assert.equal(point.y<arc.horizon,expected>0);
}
const polarNight=ctx.lunarCurve([-.15,-.3,-.2].map(moonHeight=>({moonHeight})),[],lunarX,5);
assert.ok(polarNight.points.every(p=>p.y>polarNight.horizon),'even a completely submerged arc is drawn');
assert.doesNotMatch(ctx.lunarLayer(arc,'main',false),/stroke-dasharray|NaN|undefined/);
assert.match(ctx.lunarLayer(arc,'main',false),/lunar-silver/);
assert.ok(arc.points[0].y<arc.horizon,'a Moon already up at the start has no artificial rise');
assert.ok(arc.points.at(-1).y<arc.horizon,'do not invent a set at the right edge');
const lunarSvg=(layers,now,mini=false)=>ctx.compositeSvg(dayHours,840,mini,now,0,72,dayTimes,new Set(layers),periods,allAngles).svg;
const during='2026-12-20T16:32';
function assertPeakPhases(svg,curve,mini,width=840) {
  const phases=[...svg.matchAll(/data-moon-phase transform="translate\((\S+) (\S+)\) scale\(([^)]+)\)"><g data-moon-disc>(.*?)<\/g>/gs)];
  assert.equal(phases.length,completeArcs.length,'Exactly one phase per visible culmination');
  assert.equal((svg.match(/data-moon-phase/g)||[]).length,phases.length);
  phases.forEach(([,x,y,scale,disc],i)=>{
    const period=completeArcs[i];
    const anchor=lunarX(period.peak)*width/840;
    const inset=mini?5:9;
    const centerY=Number(y)+10*scale;
    assert.ok(Math.abs(Number(x)+10*scale-Math.max(inset,Math.min(width-inset,anchor)))<1e-8);
    assert.ok(Math.abs(centerY-Math.max(mini?5:11,curve.at(anchor).y-16*scale))<1e-8);
    assert.ok(centerY-8.3*scale*1.24>0,'Phase fits after aspect correction');
    assert.ok(disc.includes('月弧最高点 '+period.peak.slice(5).replace('T',' ')));
    assert.ok(disc.includes('rotate('+period.rotation*180/Math.PI+' 10 10)'));
    assert.ok(disc.includes(ctx.lunarDiscPath(period.illumination.fraction,8,10,10)));
  });
}
const both=lunarSvg(['sunshine','moon','daylight'],during);
assert.equal((both.match(/data-horizon d=/g)||[]).length,1);
assert.match(both,/data-solar-height/);
assertNowGuide(both,during,lunarX(during));
assertPeakPhases(both,arc,false);
assert.doesNotMatch(both,/NaN|Infinity|undefined/);
const moonOnly=lunarSvg(['moon'],'2026-12-20T08:00');
assert.match(moonOnly,/data-lunar-height/);
assert.match(moonOnly,/data-horizon/);
assert.doesNotMatch(moonOnly,/data-solar-height|data-moon-phase/);
for (const mini of [false,true]) {
  const id=mini?'mini':'main';
  const curve=ctx.lunarCurve(allAngles,periods,lunarX,5,mini);
  assert.equal(curve.horizon,ctx.solarCurve(allAngles,dayTimes,toX,5,mini).horizon);
  for (const time of ['2026-12-20T08:15',passage.rise,during,passage.set,'2026-12-21T04:30']) {
    const svg=lunarSvg(['sunshine','moon','daylight','celestialTimes'],time,mini);
    const x=lunarX(time);
    assertNowGuide(svg,time,x);
    assert.ok(svg.includes('id="'+id+'-lunar-arc" d="'+curve.path+'"'));
    const below=time<passage.rise || time>passage.set;
    assert.equal(curve.at(x).y>curve.horizon,below);
    assertPeakPhases(svg,curve,mini);
    if (mini) {
      assert.match(svg,/<path data-lunar-event="moonrise"/);
      assert.doesNotMatch(svg,/data-horizon-dot|data-celestial-time/);
    } else {
      assert.match(svg,/data-horizon-dot="lunar"/);
      assert.match(svg,/data-horizon-dot="solar"/);
    }
    assert.ok(svg.includes('url(#'+id+'-lunar-silver)'));
    assert.ok(svg.includes('url(#'+id+'-moon-lit)'));
    assert.equal((svg.match(/data-solar-event/g)||[]).length,2);
    assert.match(svg,/data-lunar-event=/);
    assert.doesNotMatch(svg,/NaN|Infinity|undefined/);
  }
  assert.doesNotMatch(lunarSvg(['sunshine','daylight'],during,mini),/data-lunar-/);
  assertPeakPhases(lunarSvg(['moon','daylight'],during,mini),curve,mini);
  assert.doesNotMatch(lunarSvg(['moon'],during,mini),/data-solar-|data-moon-phase/);
  assert.match(lunarSvg(['moon'],during,mini),/data-horizon d="M0 /);
  assert.ok(lunarSvg(['moon'],during,mini).includes('data-horizon d="M0 '+curve.horizon+'H'));
}
const overview=lunarSvg(['sunshine','moon','daylight'],during,true);
const mainIds=new Set([...both.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]));
for (const [,id] of overview.matchAll(/ id="([^"]+)"/g)) assert.ok(!mainIds.has(id),id);
assert.doesNotMatch(overview,/data-time-tick/);
console.log('Continuous lunar arc, horizon crossings, phase margins and layer controls passed');

for (const mini of [false,true]) {
  const plot=lunarSvg(['sunshine','moon','daylight'],during,mini);
  const solar=ctx.solarCurve(allAngles,dayTimes,toX,5,mini);
  const sunRadius=x=>Number(ctx.solarMarker(solar,x,mini,mini?'mini':'main').match(/data-sun-core r="([^"]+)"/)[1]);
  const sun=sunRadius(50);
  assert.equal(sunRadius(15),sun);
  const moon=8*Number(plot.match(/data-moon-phase transform="translate\([^)]+\) scale\(([^)]+)\)/)[1]);
  assert.ok(moon<sun && moon>=.75*sun,'Peak phases stay smaller than the sun and legible');
  const gap=sun+moon+(mini?1.5:3);
  for (const dy of [0,3,-3,gap-.01,gap,gap+1,-gap-1]) {
    const dx=ctx.moonMarkerShift(135,dy,sun,moon,100,440,mini);
    if (Math.abs(dy)>=gap) assert.equal(dx,0,'separate bodies stay on the now line');
    else {
      assert.ok(dx>0);
      assert.ok(Math.abs(Math.hypot(dx,dy)-gap)<1e-8,'minimum horizontal clearance');
      assert.equal(ctx.moonMarkerShift(437,dy,sun,moon,100,440,mini),-dx,'flip at the right edge');
    }
  }
  assert.equal(ctx.moonMarkerShift(99,0,sun,moon,100,440,mini),0,'no detached phase after scrolling');
}
console.log('Sun and Moon collision clearance and viewport edges passed');

for (const fraction of [0,.1,.5,.74,1]) {
  const symbol=ctx.moonSymbol({illumination:{phase:.2,fraction},rotation:.7});
  assert.ok(symbol.includes('d="'+ctx.lunarDiscPath(fraction,8,10,10)+'"'));
}
for (const time of [during,'2026-12-21T01:30']) {
  const sky=skyAt(time);
  const live=ctx.compositeSvg(dayHours,840,false,time,0,72,dayTimes,
    new Set(['sunshine','moon','daylight']),periods,allAngles,sky).svg;
  const phase=ctx.phaseForPassage(passage,sky,time);
  assert.equal(phase.appearance,sky);
  assert.equal(phase.time,time);
  const symbol=ctx.moonSymbol(phase.appearance);
  assert.ok(symbol.includes('rotate('+sky.rotation*180/Math.PI+' 10 10)'));
  assert.ok(symbol.includes(ctx.lunarDiscPath(sky.illumination.fraction,8,10,10)));
  // Live sky changes move the guide, while the charts retain each peak's appearance across midnight.
  assertNowGuide(live,time,lunarX(time));
  assertPeakPhases(live,arc,false);
  const mini=ctx.compositeSvg(dayHours,336,true,time,0,168,dayTimes,
    new Set(['sunshine','moon','daylight']),periods,allAngles,sky).svg;
  const miniX=t=>lunarX(t)*336/840;
  assertNowGuide(mini,time,miniX(time));
  assertPeakPhases(mini,ctx.lunarCurve(allAngles,periods,miniX,2,true),true,336);
  assert.doesNotMatch(live+mini,/moon-shadow/);
  assert.equal(ctx.phaseForPassage(completeArcs[0],sky,time).time,completeArcs[0].peak);
}
const skyHeight=180;
const backgroundMoon=ctx.skyLayout(dec20,362,skyHeight).find(body=>!body.solar);
const relativeHeight=(skyHeight-21-backgroundMoon.center.y)/(skyHeight-21-trackTop);
const mainRelative=(arc.horizon-arc.at(lunarX('2026-12-20T16:00')).y)/32;
assert.ok(Math.abs(relativeHeight-mainRelative)<.01,'Hero and main chart use the same normalized lunar altitude');
console.log('Live lunar orientation and physical elevation agree between the Hero and forecast');

// Solar/lunar charts share a sine-of-clearance projection, including below
// the horizon. Latitude, season and midnight must not introduce a Moon scale.
for (const latitude of [-60,0,32.06,65]) {
  const observer=new ctx.Astronomy.Observer(latitude,118.78,0);
  for (const day of ['2026-06-21','2026-12-23']) {
    const times=Array.from({length:48},(_,i)=>new Date(Date.parse(day+'T00:00Z')+i*3600000).toISOString().slice(0,16));
    const angles=ctx.celestialAngles({time:times},latitude,118.78,28800);
    const lunar=ctx.lunarCurve(angles,[],()=>null,5);
    for (let i=0;i<times.length;i++) {
      const moon=ctx.skyPosition(new Date(times[i]+'+08:00'),observer,'Moon');
      assert.ok(Math.abs(angles[i].moonHeight-Math.sin(moon.clearance))<1e-12);
      const sameSolar=ctx.solarCurve([{clearance:moon.clearance}],null,null,5);
      assert.ok(Math.abs(lunar.at((i+.5)*5).y-sameSolar.at(2.5).y)<1e-10,'Equal altitudes have equal chart heights');
    }
  }
}
const equalAngles=[15,30,60,85].map(degrees=>({clearance:degrees*Math.PI/180,moonHeight:Math.sin(degrees*Math.PI/180)}));
for (const mini of [false,true]) {
  const sun=ctx.solarCurve(equalAngles,null,null,5,mini),moon=ctx.lunarCurve(equalAngles,[],()=>null,5,mini);
  assert.deepEqual(Array.from(moon.points,p=>p.y),Array.from(sun.points,p=>p.y));
  assert.ok(moon.points.every((p,i,all)=>!i || p.y<all[i-1].y));
  const culmination=ctx.lunarCurve(equalAngles,[{peak:'peak',peakHeight:.999}],()=>12,5,mini);
  assert.ok(Math.abs(culmination.at(12).y-(culmination.horizon-(mini?9:32)*.999))<1e-10);
}
console.log('Main and overview Sun/Moon tracks use one absolute angular scale across seasons and midnight');

// A wide forecast makes aspect-corrected text tall in SVG units. Never let
// collision avoidance move its glyphs outside the fixed clock lanes.
for (const kind of ['solar','lunar']) {
  const top=kind==='solar'?2:44,bottom=kind==='solar'?36:74;
  for (const scale of [.65,1,1.5,2.6,4,7,12]) {
    for (const y of kind==='solar'?[35,24]:[53,64]) {
      for (const sunY of [7,15,25,35,39,44,55,62]) {
        const box={x:90,y:y-7,width:22,height:9};
        const sun={x:100,y:sunY,radius:5.8};
        const placement=ctx.celestialClockPlacement(kind,y,box,scale,100,sun);
        assert.ok(Number.isFinite(placement.shift));
        if (!placement.hidden) {
          const glyphTop=y+placement.shift-7*scale;
          const glyphBottom=glyphTop+9*scale;
          assert.ok(glyphTop>=top-1e-9 && glyphBottom<=bottom+1e-9,'Every visible clock fits its lane');
          assert.ok(glyphBottom<=sunY-7.8*scale+1e-9 || glyphTop>=sunY+7.8*scale-1e-9,'Every visible clock clears the solar disc');
        }
      }
    }
  }
}
const oldOverflowCase=ctx.celestialClockPlacement('solar',35,{x:90,y:28,width:22,height:9},2.6,100,{x:100,y:20,radius:5.8});
assert.equal(oldOverflowCase.hidden,true,'Omit an impossible clock rather than sending it above the SVG');
const farClock=ctx.celestialClockPlacement('solar',35,{x:90,y:28,width:22,height:9},1,100,{x:300,y:20,radius:5.8});
assert.deepEqual({...farClock},{shift:-1,hidden:false});
console.log('Bounded solar/lunar clock lanes, large forecast aspect ratios and safe omission passed');
for (const aspect of [1,2.6,5]) {
  const attributes={x:'100',y:'35','data-celestial-time':'solar'};
  let reads=0;
  const label={dataset:{},getAttribute:key=>attributes[key],setAttribute:(key,value)=>{attributes[key]=value;},
    getBBox(){reads++;return {x:90,y:28,width:22,height:9};}};
  const svg={clientWidth:aspect*405,clientHeight:405,viewBox:{baseVal:{width:405,height:405}}};
  const sun={transform:{baseVal:{getItem:()=>({matrix:{e:100,f:20}})}},
    querySelector:()=>({r:{baseVal:{value:5.8}}})};
  const container={scrollLeft:0,clientWidth:405,
    querySelector:selector=>selector==='svg'?svg:selector==='[data-solar-now]'?sun:null,
    querySelectorAll:selector=>selector.startsWith('svg text')?[label]:[]};
  ctx.fitChartOverlays(container);
  const first=attributes.transform,hidden=attributes.visibility;
  for(let i=0;i<60;i++)ctx.fitChartOverlays(container);
  assert.equal(attributes.transform,first,'Repeated fitting never compounds the translation');
  assert.equal(attributes.visibility,hidden);
  assert.equal(reads,1,'Clock geometry is cached, not measured on every fit');
  assert.equal(label.dataset.clockOccluded,hidden==='hidden'?'1':'0');
}
console.log('Real overlay fitting caches glyph bounds and never compounds label shifts');
