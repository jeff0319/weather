const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx=vm.createContext({windFactor:()=>1,windUnit:'m/s'});
vm.runInContext(fs.readFileSync('public/composite.js','utf8'),ctx);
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
