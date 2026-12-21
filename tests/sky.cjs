const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const Astronomy=require('../public/vendor/astronomy-2.1.19.min.js');
const ctx=vm.createContext({Date,Astronomy});
for (const file of ['sky','atmosphere']) {
  vm.runInContext(fs.readFileSync('public/'+file+'.js','utf8'),ctx);
}

const current={time:'2026-12-20T12:30',weather_code:2,cloud_cover:48,wind_speed_10m:4};
const hourly={
  time:['2026-12-20T12:00','2026-12-20T13:00'],
  cloud_cover_low:[10,30],cloud_cover_mid:[5,15],cloud_cover_high:[55,65],
  visibility:[16000,22000],wind_direction_10m:[90,90],
  direct_radiation_instant:[240,360],shortwave_radiation_instant:[410,500],
  terrestrial_radiation_instant:[700,800]
};
const scene=(values={},hour=hourly)=>ctx.skyWeather({...current,...values},hour);
const cloud=scene();
assert.equal(cloud.low,.2);
assert.equal(cloud.mid,.1);
assert.equal(cloud.high,.6);
assert.equal(cloud.visibility,19000);
assert.equal(cloud.drift,-1);
const dim=scene({}, {...hourly,direct_radiation_instant:[0,0],shortwave_radiation_instant:[80,80]});
assert.ok(cloud.sunlight>dim.sunlight && cloud.dim<dim.dim);
assert.equal(cloud.clarity,dim.clarity,'daytime direct radiation does not light the Moon');
for (const incident of [null,0,25]) {
  const lowSun=scene({}, {...hourly,terrestrial_radiation_instant:[incident,incident]});
  assert.equal(lowSun.sunlight,lowSun.clarity);
}
const missing=scene({cloud_cover:null},{time:[]});
assert.equal(missing.cover,.58);
const layers={cloud_cover_low:50,cloud_cover_high:50};
assert.equal(scene({...layers,cloud_cover:null},{time:[]}).cover,.75);
assert.equal(scene({...layers,cloud_cover:55},{time:[]}).cover,.55);
assert.equal(scene({...layers,cloud_cover:0},{time:[]}).cover,0);
const veil=scene({cloud_cover:null,cloud_cover_high:100},{time:[]});
assert.deepEqual([veil.cover,veil.low,veil.mid,veil.high],[1,0,0,1]);
assert.equal(missing.visibility,24000);
assert.ok(Number.isFinite(missing.sunlight));
assert.equal(scene({weather_code:45}).mode,'fog');
assert.ok(scene({weather_code:48}).haze>.95);
assert.equal(scene({weather_code:95}).mode,'storm');
assert.equal(scene({snowfall:.02}).mode,'snow');
assert.ok(scene({rain:1.5}).strength>scene({rain:.05}).strength);
assert.ok(scene({showers:.7}).rain);
assert.equal(scene({wind_speed_10m:9},{...hourly,wind_direction_10m:[270,270]}).drift,1);
console.log('Hourly light interpolation, cloud fallback, wind, fog and precipitation passed');

const clear=scene({weather_code:0,cloud_cover:0},{time:[]});
const palette=(sky,altitude,moon=0)=>ctx.skyPalette(sky,altitude,moon,false,0);
const night=palette(clear,-20), noon=palette(clear,60), cloudy=palette(dim,60);
assert.ok(night.stars>palette(clear,-20,1).stars);
assert.equal(noon.stars,0);
assert.ok(palette(clear,-20,1).top[2]>night.top[2]);
const moonlit=palette(clear,-27,.8);
for (const color of [moonlit.top,moonlit.horizon,moonlit.base]) {
  assert.ok(Math.min(...color)>=10 && Math.max(...color)<=40,'retain detail without a bright blue cast');
  assert.ok(Math.max(...color)-Math.min(...color)<=11);
}
assert.ok(Math.min(...night.top)>=7 && night.horizon[1]-night.top[1]>=10,'moonless sky retains a subtle gradient');
assert.ok(palette(clear,-6).top[2]>moonlit.top[2]+40,'blue light fades after twilight');
assert.ok(palette(cloud,-27).horizon[0]>moonlit.horizon[0],'cloudy sky retains scattered light');
assert.ok(noon.top[2]-noon.top[0]>cloudy.top[2]-cloudy.top[0]);
assert.ok(palette(clear,3).horizon[0]>noon.horizon[0]);
assert.ok(palette(scene({weather_code:95}),40).top[1]<cloudy.top[1]);
const deck=code=>scene({weather_code:code,cloud_cover:100},{time:[]});
const brightness=color=>color.reduce((sum,v)=>sum+v,0)/3;
const darkSky=code=>brightness(palette(deck(code),-20).horizon);
assert.ok(darkSky(45)>darkSky(3) && darkSky(73)>darkSky(3),'fog and snow scatter light');
assert.ok(darkSky(51)>darkSky(65) && darkSky(65)>darkSky(95),'heavier rain and storm clouds darken the sky');
for (const code of [3,45,51,65,73,95]) {
  const weather=deck(code);
  assert.ok(brightness(palette(weather,45).top)>brightness(palette(weather,8).top));
  const before=palette(weather,-3.01), after=palette(weather,-2.99);
  assert.ok(Math.abs(before.daylight-after.daylight)<.003);
  for (const key of ['top','horizon','shadow','rim']) {
    assert.ok(before[key].every((value,i)=>Math.abs(value-after[key][i])<=2));
  }
}
assert.ok(brightness(palette(cloud,45).rim)>brightness(palette(dim,45).rim),'higher irradiance brightens cloud edges');
assert.deepEqual(palette(cloud,-20),palette(dim,-20),'daytime irradiance does not affect the night sky');
console.log('Weather-specific sky brightness and twilight transitions passed');
const noise=ctx.skyNoise(739);
for (const f of [4,16,256]) {
  assert.ok(Math.abs(noise(.42,3.1,f)-noise(f+.42,3.1,f))<1e-10);
}
console.log('Daylight, twilight, moonlight and seamless cloud drift passed');

const surface=fs.readFileSync('public/vendor/lroc_color_poles_1k.jpg');
assert.equal(surface.readUInt16BE(0),0xffd8);
const a=ctx.skyBodies(new Date('2026-12-24T23:30+08:00'),32.06,118.78);
const b=ctx.skyBodies(new Date('2026-12-25T03:30+08:00'),32.06,118.78);
assert.ok(Number.isFinite(a.view.tilt) && Math.abs(a.view.tilt-b.view.tilt)>.3);
assert.ok(Math.abs(a.view.lat)<.15 && Math.abs(a.view.lon)<.15);
const {solar,lunar}=ctx.skyRadii(a,362);
assert.ok(Math.abs(solar/lunar-a.sun.angularRadius/a.moon.angularRadius)<1e-8);
const horizonMoon=sunHeight=>ctx.skyLight({
  sun:{altitude:sunHeight*Math.PI/180},moon:{altitude:0},illumination:{fraction:.9}
},false,1,24000);
const pale=horizonMoon(30), warm=horizonMoon(-10);
assert.ok(Math.max(...pale.rgb)-Math.min(...pale.rgb)<20 && Math.min(...pale.rgb)>210);
assert.equal(pale.glow,0);
assert.ok(warm.rgb[0]>warm.rgb[1] && warm.rgb[1]>warm.rgb[2]);
assert.ok(Math.abs(ctx.skyDiscRadius(12,0)-13.8)<1e-8);
assert.ok(Math.abs(ctx.skyDiscRadius(12,Math.PI/12)-12.9)<1e-8);
assert.equal(ctx.skyDiscRadius(12,Math.PI/6),12);
assert.equal(ctx.skyDiscRadius(15,0),16);

// Use a synthetic east/west albedo gradient to check the projection independently
// of the real map's colors. The projected disk must rotate with the lunar pole.
let pixels, silhouette;
ctx.Path2D=class {constructor(path){silhouette=path;}};
ctx.document={createElement:()=>({getContext:()=>({
  createImageData:(w,h)=>({width:w,data:new Uint8ClampedArray(w*h*4)}),
  putImageData:image=>{pixels=image;}, fill(){}
})})};
const map={width:256,height:128,data:new Uint8ClampedArray(256*128*4)};
for (let i=0;i<map.data.length;i+=4) map.data[i]=i/4%256;
for (const tilt of [0,Math.PI]) {
  ctx.lunarSurface(map,{tilt,lat:0,lon:0},0,1,[255,255,255]);
  const r=pixels.width/2, center=4*(r*pixels.width+r);
  assert.equal(pixels.data[center+2*r]>pixels.data[center-2*r],tilt===0);
  assert.equal(silhouette,ctx.lunarDiscPath(1,r,r,r));
}
console.log('Lunar surface projection, local tilt and common phase silhouette passed');
