// Forecast inputs for the sky. The instantaneous fields share an hourly time grid.
function skyWeather(current,hourly) {
  const clamp=v=>Math.max(0,Math.min(1,v));
  const i=hourly.time.findIndex(t=>t.slice(0,13)===current.time.slice(0,13));
  const t=Number(current.time.slice(14,16))/60;
  function sample(key) {
    if (Number.isFinite(current[key])) return current[key];
    if (i<0) return null;
    const a=hourly[key]?.[i], b=hourly[key]?.[i+1];
    if (!Number.isFinite(a)) return null;
    return Number.isFinite(b) ? a+(b-a)*t : a;
  }
  const code=current.weather_code;
  const storm=code>=95, fog=code===45 || code===48;
  const snow=current.snowfall>0 || (code>=71 && code<=77) || code===85 || code===86;
  const rain=current.rain>0 || current.showers>0 || (code>=51 && code<=67) || (code>=80 && code<=82);
  const wet=storm || rain || snow;
  const mode=storm?'storm':snow?'snow':rain?'rain':fog?'fog':code===3?'cloudy':'clear';
  const cover=clamp((sample('cloud_cover') ?? ([0,22,58][code] ?? 95))/100);
  const low=clamp((sample('cloud_cover_low') ?? cover*60)/100);
  const mid=clamp((sample('cloud_cover_mid') ?? cover*45)/100);
  const high=clamp((sample('cloud_cover_high') ?? cover*35)/100);
  const visibility=Math.min(fog?1000:Infinity,sample('visibility') ?? 24000);
  const haze=1-smoothSkyFade(visibility,600,18000);
  const beam=sample('direct_radiation_instant'), shortwave=sample('shortwave_radiation_instant');
  const incoming=sample('terrestrial_radiation_instant');
  // Near the horizon the denominator is too small to infer cloud thickness.
  const weight=smoothSkyFade(incoming ?? 0,70,240);
  const direct=weight && beam!==null ? clamp(beam/(incoming*.68)) : null;
  const irradiance=weight && shortwave!==null ? clamp(shortwave/(incoming*.78)) : null;
  const clarity=skyClarity(cover,low,mid,high,wet);
  const sunlight=direct===null ? clarity : clarity+(direct-clarity)*weight*(wet ? .35 : .85);
  const shade=Math.min(1,.38*cover+.52*low+.25*mid+.08*high);
  const dim=irradiance===null ? shade : shade+((1-irradiance)-shade)*weight*.68;
  const wind=Math.max(0,current.wind_speed_10m ?? 0);
  const bearing=hourly.wind_direction_10m?.[i];
  const drift=Number.isFinite(bearing) ? -Math.sin(bearing*Math.PI/180) : -.45;
  // Current rain is in mm and snowfall in cm. Scale their visual intensities separately.
  const liquid=Math.max(0,(current.rain ?? 0)+(current.showers ?? 0));
  const amount=Math.max(liquid/1.8,(current.snowfall ?? 0)/.5);
  const strength=amount>0 ? .15+.85*Math.min(1,Math.sqrt(amount)) :
    storm || [65,75,82,86].includes(code) ? 1 : [51,61,71].includes(code) ? .25 : .55;
  return {mode,storm,rain,snow,wet,cover,low,mid,high,visibility,haze,clarity,sunlight,dim,wind,drift,strength};
}

function skyPalette(weather,altitude,moonlight,dawn,twilight) {
  const {storm,snow,rain,haze,dim,low,mid,cover}=weather;
  const mix=(a,b,t)=>a.map((v,i)=>Math.round(v+(b[i]-v)*t));
  const daylight=smoothSkyFade(altitude,-9,8);
  const noon=smoothSkyFade(altitude,2,48);
  const shade=Math.min(1,.68*dim+.2*low+.12*mid+(rain ? .28 : 0));
  const muted=Math.max(shade,haze*.87);
  let top=mix([49,87,151],[3,93,179],noon);
  let horizon=mix([133,167,199],[97,191,246],noon);
  top=mix(top,[84,102,124],muted);
  horizon=mix(horizon,[162,178,189],muted);
  if (snow) {top=[95,121,151]; horizon=[196,214,226];}
  else if (storm) {top=[31,41,65]; horizon=[86,100,122];}
  else if (rain) {top=mix([57,83,106],[26,46,69],weather.strength); horizon=[113,140,157];}
  else if (haze>.5) {
    top=mix(top,[113,129,143],(haze-.5)*2);
    horizon=mix(horizon,[184,192,193],(haze-.5)*2);
  }
  // Clear darkness is nearly neutral. Keep most moonlight close to the disc;
  // mist and low cloud scatter more light back toward the observer.
  const nightTop=mix([2,3,5],[6,8,11],moonlight);
  const nightEdge=mix([10,11,14],[19,21,25],moonlight);
  top=mix(mix(nightTop,[19,22,27],muted),top,daylight);
  horizon=mix(mix(nightEdge,[45,46,50],muted),horizon,daylight);
  const blueHour=smoothSkyFade(altitude,-16,-5)*(1-smoothSkyFade(altitude,-5,6))*(1-.83*muted);
  top=mix(top,[38,54,114],blueHour);
  horizon=mix(horizon,dawn?[169,132,161]:[164,101,139],blueHour);
  const amber=smoothSkyFade(altitude,-7,1)*(1-smoothSkyFade(altitude,1,19))*(1-muted);
  horizon=mix(horizon,dawn?[255,190,134]:[255,150,95],.6*amber);
  const shadow=mix([15,17,22],storm?[29,40,60]:rain?[51,71,87]:[85,113,143],daylight);
  let rim=mix([52,57,65],storm?[102,119,144]:rain?[143,168,182]:[244,250,255],daylight);
  rim=mix(rim,dawn?[255,202,151]:[255,159,107],Math.min(1,twilight*1.7+amber*.55));
  const stars=(1-smoothSkyFade(altitude,-14,-5))*(1-cover)**1.7*(1-haze)*(1-.55*moonlight);
  const base=mix([9,11,15],[32,60,91],smoothSkyFade(altitude,-16,0));
  return {top,horizon,base,shadow,rim,stars};
}

// Broad scattered light sits behind the clouds. The sharp disc stays in the hero.
function skyBackground({top,horizon,base},bodies,width) {
  const layers=[];
  for (const {center,light,solar} of bodies) {
    const weight=light.opacity*(solar ? .24 : .075*light.glow);
    if (weight<.01) continue;
    const color=solar ? light.rgb : [186,199,218];
    const extent=solar ? 260 : 110;
    const at=`calc(50% + ${center.x-width/2}px) ${center.y}px`;
    layers.push(`radial-gradient(circle ${extent}px at ${at},rgba(${color},${weight}),rgba(${color},${weight*.35}) 38%,rgba(${color},0))`);
  }
  layers.push(`linear-gradient(rgb(${top}),rgb(${horizon}) 46%,rgb(${base}))`);
  return layers.join(',');
}

// Periodic value noise lets the same cloud bank drift across the screen without seams.
function skyNoise(seed) {
  const grid=new Float32Array(256*256);
  for (let i=0;i<grid.length;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    grid[i]=seed/4294967296;
  }
  return (x,y,period)=>{
    const u=Math.floor(x), v=Math.floor(y);
    const l=u&(period-1), r=(u+1)&(period-1);
    const a=(v&255)*256, b=((v+1)&255)*256;
    const dx=x-u, dy=y-v;
    const tx=dx*dx*(3-2*dx), ty=dy*dy*(3-2*dy);
    const top=grid[a+l]+tx*(grid[a+r]-grid[a+l]);
    return top+ty*(grid[b+l]+tx*(grid[b+r]-grid[b+l])-top);
  };
}

// Build density once per weather change. High veils are stretched and low clouds
// have a billowing edge. Re-lighting the cached field does not regenerate noise.
function cloudBank(amount,high,seed) {
  if (amount<.02) return null;
  const layer=document.createElement('canvas');
  const w=layer.width=640, h=layer.height=288;
  const ctx=layer.getContext('2d');
  const noise=skyNoise(seed);
  const density=new Float32Array(w*h);
  const image=ctx.createImageData(w,h);
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const u=x/w, v=y/h;
    const warp=noise(u*4,3*v,4)-.5;
    const yy=(high?10:3.4)*v+warp*(high ? .8 : .55)+v*v*1.75;
    const xx=u+.055*(noise(u*4,v*4+12,4)-.5);
    let field=0;
    for (let f=1,gain=.5;f<=64;f*=2,gain*=.55) {
      field+=gain*(noise(xx*4*f,yy*f+7,4*f)-.5);
    }
    density[y*w+x]=field;
  }
  function light({rim,shadow},dawn,haze) {
    const threshold=.29-.58*amount, direction=dawn?-1:1;
    const contrast=1-.57*smoothSkyFade(amount,.66,1);
    for (let y=0;y<h;y++) {
      const fade=1-smoothSkyFade(y/h,.48,1);
      for (let x=0;x<w;x++) {
        const i=y*w+x, d=density[i];
        const edge=d-density[Math.max(0,y-8)*w+(x+direction*7+w)%w];
        const depth=smoothSkyFade(d,threshold-.1,threshold+.25);
        const brightness=Math.max(0,Math.min(1,.76-.5*depth+edge*2.5*contrast));
        const alpha=smoothSkyFade(d,threshold-.105,threshold+.05)*fade;
        for (let k=0;k<3;k++) image.data[i*4+k]=shadow[k]+(rim[k]-shadow[k])*brightness;
        image.data[i*4+3]=255*alpha*(high ? .37 : .66)*(1-haze*.76)*Math.min(1,amount*4);
      }
    }
    ctx.putImageData(image,0,0);
  }
  function draw(target,width,height,seconds,wind) {
    const span=Math.max(570,Math.min(960,width*1.45));
    const offset=((seconds*wind*(high ? .45 : 1))%span+span)%span;
    for (let x=offset-span;x<width;x+=span) target.drawImage(layer,x,-12,span,Math.min(height,430));
  }
  return {light,draw};
}
