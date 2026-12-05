const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('public/app.js','utf8');
const nodes = {'hour-detail':{hidden:true,dataset:{},style:{},getBoundingClientRect:()=>({height:200})},'hour-content':{innerHTML:''},charts:{querySelectorAll:()=>[{setAttribute(){}}]}};
const h={time:['2026-12-05T00:00','2026-12-05T01:00']};
for(const key of ['temperature_2m','apparent_temperature','precipitation','precipitation_probability','wind_speed_10m','wind_gusts_10m','sunshine_duration','cloud_cover','pressure_msl','relative_humidity_2m','weather_code'])h[key]=[1,2];
const context=vm.createContext({$:id=>nodes[id],data:{hourly:h},W:100,L:0,indices:[0,1],hourWidth:()=>50,x:i=>i*50,detailOpen:false,selectedHour:null,innerWidth:1000,innerHeight:800,num:v=>String(v),windFactor:()=>1,windUnit:'m/s',weather:()=>['','晴']});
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
