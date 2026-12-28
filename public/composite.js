/* Shared hourly timeline; snow keeps its native cm scale, rain uses mm. */
function compositeRain(h,i){return Number.isFinite(h.rain?.[i])&&Number.isFinite(h.showers?.[i])?h.rain[i]+h.showers[i]:null;}
// Radiation is a proxy for how much light reaches the ground. It also includes
// atmospheric attenuation, so only blend it into the layer estimate in daylight.
function cloudShading(h,i,layerShade) {
  const direct=h.direct_radiation_instant?.[i], global=h.shortwave_radiation_instant?.[i];
  const incident=h.terrestrial_radiation_instant?.[i];
  if (![direct,global,incident].every(Number.isFinite) || incident<=90 || global<0 || direct<0) return layerShade;
  // Soft display scales, not calibrated measurements of optical depth.
  const transmitted=Math.min(1,global/incident/.72);
  const beam=Math.min(1,direct/Math.max(1,global)/.8);
  const shade=1-(.55*transmitted+.45*beam);
  const weight=.54*Math.min(1,(incident-90)/230);
  return layerShade+(shade-layerShade)*weight;
}

function cloudSample(h,i) {
  const fraction = value => Number.isFinite(value) ? Math.max(0,Math.min(1,value/100)) : 0;
  const cover = skyCloudCover(h.cloud_cover?.[i],h.cloud_cover_low?.[i],h.cloud_cover_mid?.[i],h.cloud_cover_high?.[i]);
  const low = fraction(h.cloud_cover_low?.[i]), mid = fraction(h.cloud_cover_mid?.[i]);
  const high = fraction(h.cloud_cover_high?.[i]);
  // Layer cover describes broad altitude bands, not a measured base or top.
  // Keep the profile within one radius on either side of the chart's cloud lane.
  const total=low+mid+high;
  const overlap=Math.min(1,total-Math.max(low,mid,high));
  const layerShade=total ? Math.min(1,(low+.7*mid+.23*high)/total+.27*overlap) : .8;
  const density=cloudShading(h,i,layerShade);
  const extent=cover**.53*(.88+.12*density);
  const upper=total ? (.61*low+.8*mid+.98*high)/total+.26*overlap : .86;
  const lower=total ? (.97*low+.68*mid+.04*high)/total+.41*overlap : .83;
  return {cover,density,low:total ? low : .55*cover,mid:total ? mid : .75*cover,high,
    opacity:Math.sqrt(cover)*(.115+.885*density),
    above:extent*Math.min(1,upper),below:extent*Math.min(1,lower)};
}

// Smooth only the visual envelope within each cloudy spell. The data readout,
// clear hours and the timing of rain/snow stay unchanged.
function cloudProfile(h) {
  const raw=h.time.map((_,i)=>cloudSample(h,i));
  return raw.map((sample,i)=>{
    if (!sample.cover) return {...sample,direct:solarTransmission(h,i,sample)};
    const visual={above:0,below:0,opacity:0,low:0,mid:0,high:0};
    let weight=0;
    for (let j=-2;j<=2;j++) {
      const other=raw[i+j];
      if (!other || (Math.abs(j)===2 && !raw[i+j/2].cover)) continue;
      const w=[6,4,1][Math.abs(j)];
      weight+=w;
      for (const key of Object.keys(visual)) visual[key]+=w*other[key];
    }
    for (const key of Object.keys(visual)) visual[key]/=weight;
    return {...sample,...visual,direct:solarTransmission(h,i,visual)};
  });
}

// Sample each column once. When a bank meets clear sky, dissolve it in
// place instead of pinching all three decks to the same point.
function trendCloudColumn(samples,angles,hour) {
  const i=Math.floor(hour), delta=hour-i-.5, j=i+Math.sign(delta);
  const current=samples[i], neighbor=samples[j] || current;
  if (!current.cover && !neighbor.cover) return null;
  const a=current.cover ? current : neighbor, b=neighbor.cover ? neighbor : current;
  const mix=smoothSkyFade(Math.abs(delta),0,1);
  const at=k=>a[k]+(b[k]-a[k])*mix;
  const fade=current.cover && neighbor.cover ? 1 :
    smoothSkyFade(current.cover ? 1-Math.abs(delta) : Math.abs(delta),.14,.95);
  if (!fade) return null;
  const here=angles[i]?.altitude ?? 20;
  const altitude=here+Math.abs(delta)*((angles[j]?.altitude ?? here)-here);
  const direct=current.direct ?? 1-current.opacity;
  const beam=direct+mix*((neighbor.direct ?? 1-neighbor.opacity)-direct);
  return {
    hour, above:at('above'), below:at('below'), low:at('low'), mid:at('mid'), high:at('high'),
    strength:fade*(.78+.22*at('opacity')),
    light:smoothSkyFade(altitude,-9,20),
    beam:beam*smoothSkyFade(altitude,-1,12),
    warm:smoothSkyFade(altitude,-8,0)*(1-smoothSkyFade(altitude,0,18))
  };
}

// One texture in forecast coordinates, shared by both plots at every zoom.
function trendCloudPixels(samples,angles,width,height,pixels) {
  const noise=skyNoise(8731);
  const field=new Float32Array(width*height);
  const columns=Array.from({length:width},(_,x)=>trendCloudColumn(samples,angles,(x+.5)*samples.length/width));
  const decks=[
    // The thin filaments aloft sit behind broader, more opaque lower clouds.
    {key:'high',spread:4.8,frequency:10,relief:.26,alpha:.58},
    {key:'mid',spread:3.4,frequency:3.3,relief:.3,alpha:.74},
    {key:'low',spread:2.65,frequency:2.25,relief:.38,alpha:.88}
  ];
  for (const {key,spread,frequency,relief,alpha} of decks) {
    field.fill(0);
    for (let x=0;x<width;x++) {
      const column=columns[x];
      if (!column?.[key]) continue;
      const {hour,above,below,high,mid,low}=column;
      const amount=column[key], depth=above+below;
      const start=key==='high' ? 0 : key==='mid' ? .18*high : .29*Math.max(mid,high);
      const end=key==='low' ? 1 : key==='mid' ? 1-.27*low : 1-.53*Math.max(low,mid);
      const first=(1-above+depth*start)*height/2;
      const size=depth*(end-start)*height/2;
      const strength=alpha*amount**.62*column.strength;
      const u=hour/spread;
      const drift=noise(u*.7,21,256)-.5;
      for (let y=Math.floor(first);y<first+size && y<height;y++) {
        const t=(y+.5-first)/size;
        const v=(y/height+drift*.28)*frequency;
        const warp=noise(u,v,256)-.5;
        let billow=0, gain=.6;
        for (let f=1;f<=4;f*=2,gain*=.54) {
          billow+=gain*(noise((u+.38*warp)*f,(v+.35*warp)*f+73,256)-.5);
        }
        if (.09*amount-billow>-.42) {
          for (let f=8;f<=16;f*=2,gain*=.54) {
            billow+=gain*(noise((u+.38*warp)*f,(v+.35*warp)*f+73,256)-.5);
          }
        }
        const crest=.21+.16*drift+relief*(.36*warp+1.34*billow);
        const base=.82+.1*drift-.24*billow;
        const edge=smoothSkyFade(t,0,.19+.18*drift)*smoothSkyFade(1-t,0,.2);
        const shape=smoothSkyFade(t,crest-.16,crest+.13)*smoothSkyFade(base-t,-.25,.18);
        const mass=smoothSkyFade(.09*amount-billow,-.34,.36);
        field[y*width+x]=strength*edge*shape*(.29+.93*mass);
      }
    }
    // Light catches the upper shoulders. A second, more distant sample
    // shadows the underside without outlining each individual cloud.
    for (let x=0;x<width;x++) {
      if (!columns[x]) continue;
      const {light,warm,beam}=columns[x];
      for (let y=0;y<height;y++) {
        const p=y*width+x;
        const opacity=field[p];
        if (!opacity) continue;
        const near=y<3 ? 0 : field[p-width*3+Math.min(2,width-1-x)];
        const far=y<10 ? 0 : field[p-width*10+Math.min(5,width-1-x)];
        const rim=beam*(1-smoothSkyFade(far,0,.55));
        const lum=.61+.62*(opacity-near)-.48*far+light*(.1+.05*beam);
        const a=Math.min(.94,opacity), behind=pixels[p*4+3]/255*(1-a);
        const mix=a/(a+behind);
        const red=74+lum*(171+18*warm)+62*rim;
        const green=106+lum*(145-6*warm)+37*rim;
        const blue=145+lum*(110-32*warm)+6*rim;
        pixels[p*4]+=(red-pixels[p*4])*mix;
        pixels[p*4+1]+=(green-pixels[p*4+1])*mix;
        pixels[p*4+2]+=(blue-pixels[p*4+2])*mix;
        pixels[p*4+3]=(a+behind)*255;
      }
    }
  }
}

// Project the rendered cloud relief onto the direct light only. Widen the
// penumbra with distance, without shifting a sunny interval along the timeline.
function projectCloudShade(image,shadow) {
  const {width,height,data}=image;
  const sum=new Float32Array(width+1);
  for (let x=0;x<width;x++) {
    let depth=0;
    for (let y=0;y<height;y++) depth+=data[4*(y*width+x)+3];
    sum[x+1]=sum[x]+depth/(255*height);
  }
  const average=(x,radius)=>{
    const left=Math.max(0,x-radius), right=Math.min(width,x+radius+1);
    return (sum[right]-sum[left])/(right-left);
  };
  for (let y=0;y<shadow.height;y++) {
    const t=y/(shadow.height-1);
    const radius=Math.round(1+9*t*t);
    const strength=smoothSkyFade(t,0,.2);
    for (let x=0;x<width;x++) {
      // Hourly flux already accounts for broad cover. Only project local
      // variations in thickness around the one-hour neighborhood.
      const relief=average(x,radius)-average(x,12);
      shadow.data[4*(y*width+x)+3]=255*strength*.76*smoothSkyFade(relief,0,.17);
    }
  }
}

// Use native dimensions so narrow WebKit repaints don't have to map
// a sliver of the chart back into a 1 x 1 SVG image.
const cloudTextureWidth=count=>Math.min(4096,count*12);
const cloudTextureHeight=64, cloudShadowHeight=24;

function defineTrendClouds(root,samples,angles) {
  const canvas=document.createElement('canvas');
  const width=canvas.width=cloudTextureWidth(samples.length), height=canvas.height=cloudTextureHeight;
  const context=canvas.getContext('2d');
  const image=context.createImageData(width,height);
  trendCloudPixels(samples,angles,width,height,image.data);
  context.putImageData(image,0,0);
  const clouds=canvas.toDataURL();
  const shadow=context.createImageData(width,cloudShadowHeight);
  projectCloudShade(image,shadow);
  canvas.height=shadow.height;
  context.putImageData(shadow,0,0);
  root.insertAdjacentHTML('beforeend',`<svg aria-hidden="true" width="0" height="0" style="position:absolute">
    <defs>
      <image id="trend-clouds" width="${width}" height="${height}" preserveAspectRatio="none" href="${clouds}"/>
      <image id="trend-cloud-shade" width="${width}" height="${shadow.height}" preserveAspectRatio="none" href="${canvas.toDataURL()}"/>
    </defs></svg>`);
}

// Sample the same instants as the cloud layers and radiation, once per forecast.
function celestialAngles(h,latitude,longitude,offsetSeconds=0) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  const observer = new Astronomy.Observer(latitude,longitude,0);
  return h.time.map(time => {
    const date = new Date(Date.parse(time+'Z')-offsetSeconds*1000);
    // Both forecast tracks use the same elevation projection as the Hero.
    const moonHeight=Math.sin(skyPosition(date,observer,'Moon').clearance);
    const {altitude,azimuth,clearance} = skyPosition(date,observer,'Sun');
    return {altitude:altitude*180/Math.PI, afternoon:azimuth>0,clearance,moonHeight};
  });
}

// Radiation already includes cloud attenuation. Blend with the layer estimate
// near the horizon, where small flux differences make ratios unreliable.
function daylightRatio(h,i,flux,scale,fallback) {
  const incident=h.terrestrial_radiation_instant?.[i];
  if (!Number.isFinite(flux) || flux<0 || !Number.isFinite(incident) || incident<=90) return fallback;
  const ratio=Math.min(1,flux/(incident*scale));
  return fallback+(ratio-fallback)*smoothSkyFade(incident,90,290);
}

// Diffuse daylight is present under cloud even when direct sunshine is zero.
function ambientLight(h,i,{cover,density},altitude,afternoon) {
  const mix = (a,b,t) => a.map((v,j)=>Math.round(v+(b[j]-v)*t));
  const code = h.weather_code?.[i];
  const snow = h.snowfall?.[i]>0 || (code>=71 && code<=77) || code===85 || code===86;
  const rain = h.rain?.[i]>0 || h.showers?.[i]>0 || (code>=51 && code<=67) ||
    (code>=80 && code<=82) || code>=95;
  const shade = cover*(.5+.5*density);
  const elevation = Math.max(0,Math.sin(altitude*Math.PI/180));
  const air = mix([124,199,255],[197,220,243],Math.min(1,cover*1.8));
  let color = mix(air,[155,175,202],shade*shade);
  if (snow) color = [224,236,251];
  else if (rain) color = [137,185,203];
  const warmth = Math.max(0,1-Math.max(0,altitude)/20)*(1-shade)*(rain||snow ? .12 : .7);
  const rgb = mix(color,afternoon ? [255,155,103] : [255,206,129],warmth);
  const global=h.shortwave_radiation_instant?.[i], beam=h.direct_radiation_instant?.[i];
  // Both fluxes are on the horizontal plane. Use their difference for the
  // scattered component, leaving the golden highlights to the direct beam.
  const diffuse=Number.isFinite(global) && Number.isFinite(beam) && global>=beam && beam>=0
    ? global-beam : null;
  const sky=daylightRatio(h,i,global,.76,1-.75*shade);
  const scattered=daylightRatio(h,i,diffuse,.38,sky);
  const opacity = .235*Math.pow(elevation,.64)*(.18+.56*sky+.26*scattered)*(snow ? .94 : rain ? .8 : 1);
  return {color:`rgb(${rgb.join(',')})`,opacity};
}

// A single horizontal gradient follows solar elevation and local weather. The
// vertical mask keeps the diffuse light near the clouds, away from the bars.
function daylightLayer(h,daily,clouds,angles,daylightX,width,base,id,mini) {
  const step=width/h.time.length;
  const stops=[];
  const days=new Map();
  for (const {kind,time} of solarEvents(daily)) {
    const x=daylightX(time);
    if (x===null || x>width) continue;
    stops.push({x,color:kind==='sunrise'?'#ffda9d':'#ffba90',opacity:0});
    // High-latitude days can have more than one daylight interval.
    if (!daily.solarEvents) {
      const date=time.slice(0,10);
      if (!days.has(date)) days.set(date,{});
      days.get(date)[kind]=x;
    }
  }
  for (let i=0;i<h.time.length;i++) {
    const x=(i+.5)*step;
    const day=days.get(h.time[i].slice(0,10));
    let angle=angles[i];
    if (day && day.sunset>day.sunrise) {
      const t=(x-day.sunrise)/(day.sunset-day.sunrise);
      if (t<=0 || t>=1) continue;
      if (!angle) angle={altitude:45*Math.sin(Math.PI*t),afternoon:t>.5};
    }
    if (!angle || !Number.isFinite(angle.altitude)) continue;
    stops.push({x,...ambientLight(h,i,clouds[i],angle.altitude,angle.afternoon)});
  }
  if (!stops.some(stop=>stop.opacity>0)) return '';
  const gradient=stops.sort((a,b)=>a.x-b.x).map(({x,color,opacity})=>
    `<stop offset="${(x/width).toFixed(6)}" stop-color="${color}" stop-opacity="${opacity.toFixed(4)}"/>`
  ).join('');
  return `<defs>
    <linearGradient id="${id}-daylight">${gradient}</linearGradient>
    <linearGradient id="${id}-day-depth" x2="0" y2="1">
      <stop stop-color="white" stop-opacity="0"/>
      <stop offset=".17" stop-color="white"/>
      <stop offset=".34" stop-color="white" stop-opacity=".82"/>
      <stop offset=".55" stop-color="white" stop-opacity=".48"/>
      <stop offset=".78" stop-color="white" stop-opacity=".14"/>
      <stop offset="1" stop-color="white" stop-opacity="0"/>
    </linearGradient>
    <mask id="${id}-day-mask" maskUnits="userSpaceOnUse" width="${width}" height="${base}" x="0" y="0">
      <rect width="${width}" height="${base}" fill="url(#${id}-day-depth)"/>
    </mask>
  </defs><rect width="${width}" height="${base}" fill="url(#${id}-daylight)" mask="url(#${id}-day-mask)" opacity="${mini ? .6 : 1}"/>`;
}

// The tallest solar arc reaches 32 units above the horizon.
const horizonY = 39, miniHorizonY = 16;

// Direct light affects the brightness of the arc, never its position.
// Fall back to the layer estimate when instant radiation is unavailable.
function solarTransmission(h,i,cloud) {
  const beam=h.direct_radiation_instant?.[i];
  if (beam===0) return 0;
  return daylightRatio(h,i,beam,.64,Math.max(0,1-cloud.opacity));
}

// Keep the path and its current marker on one cubic, including the uneven
// intervals on either side of the published sunrise and sunset minutes.
function solarCurve(angles,daily,daylightX,step,mini) {
  const knots=angles.map(({clearance},i)=>({x:(i+.5)*step,height:Math.sin(clearance)}));
  // Locally computed crossings have second precision. Keep nearby hourly
  // samples to preserve very short polar dawns and dusks.
  addHorizonCrossings(knots,solarEvents(daily).map(event=>event.time),daylightX,step,daily?.solarEvents ? 1/3600 : .06);
  for (const {time,height} of daily?.solarSamples || []) {
    const x=daylightX(time);
    if (x!==null && !knots.some(p=>p.x===x)) knots.push({x,height});
  }
  return elevationCurve(knots,mini);
}

function addHorizonCrossings(knots,times,daylightX,step,tolerance=.06) {
  for (const time of times) {
    const x=daylightX(time);
    if (x===null) continue;
    const i=Math.round(x/step-.5);
    // A minute-rounded event very near an hour should replace that sample.
    if (knots[i] && Math.abs(knots[i].x-x)<tolerance*step) knots[i]={x,height:0};
    else knots.push({x,height:0});
  }
}

function elevationCurve(knots,mini=false) {
  const horizon=mini?miniHorizonY:horizonY, amplitude=mini?9:32;
  knots.sort((a,b)=>a.x-b.x);
  const points=knots.filter((p,i)=>!i||p.x>knots[i-1].x).map(({x,height})=>{
    // Compress the lower half gently to leave room for clouds and clocks.
    const projected=height<0 ? (mini?9:22)*height/Math.sqrt(1+2*height*height) : amplitude*height;
    return {x,height,y:horizon-projected};
  });
  const slope=(a,b)=>(b.y-a.y)/(b.x-a.x);
  const slopes=points.map((p,i)=>{
    const prev=points[i-1], next=points[i+1];
    if (!prev) return next?slope(p,next):0;
    if (!next) return slope(prev,p);
    const a=slope(prev,p), b=slope(p,next);
    return a*b>0 ? 2*a*b/(a+b) : 0;
  });
  const xy=(x,y)=>x.toFixed(3)+' '+y.toFixed(3);
  let path='';
  points.forEach((p,i)=>{
    if (!i) { path='M'+xy(p.x,p.y); return; }
    const prev=points[i-1], dx=(p.x-prev.x)/3;
    p.a=prev.y+slopes[i-1]*dx;
    p.b=p.y-slopes[i]*dx;
    path+='C'+xy(prev.x+dx,p.a)+' '+xy(p.x-dx,p.b)+' '+xy(p.x,p.y);
  });
  function at(x) {
    const i=points.findIndex(p=>p.x>=x);
    if (i<0 || (!i && x<points[0].x)) return null;
    if (!i) return {y:points[0].y,rising:slopes[0]<0};
    const p=points[i], prev=points[i-1], t=(x-prev.x)/(p.x-prev.x), u=1-t;
    const y=u*u*u*prev.y+3*u*u*t*p.a+3*u*t*t*p.b+t*t*t*p.y;
    return {y,rising:p.y<prev.y};
  }
  return {points,path,at,horizon,amplitude};
}

function solarColor(elevation,rising) {
  if (elevation<0) return '#d9985e';
  if (elevation<.18) return rising?'#ffbe62':'#ff865e';
  if (elevation<.38) return rising?'#ffdb78':'#ffb55f';
  return rising?'#fff4b3':'#ffe299';
}

function sunshineLayer(h,clouds,angles,step,id,mini,curve,cloudCenter=null) {
  const {path,points,horizon}=curve;
  const width=angles.length*step, depth=mini?72:202;
  let tones='',light='',glow='',start=null;
  const transmission=clouds.map((cloud,i)=>cloud.direct ?? solarTransmission(h,i,cloud));
  points.forEach(({x,height},i)=>{
    const index=Math.min(angles.length-1,Math.max(0,x/step-.5));
    const j=Math.floor(index), t=index-j;
    const gain=transmission[j]*(1-t)+(transmission[j+1]??transmission[j])*t;
    const rising=(points[i+1]?.height??height)>(points[i-1]?.height??height);
    const color=solarColor(height,rising);
    const alpha=height<0 ? .66 : 1;
    tones+=`<stop offset="${x/width}" stop-color="${color}" stop-opacity="${alpha.toFixed(3)}"/>`;
    light+=`<stop offset="${x/width}" stop-color="white" stop-opacity="${(Math.sqrt(Math.max(0,height))*gain).toFixed(3)}"/>`;
    if (height>0 && start===null) start=points[i-1]?.x ?? x;
    if (start!==null && (height<=0 || i===points.length-1)) {
      glow+=`<ellipse cx="${(start+x)/2}" cy="${horizon}" rx="${(x-start)*.71}" ry="${depth-horizon}" fill="url(#${id}-solar-spill)"/>`;
      start=null;
    }
  });
  const shade=cloudCenter===null ? '' :
    `<use href="#trend-cloud-shade" transform="translate(0 ${cloudCenter}) scale(${width/cloudTextureWidth(clouds.length)} ${(depth-cloudCenter)/cloudShadowHeight})"/>`;
  return `<g data-solar-height opacity="${mini ? .8 : 1}"><defs>
    <linearGradient id="${id}-solar-tone" gradientUnits="userSpaceOnUse" x2="${width}">${tones}</linearGradient>
    <linearGradient id="${id}-solar-light">${light}</linearGradient>
    <linearGradient id="${id}-solar-edge" x2="0" y2="1">
      <stop stop-color="black"/><stop offset="1" stop-color="black" stop-opacity="0"/>
    </linearGradient>
    <mask id="${id}-solar-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${depth}">
      <rect width="${width}" height="${depth}" fill="url(#${id}-solar-light)"/>
      <rect width="${width}" height="${horizon}" fill="url(#${id}-solar-edge)"/>
      ${shade}
    </mask>
    <radialGradient id="${id}-solar-spill">
      <stop stop-color="#fff1b1" stop-opacity=".55"/>
      <stop offset=".27" stop-color="#ffe6a0" stop-opacity=".47"/>
      <stop offset=".57" stop-color="#ffda85" stop-opacity=".22"/>
      <stop offset="1" stop-color="#ffd68a" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="${id}-above-horizon"><rect width="${width}" height="${horizon}"/></clipPath>
    <clipPath id="${id}-below-horizon"><rect y="${horizon}" width="${width}" height="${depth-horizon}"/></clipPath>
    <path id="${id}-solar-arc" d="${path}"/>
  </defs>
  <g mask="url(#${id}-solar-mask)">${glow}</g>
  <path d="${path}V${horizon}H${points[0].x}Z" clip-path="url(#${id}-above-horizon)" fill="url(#${id}-solar-tone)" opacity=".20"/>
  <g fill="none" stroke="url(#${id}-solar-tone)" stroke-linecap="round" stroke-linejoin="round">
    <use href="#${id}-solar-arc" clip-path="url(#${id}-above-horizon)" stroke-width="${mini?4.8:8.5}" opacity=".16"/>
    <use href="#${id}-solar-arc" clip-path="url(#${id}-above-horizon)" stroke-width="${mini?1.4:2.25}"/>
    <use href="#${id}-solar-arc" clip-path="url(#${id}-below-horizon)" stroke-width="${mini?1.05:1.55}" opacity=".76"/>
  </g></g>`;
}

// Share a size reference so the phase stays legible but slightly smaller
// than the sun, including in the overview.
const chartSunRadius=mini=>mini ? 2.8 : 5.8;

function solarMarker(curve,x,mini,id) {
  const sample=curve.at(x);
  if (!sample) return '';
  const {y,rising}=sample;
  const elevation=(curve.horizon-y)/curve.amplitude;
  const color=solarColor(elevation,rising);
  const night=elevation<0;
  const r=chartSunRadius(mini);
  const label=night?'地平线下':rising?'太阳上升中':'太阳下降中';
  return `<g data-solar-now transform="translate(${x} ${y})"><title>${label}</title><g data-now-dot>
    <radialGradient id="${id}-sun-now"><stop stop-color="${color}" stop-opacity=".75"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>
    <circle r="${r*(night ? 2.1 : 3.1)}" fill="url(#${id}-sun-now)"/>
    <circle data-sun-core r="${r}" fill="${night?'#1b3751':color}" stroke="${night?color:'#fff7d7'}" stroke-width="${mini ? .7 : 1.1}"/>
  </g></g>`;
}

// Uniform hourly samples: harmonic tangents preserve extrema and flatten plateaus.
// Use the same cubic for painting, locating "now", and clearing labels.
function hourlyCurve(values, x, y, baseline) {
  const ys = values.map(value => Number.isFinite(value) ? y(value) : null);
  const tangents = ys.map((v,i) => {
    if (v == null) return 0;
    const prev = ys[i-1], next = ys[i+1];
    if (prev == null) return next == null ? 0 : next-v;
    if (next == null) return v-prev;
    const a = v-prev, b = next-v;
    return a*b > 0 ? 2*a*b/(a+b) : 0;
  });
  let path = '', area = '';
  const point = (x,y) => x.toFixed(2)+' '+y.toFixed(2);
  ys.forEach((v,i) => {
    if (v == null) return;
    if (ys[i-1] == null) {
      path += 'M'+point(x(i),v);
      if (baseline != null) area += 'M'+point(x(i),baseline)+'L'+point(x(i),v);
    } else {
      const dx = (x(i)-x(i-1))/3;
      const cubic = 'C'+point(x(i-1)+dx,ys[i-1]+tangents[i-1]/3)+' '+
        point(x(i)-dx,v-tangents[i]/3)+' '+point(x(i),v);
      path += cubic;
      if (baseline != null) area += cubic;
    }
    if (baseline != null && ys[i+1] == null) area += 'L'+point(x(i),baseline)+'Z';
  });
  function at(i,t) {
    const a = ys[i], b = ys[i+1];
    if (t===0) return a;
    if (a == null || b == null) return null;
    const u = 1-t;
    return a+(b-a)*t*t*(3-2*t)+t*u*(u*tangents[i]-t*tangents[i+1]);
  }
  return {path,area,at};
}

// Open-Meteo uses 7 cm of new snow per 10 mm of water equivalent.
const snowWaterMm = cm => cm * 10 / 7;

function compactHour(time) {
  return time.slice(14,16) === '00' ? time.slice(11,13) : time.slice(11,16);
}

function forecastRange(first,last) {
  const date = time => Number(time.slice(5,7))+'月'+Number(time.slice(8,10))+'日';
  const clock = time => compactHour(time)+(time.endsWith(':00') ? '时' : '');
  const sameMonth = first.slice(0,7) === last.slice(0,7);
  const end = first.slice(0,10) === last.slice(0,10) ? '' :
    (sameMonth ? Number(last.slice(8,10))+'日' : date(last))+' ';
  return date(first)+' '+clock(first)+' — '+end+clock(last);
}

function rainOutlook(h, now, hours) {
  if (!hours.some(hour => hour.wet)) return '';
  const peak = Math.max(.1,...hours.flatMap(hour => [
    hour.rain, snowWaterMm(hour.snow), hour.total,
  ]).filter(Number.isFinite));

  const hasRain = hours.some(hour=>hour.rain > 0);
  const hasSnow = hours.some(hour=>hour.snow > 0);
  const hasTotal = hours.some(hour=>!(hour.rain > 0 || hour.snow > 0) && hour.total > 0);
  const kinds = [[hasRain,'rain','雨 mm'],[hasSnow,'snow','雪 cm'],[hasTotal,'total','降水 mm']]
    .filter(([shown])=>shown);
  const units = kinds.map(([,type,label])=>`<span data-kind="${type}">${label}</span>`).join('');
  const cells = hours.map((hour,offset) => {
    const [state,color] = hourlyWeather(h,now+offset);
    const readings = [[hour.rain,'雨','mm','rain'],[hour.snow,'雪','cm','snow']];
    if (!(hour.rain > 0 || hour.snow > 0) && hour.total > 0) readings.push([hour.total,'总降水','mm','total']);
    const bars = readings.filter(([value]) => value > 0);
    const title = `${hour.start.slice(11,16)}–${hour.end.slice(11,16)} · ${state} · ${bars.length ? bars.map(([value,label,unit]) => `${label} ${value.toFixed(2)} ${unit}`).join(' · ') : Number.isFinite(hour.total) ? '无降水' : '暂无数据'}`;
    const amounts = bars.map(([value,,,type])=>`<span data-kind="${type}">${value.toFixed(value < .05 ? 2 : 1)}</span>`).join(' ');
    return `<div class="short-rain-hour" style="--hour-color:${color}" title="${title}">
      <div class="short-weather-state" aria-hidden="true"></div>
      <div class="short-rain-bars" aria-hidden="true">${bars.map(([value,,,type]) =>
      `<i data-kind="${type}" style="height:${(type === 'snow' ? snowWaterMm(value) : value) / peak * 100}%"></i>`).join('')}</div>
      <time datetime="${hour.start}">${compactHour(hour.start)}</time><span class="short-rain-reading">${amounts || (Number.isFinite(hour.total) ? '' : '—')}</span></div>`;
  }).join('');
  return `<section class="rain-outlook">
    <div class="short-rain-heading"><span class="forecast-brief"></span><span class="short-rain-units">${units}</span></div>
    <div class="short-rain-profile" aria-label="未来逐小时天气及雨雪量">${cells}</div>
  </section>`;

}

const uvBands = [
  {max:3, color:'#60f99b', label:'低'},
  {max:6, color:'#ffe052', label:'中等'},
  {max:8, color:'#ffab55', label:'高'},
  {max:11, color:'#ff6767', label:'很高'},
  {max:Infinity, color:'#d4a0ff', label:'极高'},
];

// Fixed, gently compressed scale keeps low winter readings legible across forecasts.
function uvRatio(value) {
  return Math.pow(Math.min(13,Math.max(0,value))/13,.68);
}

function ultravioletLayer(h,step,id,mini,base) {
  const y = base-(mini?4:9), height = mini?18:44;
  const stroke = Math.min(mini ? .78 : 1.18,step*.42);
  const colors = uvBands.map(({color,max},i) => {
    const from = i ? uvBands[i-1].max : 0;
    return `<stop offset="${uvRatio(from)}" stop-color="${color}" stop-opacity="${i?1:.64}"/>
      <stop offset="${uvRatio(max)}" stop-color="${color}"/>`;
  }).join('');
  const gradient = (name,scale) => `<linearGradient id="${id}-uv-${name}" gradientUnits="userSpaceOnUse"
    x1="0" x2="0" y1="${y}" y2="${y-height*scale}">${colors}</linearGradient>`;
  const wetAt = i => compositeRain(h,i)>0 || h.snowfall?.[i]>0;
  const wetScale = .28;
  let bars = '';
  (h.uv_index || []).forEach((uv,i) => {
    if (!Number.isFinite(uv) || uv<=0) return;
    const wet = wetAt(i), x = (i+.5+(wet ? .46 : 0))*step;
    const lineWidth = wet ? Math.min(stroke,step*.15) : stroke;
    const band = uvBands.find(band => uv<band.max) || uvBands.at(-1);
    const top = value => y-height*uvRatio(value)*(wet?wetScale:1);
    const tip = top(uv);
    bars += `<g><title>紫外线指数 ${uv.toFixed(1)} · ${band.label}</title>
      <path d="M${x} ${y}V${tip}" stroke="url(#${id}-uv-${wet?'wet':'dry'})" stroke-width="${lineWidth}" stroke-linecap="round"/>`;
    if (!wet && !mini && uv>=6) bars += `<circle cx="${x}" cy="${tip}" r="${stroke*1.75}" fill="${band.color}" opacity=".16"/>`;
    if (!wet) bars += `<circle cx="${x}" cy="${tip}" r="${lineWidth*.6}" fill="${band.color}"/>`;
    bars += '</g>';
    // Fill intermediate dry strokes so UV reads as a tidy comb without looking crowded.
    const next = h.uv_index[i+1];
    if (mini || wet || step<5.5 || !Number.isFinite(next) || next<=0 || wetAt(i+1)) return;
    const count = Math.max(2, Math.min(8, Math.round(step/4.6)));
    let between = '';
    for (let j=1;j<count;j++) between += `M${x+step*j/count} ${y}V${top(uv+(next-uv)*j/count)}`;
    bars += `<path aria-hidden="true" d="${between}" stroke="url(#${id}-uv-dry)" stroke-linecap="round" stroke-width=".85" opacity=".72"/>`;
  });
  return bars ? `<defs>${gradient('dry',1)}${gradient('wet',wetScale)}</defs>${bars}` : '';
}

function shortWeekday(time) {
  const day = new Date(time.slice(0,10) + 'T00:00:00Z').getUTCDay();
  return '日一二三四五六'[day];
}

const chartLayers = {
  temperature:'气温', feels:'体感', precipitation:'雨雪', clouds:'云量',
  wind:'风速风向', gust:'阵风', uv:'紫外线', humidity:'湿度', pressure:'气压',
  sunshine:'太阳高度', moon:'月亮高度', daylight:'月相标记', celestialTimes:'出落时间',
};
function layerLegendMark(key) {
  const svg = body => `<svg class="layer-mark-svg" viewBox="0 0 22 12" width="22" height="12" aria-hidden="true">${body}</svg>`;
  switch (key) {
    case 'temperature':
      return `<i data-mark="temperature" aria-hidden="true"></i>`;
    case 'feels':
      return `<i data-mark="feels" aria-hidden="true"></i>`;
    case 'precipitation':
      return svg(`<rect x="2" y="5" width="3.2" height="6" rx="1.4" fill="#26c9f5"/><rect x="6.5" y="2.2" width="3.2" height="8.8" rx="1.4" fill="#26c9f5"/><rect x="12.2" y="4.2" width="3.2" height="6.8" rx="1.4" fill="#eef7ff"/><rect x="16.7" y="6.4" width="3.2" height="4.6" rx="1.4" fill="#eef7ff"/>`);
    case 'clouds':
      return svg(`<path d="M5.6 10.2h10.8a2.8 2.8 0 0 0 .4-5.56A4.1 4.1 0 0 0 8.8 3.6a3.1 3.1 0 0 0-3.2 6.6Z" fill="#dcebf9" fill-opacity=".86"/>`);
    case 'gust':
      return svg(`<path d="M1 9L7 4L14 7L21 2" fill="none" stroke="#ffbc88" stroke-dasharray="3 2" stroke-width="1.5"/>`);
    case 'wind':
      return svg(`<path d="M2 8.8L9 4.2L15.5 7.4" fill="none" stroke="#ff7975" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M18.6 3.4L19.8 8.8L17.4 7.6L15 8.8Z" fill="#ff7975" transform="rotate(36 17.4 6.2)"/>`);
    case 'uv':
      return svg(`<path d="M4 10.5V7.6" stroke="#60f99b" stroke-width="2" stroke-linecap="round"/><path d="M8.5 10.5V5.2" stroke="#ffe052" stroke-width="2" stroke-linecap="round"/><path d="M13 10.5V2.6" stroke="#ffab55" stroke-width="2" stroke-linecap="round"/><path d="M17.5 10.5V4.4" stroke="#ff6767" stroke-width="2" stroke-linecap="round"/>`);
    case 'humidity':
      return svg(`<path d="M2.5 6.2Q7.5 2.5 11 6.2T19.5 6.2" fill="none" stroke="#70baff" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="0.1 4.6"/>`);
    case 'pressure':
      return svg(`<path d="M2 7.2Q7 3.2 11.5 6.2T20 5.4" fill="none" stroke="#d5adff" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="3.2 2.6"/>`);
    case 'sunshine':
      return svg(`<path d="M1 8.8H21" stroke="#cfe3f7" stroke-opacity=".42" stroke-width=".9"/><path d="M3.5 8.8Q11 -0.6 18.5 8.8Z" fill="#ffd976" fill-opacity=".24"/><path d="M3.5 8.8Q11 -0.6 18.5 8.8" fill="none" stroke="#ffe188" stroke-width="2" stroke-linecap="round"/>`);
    case 'moon':
      return svg(`<path d="M1 8.8H21" stroke="#cfe3f7" stroke-opacity=".42" stroke-width=".9"/><path d="M3.5 8.8Q11 0 18.5 8.8" fill="none" stroke="#dbeeff" stroke-width="1.6" stroke-opacity=".14" stroke-linecap="round"/><path d="M3.5 8.8Q11 0 18.5 8.8" fill="none" stroke="#f2f8ff" stroke-width=".6" stroke-linecap="round"/>`);
    case 'daylight':
      return svg(`<circle cx="11" cy="6" r="4.6" fill="#0d2238" fill-opacity=".45" stroke="#cfe6ff" stroke-opacity=".42" stroke-width=".8"/><path d="M11 1.4A4.6 4.6 0 1 1 11 10.6A2.2 4.6 0 1 0 11 1.4Z" fill="#fff4d2"/>`);
    case 'celestialTimes':
      return svg(`<path d="M1.5 6H20.5" stroke="#cfe3f7" stroke-opacity=".45" stroke-width="1"/><circle cx="7" cy="6" r="1.9" fill="#ffe395"/><circle cx="15" cy="6" r="1.7" fill="#0d2238" stroke="#a8d4ff" stroke-width="1.1"/><path d="M5 2.4H9" stroke="#ffe395" stroke-width="1.3" stroke-linecap="round"/><path d="M13 9.6H17" stroke="#a8d4ff" stroke-width="1.3" stroke-linecap="round"/>`);
    default:
      return `<i data-mark="${key}" aria-hidden="true"></i>`;
  }
}
const windColor = '#ff7975';

function moonSymbol({illumination,rotation}, timing = "", id = "main") {
  const {phase,fraction} = illumination;
  const index = Math.round(phase * 8) % 8;
  const name = ['新月','娥眉月','上弦月','盈凸月','满月','亏凸月','下弦月','残月'][index];
  return `<title>${name} · 照亮 ${Math.round(fraction*100)}%${timing}</title>
    <circle cx="10" cy="10" r="8" fill="none" stroke="#cce6ff" stroke-width=".5" stroke-opacity=".22"/>
    <path fill="url(#${id}-moon-lit)" transform="rotate(${rotation*180/Math.PI} 10 10)"
      d="${lunarDiscPath(fraction,8,10,10)}"/>`;
}

// Collect events in UTC, then convert to the forecast location's local time.
function lunarPeriods(times, latitude, longitude, offsetSeconds) {
  if (!times.length || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  const hour = 3600000, day = 24*hour, offset = offsetSeconds*1000;
  const first = Date.parse(times[0]+'Z')-offset;
  const last = Date.parse(times[times.length-1]+'Z')-offset+hour;
  const start = Math.floor((first-day)/day)*day;
  const end = Math.ceil((last+day)/day)*day;
  const observer = new Astronomy.Observer(latitude,longitude,0);
  const altitude = ms => skyPosition(new Date(ms),observer,'Moon').clearance;
  const local = ms => new Date(ms+offset).toISOString().slice(0,16);
  const events = [];
  let rising = altitude(start)>0 ? start : null;
  let direction = rising===null ? 1 : -1;
  let cursor = start;
  while (cursor < end) {
    const event = Astronomy.SearchRiseSet('Moon',observer,direction,new Date(cursor),(end-cursor)/day);
    if (!event || +event.date>=end) break;
    events.push({time:+event.date,rise:direction===1});
    cursor = +event.date+1000;
    direction *= -1;
  }
  const periods = [];
  function addPeriod(rise,set) {
    const from=Math.max(rise,first), to=Math.min(set,last);
    if (to<=from) return;
    let peak=from, highest=altitude(from);
    for (let time=from+hour/4; time<=to; time+=hour/4) {
      const height=altitude(time);
      if (height>highest) {peak=time;highest=height;}
    }
    if (altitude(to)>highest) peak=to;
    // Compare whole local minutes, not samples carrying the seconds of moonrise.
    // Near the zenith the apparent tilt can change several degrees in one minute.
    const minute=60000;
    let loMin=Math.ceil(Math.max(from,peak-hour/4)/minute);
    let hiMin=Math.floor(Math.min(to,peak+hour/4,last-minute)/minute);
    while (hiMin-loMin>3) {
      const m1=loMin+Math.floor((hiMin-loMin)/3);
      const m2=hiMin-Math.floor((hiMin-loMin)/3);
      if (altitude(m1*minute)<altitude(m2*minute)) loMin=m1+1;
      else hiMin=m2-1;
    }
    peak=Math.floor(Math.min(peak,last-minute)/minute)*minute;
    highest=-Infinity;
    for (let m=loMin; m<=hiMin; m++) {
      const time=m*minute, height=altitude(time);
      if (height>highest) {peak=time;highest=height;}
    }
    // A rising or setting arc cut by the forecast boundary has no peak to label.
    const peakClipped=(peak===first && altitude(peak-minute)>highest) ||
      (peak===last-minute && altitude(peak+minute)>highest);
    const {illumination,rotation,moon}=lunarAppearance(new Date(peak),latitude,longitude);
    periods.push({from:local(from),to:local(Math.min(to,last-60000)),peak:local(peak),
      illumination,rotation,peakClipped,peakHeight:skyElevation(moon.clearance),
      rise:rise===start ? null : local(rise),set:set===end ? null : local(set)});
  }
  for (const event of events) {
    if (event.rise) rising=event.time;
    else if (rising!==null) {addPeriod(rising,event.time);rising=null;}
  }
  if (rising!==null) addPeriod(rising,end);
  return periods;
}

// Keep the signed hourly heights, including hours when the Moon never rises.
// Rise, set and culmination add minute-precision knots to the same spline.
function lunarCurve(angles,periods,daylightX,step,mini=false) {
  const knots=angles.map(({moonHeight},i)=>({x:(i+.5)*step,height:moonHeight}));
  addHorizonCrossings(knots,periods.flatMap(p=>[p.rise,p.set]).filter(Boolean),daylightX,step);
  for (const period of periods) {
    const x=daylightX(period.peak);
    if (x===null || period.peak===period.rise || period.peak===period.set) continue;
    knots.push({x,height:period.peakHeight});
  }
  return elevationCurve(knots,mini);
}

function lunarLayer({path,horizon,points},id,mini) {
  const width = points?.length ? points[points.length - 1].x + 20 : 4000;
  return `<g data-lunar-height>
    <title>月亮高度</title>
    <defs>
      <linearGradient id="${id}-lunar-silver" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${horizon-1}" y2="${horizon+1}">
        <stop stop-color="#f2f8ff" stop-opacity=".92"/>
        <stop offset="1" stop-color="#c8e1fa" stop-opacity=".56"/>
      </linearGradient>
      <clipPath id="${id}-lunar-above"><rect width="${width}" height="${horizon}"/></clipPath>
      <path id="${id}-lunar-arc" d="${path}"/>
    </defs>
    <use href="#${id}-lunar-arc" clip-path="url(#${id}-lunar-above)" fill="none" stroke="#dbeeff" stroke-width="${mini ? 1.5 : 2.2}" stroke-opacity=".09" stroke-linecap="round"/>
    <use href="#${id}-lunar-arc" fill="none" stroke="url(#${id}-lunar-silver)" stroke-width="${mini ? .45 : .5}" stroke-linecap="round"/>
  </g>`;
}

function lunarMarker(curve,x,mini,currentMoon) {
  const sample=curve.at(x);
  if (!sample) return '';
  const below=sample.y>curve.horizon;
  const marker=!below && currentMoon ? currentMoon :
    `<g data-now-dot><circle r="${mini?1.9:below?3.1:2.6}" fill="${below?'#1b3751':'none'}" stroke="#e1ebf5" stroke-width="${mini ? .85 : 1.1}"/></g>`;
  const label=below?'月亮在地平线下':sample.rising?'月亮上升中':'月亮下降中';
  return `<g data-lunar-now transform="translate(${x} ${sample.y})">
    <title>${label}</title>${marker}
  </g>`;
}

// Fixed Celsius stops shared by both curves and their extrema labels.
const temperatureStops = [
  [-27, '#dba3ff'], [-13, '#ad9bff'], [-5, '#829fff'], [0, '#67caff'],
  [5, '#62e2ef'], [9, '#62e5d4'], [18, '#7be6a4'], [22, '#abe884'],
  [26, '#d8eb77'], [29, '#ffda69'], [32, '#ffad60'], [38, '#ff6868'],
  [46, '#ff569f'],
];

function temperatureColor(value) {
  const upper = temperatureStops.findIndex(([degrees]) => degrees >= value);
  if (upper < 0) return temperatureStops[temperatureStops.length-1][1];
  if (upper === 0) return temperatureStops[0][1];
  const [low, cold] = temperatureStops[upper-1];
  const [high, warm] = temperatureStops[upper];
  const ratio = (value-low)/(high-low);
  const channels = [1,3,5].map(i => {
    const from = parseInt(cold.slice(i,i+2),16);
    const to = parseInt(warm.slice(i,i+2),16);
    return Math.round(from+(to-from)*ratio).toString(16).padStart(2,'0');
  });
  return '#' + channels.join('');
}

function temperatureGradient(min,max) {
  const colors = [temperatureColor(min)];
  for (const [degrees,color] of temperatureStops) {
    if (degrees > min && degrees < max) colors.push(`${color} ${100*(degrees-min)/(max-min)}%`);
  }
  colors.push(temperatureColor(max));
  return `linear-gradient(90deg,${colors.join(',')})`;
}

// Use the sky's actual instant for the active passage, including after midnight.
function phaseForPassage(period,sky,localTime) {
  if (localTime && localTime>=period.from && localTime<=period.to) {
    return {time:localTime,appearance:sky?.illumination ? sky : period};
  }
  return period.peakClipped ? null : {time:period.peak,appearance:period};
}

function chartSky(h,daily,periods,daylightX,width,dayWidth,visibleHours,lunar,sky,localTime,id,showPhases=true,showTimes=true) {
  const mini=id==='mini';
  const horizon=mini?miniHorizonY:horizonY;
  const compact = visibleHours>=144 || dayWidth<90;
  const scale = chartSunRadius(mini)*(compact && !mini ? .78 : .88)/8;
  let marks = '';
  if (showPhases) {
    marks += `<defs><radialGradient id="${id}-moon-lit" gradientUnits="userSpaceOnUse" cx="12" cy="8.6" r="9">
      <stop stop-color="#f9f6ec"/><stop offset=".78" stop-color="#efede3"/><stop offset="1" stop-color="#d6d4cb"/>
    </radialGradient></defs>`;
    for (const period of periods) {
      if (period.peakClipped) continue;
      const time = period.peak;
      const anchor = daylightX(time);
      if (anchor===null) continue;
      const point = lunar?.at(anchor);
      const inset = mini?5:9;
      const x = Math.max(inset,Math.min(width-inset,anchor));
      const y = Math.max(mini?5:11,(point?.y ?? horizon)-16*scale);
      const timing = ` · 月弧最高点 ${time.slice(5).replace('T',' ')} · 月出 ${period.rise?.slice(11,16) || '—'} · 月落 ${period.set?.slice(11,16) || '—'}`;
      marks += `<g data-moon-phase transform="translate(${x-10*scale} ${y-10*scale}) scale(${scale})"><g data-moon-disc>${moonSymbol(period,timing,id)}</g></g>`;
    }
  }
  let stacked=false;
  if (showTimes) {
    const sunMarks=[];
    for (const {kind:key,time} of solarEvents(daily)) {
      const rising=key==='sunrise';
      const color=rising ? '#ffe395' : '#ffb28c';
      const x=daylightX(time);
      if (x!==null && x>=0 && x<=width) sunMarks.push({x,time,key,rising,color});
    }
    sunMarks.sort((a,b)=>a.x-b.x);
    const lunarEvents=[];
    const seenLunar = new Set();
    for (const period of periods || []) {
      for (const [key, time, rising] of [['moonrise', period.rise, true], ['moonset', period.set, false]]) {
        if (!time) continue;
        const dedupe = `${key}:${time.slice(0,16)}`;
        if (seenLunar.has(dedupe)) continue;
        seenLunar.add(dedupe);
        const x=daylightX(time);
        if (x!==null && x>=0 && x<=width) {
          lunarEvents.push({x,time,key,rising,color:'#a8d4ff'});
        }
      }
    }
    lunarEvents.sort((a,b)=>a.x-b.x);
    const fontSize = compact ? 9 : 10.2;
    const minGap = compact ? 28 : 33;
    const solarY = horizonY - 4;
    const solarFallbackY = horizonY - 15;
    const lunarY = horizonY + 14;
    const lunarFallbackY = horizonY + 25;
    let lastSolarTopX = -Infinity;
    let lastSolarHighX = -Infinity;
    let lastLunarTopX = -Infinity;
    let lastLunarLowX = -Infinity;
    sunMarks.forEach(({x,time,key,rising,color})=>{
      const clock=time.slice(11,16);
      const labelText = rising ? '日出' : '日落';
      if (mini) {
        marks += `<path data-solar-event="${key}" d="M${x} ${horizon-1.5}v3" stroke="${color}" stroke-width="1" stroke-linecap="round">
          <title>${labelText} ${clock}</title></path>`;
        return;
      }
      let y = solarY;
      if (x - lastSolarTopX < minGap) {
        if (x - lastSolarHighX < minGap) return;
        y = solarFallbackY;
        lastSolarHighX = x;
      } else {
        lastSolarTopX = x;
      }
      const quality = twilightQuality(h,time);
      const title = `${labelText} ${clock}${quality===null?'':` · ${rising?'朝霞':'晚霞'}评分 ${Math.round(quality*100)}/100`}`;
      marks += `<g data-solar-event="${key}"><title>${title}</title><circle data-horizon-dot="solar" cx="${x}" cy="${horizon}" r="1.8" fill="${color}" fill-opacity=".92"/><text data-time-tick data-celestial-time="solar" x="${x}" y="${y}" text-anchor="middle" fill="${color}" fill-opacity=".86" font-size="${fontSize}" paint-order="stroke" stroke="#142a40" stroke-opacity=".55" stroke-width="1.2" stroke-linejoin="round" font-weight="400">${clock}</text></g>`;
    });
    lunarEvents.forEach(({x,time,key,rising,color})=>{
      const clock=time.slice(11,16);
      const labelText = rising ? '月出' : '月落';
      if (mini) {
        marks += `<path data-lunar-event="${key}" d="M${x} ${horizon-1.5}v3" stroke="${color}" stroke-width="1" stroke-linecap="round">
          <title>${labelText} ${clock}</title></path>`;
        return;
      }
      let y = lunarY;
      if (x - lastLunarTopX < minGap) {
        if (x - lastLunarLowX < minGap) return;
        y = lunarFallbackY;
        lastLunarLowX = x;
        stacked = true;
      } else {
        lastLunarTopX = x;
      }
      const title = `${labelText} ${clock}`;
      marks += `<g data-lunar-event="${key}"><title>${title}</title><circle data-horizon-dot="lunar" cx="${x}" cy="${horizon}" r="1.6" fill="#0d2238" stroke="${color}" stroke-width="1.1"/><text data-time-tick data-celestial-time="lunar" x="${x}" y="${y}" text-anchor="middle" fill="${color}" fill-opacity=".86" font-size="${fontSize}" paint-order="stroke" stroke="#142a40" stroke-opacity=".55" stroke-width="1.2" stroke-linejoin="round" font-weight="400">${clock}</text></g>`;
    });
  }
  return {marks,stacked,currentMoon:''};
}

// Highlight the strongest hour of each continuous episode, using native units.
function trendEvents(h) {
  const result = new Map();
  function peaks(kind, values, threshold, text) {
    let peak = -1;
    for (let i=0; i<=h.time.length; i++) {
      if (Number.isFinite(values?.[i]) && values[i] >= threshold) {
        if (peak < 0 || values[i] > values[peak]) peak = i;
      } else if (peak >= 0) {
        if (!result.has(peak)) result.set(peak, []);
        result.get(peak).push({kind, text:text(values[peak])});
        peak = -1;
      }
    }
  }
  peaks('precipitation', h.precipitation, 5, v=>'小时降水 '+v.toFixed(1)+' mm');
  peaks('gust', h.wind_gusts_10m, 14, v=>'阵风 '+(v*windFactor()).toFixed(1)+' '+windUnit);
  const temps = h.temperature_2m || [];
  peaks('temperature', temps.map((t,i)=>Number.isFinite(t) && Number.isFinite(temps[i-6]) ? temps[i-6]-t : null),
    6, v=>'6 小时降温 '+v.toFixed(1)+'°');
  return result;
}

function eventMarks(events, tx, base) {
  const symbols = {
    temperature:['#9edcff','M0 -4V4M-3 1L0 4L3 1'],
    gust:['#ffbd98','M-4 -1H2a1.6 1.6 0 1 0-1.6-1.6M-3 2H1a1.4 1.4 0 1 1-1.4 1.4'],
    precipitation:['#5ce0ff','M0 -4Q-6 3 0 4Q6 3 0 -4Z']
  };
  let svg='', previous=-Infinity;
  for (const [i,items] of [...events].sort((a,b)=>a[0]-b[0])) {
    const x=tx(i);
    if (x-previous < 17) continue;
    previous=x;
    const [color,path]=symbols[items[0].kind];
    svg+=`<g data-event="${i}" transform="translate(${x} ${base-9})" stroke="${color}" fill="#102337"><title>${items.map(item=>item.text).join(' · ')}</title><circle r="7"/><path d="${path}" fill="none" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  }
  return svg;
}

function overviewLayers(layers) {
  // Keep custom single-metric views useful while simplifying dense overviews.
  const result=new Set(layers);
  if (result.has('temperature')) {
    for (const key of ['feels','humidity','pressure','uv','gust','wind']) result.delete(key);
  }
  return result;
}

function compositeSvg(h,width,mini=false,nowTime=null,startHour=0,visibleHours=h.time.length,daily=null,layers=new Set(Object.keys(chartLayers)),moonPeriods=[],angles=[],liveSky=null,clouds=cloudProfile(h),comparison=null){
  if (comparison) layers = new Set();
  const n=h.time.length, step=width/n, dayWidth=step*24;
  const datesOnly = mini || visibleHours>=144 || dayWidth<74;
  const showPhases = layers.has('daylight');
  const showTimes = layers.has('celestialTimes');
  const showSky = showPhases || showTimes;
  const height=mini?144:405, base=mini?109:height-(datesOnly?32:54);
  const showClouds=layers.has('clouds') && clouds.some(c=>c.cover);
  const top=mini ? 42 : horizonY+(showSky ? 88 : 80);
  // Use the full forecast horizon for vertical domains so panning across days
  // never rescales or redraws curves.
  const values = [layers.has('temperature') ? h.temperature_2m : [], layers.has('feels') ? h.apparent_temperature || [] : []]
    .flat().filter(Number.isFinite);
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 10;
  const padding = Math.max(0.75, (high - low) * (mini ? 0.07 : 0.11));
  const lo = low - padding, hi = high + padding;
  const barHeight = mini ? 23 : 53;
  const temperatureBottom = base - barHeight - (mini ? 0 : 10);
  const tx = i => (i + 0.5) * step;
  const ty = value => temperatureBottom - (value - lo) / (hi - lo) * (temperatureBottom - top);
  const shortHours = visibleHours > 36;
  const tickHours = [1,2,3,6,12].find(hours => hours*step >= (shortHours ? 24 : 36)) || 12;
  let lastDateX = -Infinity;
  const rainMax=Math.max(1,...h.time.map((_,i)=>compositeRain(h,i)).filter(Number.isFinite));
  const snowMax=Math.max(.1,...(h.snowfall||[]).filter(Number.isFinite));
  const precipMax = Math.max(rainMax,...(h.snowfall || []).filter(Number.isFinite).map(snowWaterMm));
  const coldest = temperatureStops[0][0];
  const hottest = temperatureStops[temperatureStops.length-1][0];
  const gradientStops = temperatureStops.map(([degrees,color]) =>
    `<stop offset="${(degrees-coldest)/(hottest-coldest)}" stop-color="${color}"/>`
  ).join('');
  const air = layers.has('temperature') ? hourlyCurve(h.temperature_2m,tx,ty,base) : null;
  const feels = layers.has('feels') ? hourlyCurve(h.apparent_temperature || [],tx,ty) : null;
  const id=mini?'mini':'main';let s=`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="none" role="img" aria-label="${mini?'全部日期缩略图':comparison?comparisonFields[comparison.metric]+'多模型对比及降雨时段':'日月高度、云量、日照、气温、雨雪与风向趋势'}"><defs><linearGradient id="${id}-temp" gradientUnits="userSpaceOnUse" x1="0" y1="${ty(coldest)}" x2="0" y2="${ty(hottest)}">${gradientStops}</linearGradient><linearGradient id="${id}-fade" gradientUnits="userSpaceOnUse" x1="0" y1="${top}" x2="0" y2="${base}">
    <stop stop-color="white" stop-opacity=".19"/>
    <stop offset=".4" stop-color="white" stop-opacity=".09"/>
    <stop offset=".7" stop-color="white" stop-opacity=".035"/>
    <stop offset="1" stop-color="white" stop-opacity="0"/>
  </linearGradient>
  ${air ? `<path id="${id}-air" d="${air.path}"/>
    <mask id="${id}-fill" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${base}">
      <rect width="${width}" height="${base}" fill="url(#${id}-fade)"/>
      <g fill="none" stroke="white" stroke-linejoin="round">
        <use href="#${id}-air" stroke-width="${mini?14:36}" stroke-opacity=".025"/>
        <use href="#${id}-air" stroke-width="${mini?7:18}" stroke-opacity=".04"/>
      </g>
    </mask>` : ''}
  <linearGradient id="${id}-midnight" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${height}">
    <stop stop-color="#cce5ff" stop-opacity=".12"/>
    <stop offset=".23" stop-color="#cce5ff" stop-opacity=".75"/>
    <stop offset=".79" stop-color="#cce5ff" stop-opacity=".75"/>
    <stop offset="1" stop-color="#cce5ff" stop-opacity=".2"/>
  </linearGradient></defs>`;
  // Use the same local timeline for the sky symbols and daylight gradients.
  const timeIndices = new Map(h.time.map((time, i) => [time, i]));
  function daylightX(time) {
    if (!time) return null;
    const index = timeIndices.get(time.slice(0,13) + ':00');
    const seconds = Number(time.slice(17,19)) || 0;
    return index === undefined ? null : (index + Number(time.slice(14,16)) / 60 + seconds / 3600 + 0.5) * step;
  }
  if (mini) s += `<rect width="${width}" height="${base}" fill="#0a1934" opacity=".25"/>`;
  s += daylightLayer(h,daily,clouds,angles,daylightX,width,base,id,mini);
  h.time.forEach((t,i)=>{
    const hour = Number(t.slice(11,13));
    if (!datesOnly && hour && hour%tickHours===0) {
      const time = t.slice(11,shortHours?13:16);
      s += `<path d="M${tx(i)} 0V${base}" stroke="#d6eaff" stroke-opacity=".075" stroke-width=".75"/>
        <path d="M${tx(i)} ${base+3}v4" stroke="#bed7ee" stroke-opacity=".56"/>
        <text data-time-tick x="${tx(i)}" y="${base+22}" font-weight="450" text-anchor="middle" fill="#bcd1e7" font-size="10.5">${time}</text>`;
    }
    if (i === 0 || t.slice(0,10) !== h.time[i-1].slice(0,10)) {
      const x = i * step;
      const divider = `M${x} 0V${mini ? base+9 : height-3}`;
      s += `<g stroke="url(#${id}-midnight)">
        <path d="${divider}" stroke-width="${mini?3:6}" opacity=".07"/>
        <path d="${divider}" stroke-width="${mini ? .75 : 1.1}" opacity="${mini ? .62 : .92}"/></g>
        <path d="M${x} ${base+2}v6" stroke="#c3dff7" stroke-opacity=".8" stroke-width="${mini?1:1.4}" stroke-linecap="round"/>`;
      const compactDate = step * 24 < (mini ? 53 : 78);
      const narrowDay = !mini && dayWidth < 52;
      if (x-lastDateX >= (mini ? 18 : 30)) {
        const labelY = height - (mini ? 17 : 19);
        const weekday = shortWeekday(t);
        const weekend = weekday === '六' || weekday === '日';
        const today = t.slice(0,10) === nowTime?.slice(0,10);
        const prefix = narrowDay || mini ? (today ? '今' : weekday) : today ? '今天' : '周' + weekday;
        const suffix = compactDate ? t.slice(8,10) : t.slice(5,10).replace('-','/');
        const date = mini && dayWidth<30 ? suffix : prefix + (compactDate && (mini || narrowDay) ? '' : ' ') + suffix;
        s += `<rect x="${x}" y="${labelY}" width="0" height="${mini ? 15 : 18}" rx="5"
          fill="${weekend ? '#6fa79e' : '#a6c8ea'}" opacity="${today ? .29 : weekend ? .24 : .095}"/>
          <text data-date-label data-start="${x}" data-span="${dayWidth}" text-anchor="middle" x="${x+dayWidth/2}" y="${height-5}" fill="${weekend ? '#d1eee5' : '#e4effa'}" font-size="${mini ? 9.5 : 11}" font-weight="${today ? 700 : 500}">${date}</text>`;
        lastDateX = x;
      }
    }

  });
  function timeGuide(x) {
    let s = '';
    const marker = `M${x} 0V${base+3}`;
    const lineGradId = `${id}-now-line`;
    s += `<defs><linearGradient id="${lineGradId}" x1="0" y1="0" x2="0" y2="${base+3}" gradientUnits="userSpaceOnUse">
      <stop stop-color="#c8f7f2" stop-opacity="${mini ? .28 : .42}"/>
      <stop offset=".12" stop-color="#d8fbf7" stop-opacity="${mini ? .86 : .92}"/>
      <stop offset=".84" stop-color="#c8f7f2" stop-opacity="${mini ? .76 : .82}"/>
      <stop offset="1" stop-color="#c8f7f2" stop-opacity=".12"/>
    </linearGradient></defs>`;
    s += `<g data-now-guide><title>现在 ${nowTime.slice(11,16)}</title>`;
    if (!mini) {
      s += `<path d="${marker}" stroke="#081a2c" stroke-width="2.4" stroke-opacity=".28"/>`;
    }
    s += `<path d="${marker}" stroke="url(#${lineGradId})" stroke-width="${mini ? .9 : 1.05}" stroke-dasharray="${mini ? 'none' : '3 2.5'}"/>`;
    if (!mini) {
      s += `<g data-now-cap transform="translate(${x} 3.5)"><g data-now-anchor>
        <circle r="4.8" fill="#a8f5ec" opacity=".18"/>
        <circle r="2.2" fill="#e6fffc" stroke="#5ad8ce" stroke-width="1"/>
      </g></g>`;
    }
    s += '</g>';
    return s;
  }
  if (comparison) {
    const markerX = daylightX(nowTime);
    const overlay = comparisonPlot(comparison,tx,step,base,mini,markerX);
    const svg = s + overlay.svg + (markerX===null?'':timeGuide(markerX)) + '</svg>';
    return {...overlay, svg, step, comparison:true};
  }
  const solar=layers.has('sunshine') && angles.length ? solarCurve(angles,daily,daylightX,step,mini) : null;
  const lunar=layers.has('moon') && angles.length ? lunarCurve(angles,moonPeriods,daylightX,step,mini) : null;
  const sky=showSky ? chartSky(h,daily,moonPeriods,daylightX,width,dayWidth,visibleHours,lunar,liveSky,nowTime,id,showPhases,showTimes) : {marks:'',stacked:false,currentMoon:''};
  const cloudCenter = mini ? 28 : horizonY+(showTimes ? (sky.stacked ? 45 : 37) : showPhases ? 35 : layers.has('sunshine') ? 33 : 28);
  const cloudRadius = mini ? 7 : (showTimes && sky.stacked) ? 20 : 25;
  if (solar || lunar) {
    const horizon=solar?.horizon ?? lunar.horizon;
    const bandH = mini ? 4 : 8;
    s+=`<defs><linearGradient id="${id}-horizon-band" x1="0" y1="${horizon}" x2="0" y2="${horizon+bandH}" gradientUnits="userSpaceOnUse">
      <stop stop-color="#05101d" stop-opacity="${mini ? .26 : .38}"/><stop offset="1" stop-color="#05101d" stop-opacity="0"/>
    </linearGradient></defs>
    <rect x="0" y="${horizon}" width="${width}" height="${bandH}" fill="url(#${id}-horizon-band)"/>
    <path data-horizon d="M0 ${horizon}H${width}" stroke="#cfe3f7" stroke-width="${mini ? .75 : 1}" stroke-opacity="${mini ? .28 : .36}"/>`;
  }
  if (solar) s += sunshineLayer(h,clouds,angles,step,id,mini,solar,showClouds ? cloudCenter : null);
  if (lunar) s += lunarLayer(lunar,id,mini);
  if (showClouds) {
    s += `<use href="#trend-clouds" transform="translate(0 ${cloudCenter-cloudRadius}) scale(${width/cloudTextureWidth(n)} ${2*cloudRadius/cloudTextureHeight})"/>`;
  }
  let zeroY = null;
  if ((layers.has('temperature') || layers.has('feels')) && values.length && lo <= 0 && hi >= 0) {
    zeroY = ty(0);
    s += `<path d="M0 ${zeroY}H${width}" stroke="#fff" stroke-opacity=".58" stroke-width=".75" stroke-dasharray="3 5"><title>0°C</title></path>`;
  }
  if (showSky) s += sky.marks;
  const temperatureClip = id + '-temperature-clip';
  s += `<defs><clipPath id="${temperatureClip}"><rect x="0" y="${top-2}" width="${width}" height="${base-top+2}"/></clipPath></defs><g clip-path="url(#${temperatureClip})">`;
  // Keep secondary curves behind the temperature. Reuse the path for a small,
  // soft rim without running a blur filter across the whole scrollable SVG.
  if (air) {
    s += `<path data-line="temperature" d="${air.area}" fill="url(#${id}-temp)" mask="url(#${id}-fill)"/>`;
  }
  if (feels) {
    s += `<path data-line="feels" d="${feels.path}" fill="none" stroke="url(#${id}-temp)" stroke-opacity="${air ? mini ? .45 : .67 : .92}" stroke-width="${mini ? .9 : air?1.15:1.8}"/>`;
  }
  s += '</g>';
  const humidityY = value => top + (base-top) * (.88 - .78 * Math.max(0,Math.min(100,value))/100);
  if (layers.has('humidity')) {
    const {path} = hourlyCurve(h.relative_humidity_2m || [],tx,humidityY);
    s += `<path data-secondary-layer data-line="humidity" id="${id}-humidity" d="${path}" fill="none" stroke="#70baff" stroke-linecap="round" stroke-dasharray="0 ${mini?5:7.5}" stroke-width="${mini?2:2.4}" stroke-opacity="${air ? mini ? .30 : .42 : .74}"/>`;
  }
  if (layers.has('pressure')) {
    const pressureValues = (h.pressure_msl || []).filter(Number.isFinite);
    const pressureLow = pressureValues.length ? Math.min(...pressureValues)-1 : 990;
    const pressureHigh = pressureValues.length ? Math.max(...pressureValues)+1 : 1040;
    const pressureY = value => temperatureBottom - (value-pressureLow)/(pressureHigh-pressureLow)*(temperatureBottom-top);
    const {path} = hourlyCurve(h.pressure_msl || [],tx,pressureY);
    s += `<path data-secondary-layer data-line="pressure" d="${path}" fill="none" stroke="#d5adff" stroke-linecap="round" stroke-dasharray="${mini?'3 3':'4 5'}"
      stroke-width="${mini ? .8 : 1.05}" stroke-opacity="${air ? mini ? .26 : .38 : .70}"/>`;
  }
  if (air) {
    s += `<g data-line="temperature" clip-path="url(#${temperatureClip})" fill="none" stroke="url(#${id}-temp)" stroke-linecap="round">
      <use href="#${id}-air" stroke-width="${mini?5:11}" stroke-opacity=".045"/>
      <use href="#${id}-air" stroke-width="${mini?3:6}" stroke-opacity=".1"/>
      <use href="#${id}-air" stroke-width="${mini?1.8:2.65}"/></g>`;
  }
  const speeds = h.wind_speed_10m || [];
  const gusts = layers.has('gust') ? h.wind_gusts_10m || [] : [];
  const validSpeeds = [...(layers.has('wind') ? speeds : []), ...gusts].filter(Number.isFinite);
  const windMin = validSpeeds.length ? Math.min(...validSpeeds) : 0;
  const windRange = Math.max(1, Math.max(windMin, ...validSpeeds) - windMin);
  const windPoints = [];
  const windNodes = [];
  const windY = speed => (base - (mini ? 9 : 18)) - (speed - windMin) / windRange * (mini ? 31 : 90);
  const arrowInterval = Math.max(mini ? 12 : 3, Math.ceil((mini ? 34 : 49) / step));
  let windPath = '', windArrows = '', connectedWind = false, lastWindArrow = -Infinity;
  if (layers.has('wind')) speeds.forEach((speed,i) => {
    if (!Number.isFinite(speed)) { connectedWind = false; return; }
    if (connectedWind && i % arrowInterval !== 0 && Number.isFinite(speeds[i+1])) return;
    const x = tx(i), y = windY(speed);
    if (!mini) windPoints.push({x,y,connected:connectedWind});
    const direction = h.wind_direction_10m?.[i];
    let gap = 0;
    if (Number.isFinite(direction) && x-lastWindArrow >= (mini ? 27 : 40)) {
      lastWindArrow = x;
      const scale = (mini ? .8 : 1.15) * (.65 + .68 * (speed - windMin) / windRange);
      gap = 6 * scale + 1.5;
      windArrows += `<path data-wind-speed="${speed}" data-wind-dir="${direction}" d="M0 -6L3.5 4L0 2L-3.5 4Z" transform="translate(${x} ${y}) rotate(${direction+180}) scale(${scale})" fill="${windColor}"><title>风速 ${(speed*windFactor()).toFixed(1)} ${windUnit}，风从 ${direction}° 来</title></path>`;
    }
    const prev = connectedWind ? windNodes[windNodes.length - 1] : null;
    if (prev) {
      const dx = x - prev.x, dy = y - prev.y, dist = Math.hypot(dx, dy);
      if (dist > prev.gap + gap + .5) {
        const sx = prev.x + dx * (prev.gap / dist), sy = prev.y + dy * (prev.gap / dist);
        const ex = x - dx * (gap / dist), ey = y - dy * (gap / dist);
        windPath += `M${sx.toFixed(2)},${sy.toFixed(2)}L${ex.toFixed(2)},${ey.toFixed(2)} `;
      }
    }
    windNodes.push({x, y, gap});
    connectedWind = true;
  });
  if (layers.has('uv')) s += ultravioletLayer(h,step,id,mini,base);
  const arms = Array.from({length:6}, (_, arm) =>
    `<path transform="rotate(${arm*60})" d="M0 0V-5M-1.5 -3.9L0 -2.6L1.5 -3.9"/>`
  ).join('');
  s += `<defs><g id="${id}-flake" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round">${arms}</g></defs>`;
  let lastIconRight = -Infinity, previousType = '';
  h.time.forEach((t,i)=>{
    const rain=compositeRain(h,i),snow=h.snowfall?.[i];
    if (!layers.has('precipitation')) return;
    const mixed = rain > 0 && snow > 0;
    const barWidth = step * (mixed ? 0.36 : 0.78);
    function addBar(amount, maximum, offset, color) {
      if (!Number.isFinite(amount) || amount <= 0) return;
      const height = amount / maximum * barHeight;
      const x = tx(i) + offset - barWidth / 2;
      s += `<rect x="${x}" y="${base-height}" width="${barWidth}" height="${height}" rx="${Math.min(3, barWidth/2)}" fill="${color}"/>`;
    }
    addBar(rain, precipMax, mixed ? -step * 0.21 : 0, '#26c9f5');
    addBar(snowWaterMm(snow), precipMax, mixed ? step * 0.21 : 0, '#fff');
    const type = (rain > 0 ? 'rain' : '') + (snow > 0 ? 'snow' : '');
    const baseScale = mini ? 0.67 : 1;
    const size = (amount, max) => amount > 0 ? baseScale * (0.55 + 0.7 * Math.sqrt(amount / max)) : 0;
    const rainScale = size(rain, rainMax);
    const snowScale = size(snow, snowMax);
    const offset = mixed ? (4 * rainScale + 5 * snowScale + 2 * baseScale) / 2 : 0;
    const scale = Math.max(rainScale, snowScale);
    const left = tx(i) - offset - 5 * scale;
    if (type && (type !== previousType || left >= lastIconRight + 2 * scale)) {
      // A mixed pair can span several hours on the overview. Clear the lowest
      // edge within its full width, including the neighboring spline segments.
      const reach=Math.ceil((offset+5*scale)/step);
      let edge=0;
      if (layers.has('clouds')) {
        for (let j=Math.max(0,i-reach); j<=Math.min(n-1,i+reach); j++) {
          edge=Math.max(edge,clouds[j].below);
        }
      }
      const y = cloudCenter + cloudRadius * edge + 7 * scale;
      if (rain > 0) s += `<path transform="translate(${tx(i)-offset} ${y}) scale(${rainScale})" d="M0 -5C-1 -3 -3.7 .2 -3.7 2A3.7 3.7 0 0 0 3.7 2C3.7 .2 1 -3 0 -5Z" fill="#43cafa"/>`;
      if (snow > 0) s += `<use href="#${id}-flake" transform="translate(${tx(i)+offset} ${y}) scale(${snowScale})"/>`;
      lastIconRight = tx(i) + offset + 5 * scale;
    }
    previousType = type;
  });
  const gustPath = gusts.some(Number.isFinite) ? hourlyCurve(gusts,tx,windY) : null;
  if (gustPath) {
    s += `<path data-line="gust" data-gust-line d="${gustPath.path}" fill="none" stroke="#ffbc88" stroke-width="${mini ? .85 : 1.3}" stroke-dasharray="4 3" stroke-linecap="round" opacity=".88"/>`;
  }
  if (layers.has('wind')) s += `<g data-line="wind"><path d="${windPath}" fill="none" stroke="${windColor}" stroke-width="${mini ? .9 : 1.35}" stroke-linecap="round" stroke-linejoin="round"/>${windArrows}</g>`;
  if (!mini) {
    const airSeries = layers.has('temperature') ? h.temperature_2m : null;
    const feelsSeries = layers.has('feels') ? (h.apparent_temperature || []) : null;
    for (const [series,feels] of [[h.temperature_2m,false],[h.apparent_temperature || [],true]]) {
      if (!layers.has(feels ? 'feels' : 'temperature')) continue;
      const otherSeries = feels ? airSeries : feelsSeries;
      const days = new Map();
      series.forEach((value,i) => {
        if (!Number.isFinite(value)) return;
        const day = h.time[i].slice(0,10);
        const extremes = days.get(day) || {high:i, low:i};
        if (value > series[extremes.high]) extremes.high = i;
        if (value < series[extremes.low]) extremes.low = i;
        days.set(day,extremes);
      });
      for (const {high,low} of days.values()) {
        // Place each label on the outer side of its own curve relative to the
        // companion series at that hour so a cooler curve's label never flips
        // above a warmer curve (or vice versa).
        const sideFor = (idx, isHigh) => {
          const val = series[idx], other = otherSeries?.[idx];
          if (Number.isFinite(other) && Math.abs(val - other) >= .05) {
            return val > other ? (feels ? -9 : -9) : (feels ? 13 : 12);
          }
          return isHigh ? (feels ? 13 : -9) : (feels ? -9 : 12);
        };
        const labels = [[high, sideFor(high, true)]];
        if (low !== high) labels.push([low, sideFor(low, false)]);
        for (const [i,offset] of labels) {
          const value = series[i];
          const color = temperatureColor(value);
          if (value < lo || value > hi) continue;
          s += `<text data-thermal-label="${offset}" data-series="${feels ? 'feels' : 'temperature'}" data-day="${h.time[i].slice(0,10)}" paint-order="stroke" stroke="#142c44" stroke-opacity=".84" stroke-linejoin="round" x="${tx(i)}" y="${ty(value)+offset}" text-anchor="middle" fill="${color}" font-weight="500" fill-opacity="${feels ? .76 : 1}" font-size="${(feels ? 11 : 12) - (step*24<70 ? 1 : 0)}">${value.toFixed(1)}°</text>`;
        }
      }
    }
  }
  if (!mini) s += eventMarks(trendEvents(h), tx, base);
  let nowPoint = null;
  const nowIndex = nowTime ? timeIndices.get(nowTime.slice(0,13) + ':00') : undefined;
  if (nowIndex !== undefined) {
    const fraction = Number(nowTime.slice(14,16))/60;
    const x = tx(nowIndex + fraction);
    const y = air?.at(nowIndex,fraction);
    s += timeGuide(x);
    if (Number.isFinite(y) && y>=top && y<=temperatureBottom) {
      nowPoint = {x,y};
      s += `<g transform="translate(${x} ${y})"><g data-now-dot>
        <circle r="${mini?3.6:6.8}" fill="#9ef6ee" opacity=".2"/>
        <circle r="${mini?1.9:3.2}" fill="#f6ffff" stroke="#4ed8d0" stroke-width="${mini ? .85 : 1.45}"/>
      </g></g>`;
    }
  }
  // Clip each visible line segment to the full width of a label, including stroke clearance.
  function curveBands(left,right) {
    const bands = [];
    const first = Math.max(0,Math.floor(left/step-.5));
    if (nowPoint && left <= nowPoint.x+6 && right >= nowPoint.x-6) {
      bands.push({top:nowPoint.y-8,bottom:nowPoint.y+8});
    }
    for (const curve of [air,feels,gustPath]) {
      if (!curve) continue;
      for (let i=first; i+1<n && tx(i)<=right; i++) {
        // Each interval is monotone, so its clipped endpoints bound the whole curve.
        const a = curve.at(i,Math.max(0,(left-tx(i))/step));
        const b = curve.at(i,Math.min(1,(right-tx(i))/step));
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        bands.push({top:Math.min(a,b)-4,bottom:Math.max(a,b)+4,secondary:curve===gustPath || (curve===feels && !!air)});
      }
    }
    for (const [i,point] of windPoints.entries()) {
      if (point.x >= left-4 && point.x <= right+4) bands.push({top:point.y-8,bottom:point.y+8,secondary:true});
      const prev = windPoints[i-1];
      if (!point.connected || prev.x > right || point.x < left) continue;
      const slope = (point.y-prev.y)/(point.x-prev.x);
      const a = prev.y+slope*Math.max(0,left-prev.x);
      const b = prev.y+slope*Math.min(point.x-prev.x,right-prev.x);
      bands.push({top:Math.min(a,b)-3,bottom:Math.max(a,b)+3,secondary:true});
    }
    return bands;
  }
  const yRatioAt = value => Number.isFinite(value) && value >= lo && value <= hi ? ty(value) / height : null;
  const airRatios = layers.has('temperature') ? h.temperature_2m.map(yRatioAt) : null;
  const feelsRatios = layers.has('feels') ? (h.apparent_temperature || []).map(yRatioAt) : null;
  return {svg:s+'</svg>',step,rainMax,snowMax,curveBands,labelTop:top-9,labelBottom:base-barHeight,zeroRatio:zeroY===null ? null : zeroY/height,airRatios,feelsRatios};
}
function upcomingWeather(h, now) {
  const hours = h.time.slice(now, now + 6);
  const states = hours.map((_, i) => hourlyWeather(h, now + i));
  const cells = hours.map((time, i) => {
    const [label,color] = states[i];
    return `<span style="--hour-color:${color}" title="${label} · ${time.slice(11,16)}">${compactHour(time)}</span>`;
  }).join('');
  return `<p class="weather-change forecast-brief"></p><div class="weather-hours" aria-label="未来逐小时天气">${cells}</div>`;
}
function isWindMetric(key) {
  return key === 'wind_speed_10m' || key === 'wind_gusts_10m';
}

function hourMetrics(h) {
  const metrics = {
    temperature_2m: ['气温', '°', 0],
    apparent_temperature: ['体感', '°', 0],
    precipitation_probability: ['降水概率', '%', 0],
    rain: ['雨量', ' mm', 1],
    snowfall: ['雪量', ' cm', 1],
    wind_speed_10m: ['风速', ' ' + windUnit, 1],
    wind_gusts_10m: ['阵风', ' ' + windUnit, 1],
    relative_humidity_2m: ['湿度', '%', 0],
    pressure_msl: ['气压', ' hPa', 0],
    uv_index: ['紫外线', '', 1],
  };
  const format = (value, key) => Number.isFinite(value) ?
    value.toFixed(metrics[key][2]) + (isWindMetric(key) ? ' ' + windUnit : metrics[key][1]) : '—';
  const valueAt = (i, key) => key === 'rain' ? compositeRain(h,i) :
    isWindMetric(key) && Number.isFinite(h[key]?.[i]) ?
      h[key][i] * windFactor() : h[key]?.[i];
  return {metrics,format,valueAt};
}

function hourlyWeather(h,i) {
  const code = h.weather_code?.[i];
  const [, condition] = weather(code);
  if (code === 0) return [h.is_day?.[i] ? '晴' : '晴夜', h.is_day?.[i] ? '#edc759' : '#858dd0'];
  if (code === 1) return ['晴间多云','#cfac68'];
  if (code === 2) return ['多云','#91a9c2'];
  if (code === 3) return ['阴','#60788e'];
  if (code >= 51 && code <= 57) return ['毛毛雨','#4798b4'];
  if (h.snowfall?.[i] > 0) return [h.rain?.[i] > 0 ? '雨雪' : condition,'#e6f1ff'];
  if (compositeRain(h,i) > 0) return [condition,'#38bfe9'];
  return [condition,'#6a88a6'];
}

const hourMetricColors = {
  precipitation_probability:'#86dfff', rain:'#26c9f5', snowfall:'#fff',
  wind_speed_10m:windColor, wind_gusts_10m:'#ffbc88', relative_humidity_2m:'#70baff', pressure_msl:'#d5adff',
};

function metricColor(key, value) {
  if (!Number.isFinite(value)) return 'inherit';
  if (key === 'temperature_2m' || key === 'apparent_temperature') return temperatureColor(value);
  if (key === 'uv_index') return (uvBands.find(band => value < band.max) || uvBands.at(-1)).color;
  return hourMetricColors[key] || 'inherit';
}

function hourlyRows(h, ids, current = null) {
  let previousDay = '', previousCondition = '';
  return ids.map(i => {
    const time = h.time[i], day = time.slice(0,10);
    const [condition,color] = hourlyWeather(h,i);
    const newDay = day !== previousDay;
    const weekday = shortWeekday(day);
    const weekend = weekday === '六' || weekday === '日';
    const description = newDay || condition !== previousCondition ? condition : '';
    previousDay = day;
    previousCondition = condition;
    return `<div class="hourly-timeline-slot" style="--hour-color:${color}">
      ${current !== null && newDay ? `<h4${weekend ? ' class="weekend-date"' : ''}>周${weekday} <small>${day.slice(5).replace('-','/')}</small></h4>` : ''}
      <div class="hourly-timeline-row">
        <time datetime="${time}">${i === current ? '当前' : time.slice(11,16)}</time>
        <div class="hourly-timeline-reading">
          <span class="hourly-timeline-condition">${description}</span>
          <div class="hourly-timeline-track"><b></b></div>
        </div>
      </div></div>`;
  }).join('');
}

function alignHourlyLines(rows) {
  const updates = [];
  for (const row of rows.querySelectorAll('.hourly-timeline-row')) {
    if (!row.getClientRects().length) continue;
    const condition = row.querySelector('.hourly-timeline-condition');
    const track = row.querySelector('.hourly-timeline-track');
    const trackRect = track.getBoundingClientRect();
    const badge = track.querySelector('b');
    const halfWidth = badge.getBoundingClientRect().width / 2;
    const hasCondition = Boolean(condition.textContent);
    const start = hasCondition
      ? Math.max(0, condition.getBoundingClientRect().right + 8 - trackRect.left)
      : 0;
    const ratio = Number(track.dataset.ratio ?? 0);
    const usable = Math.max(0, trackRect.width - 2 * halfWidth);
    const minLeft = halfWidth + usable * .08;
    const maxLeft = Math.max(minLeft, trackRect.width - halfWidth - usable * .06);
    const center = minLeft + Math.max(0, Math.min(1, ratio)) * (maxLeft - minLeft);
    updates.push([track, start, halfWidth, center, hasCondition]);
  }
  for (const [track, start, halfWidth, center, hasCondition] of updates) {
    track.style.setProperty('--line-start', `${start}px`);
    track.style.setProperty('--badge-half', `${halfWidth}px`);
    track.style.setProperty('--value-position', `${center}px`);
    track.classList.toggle('is-continued', !hasCondition);
  }
}

function updateHourlyValues(rows, values, key, format, count, domain = values.slice(0,count)) {
  const valid = domain.filter(Number.isFinite);
  const temperature = key === 'temperature_2m' || key === 'apparent_temperature';
  const minimum = valid.length ? Math.min(...valid) : 0;
  const maximum = valid.length ? Math.max(...valid) : minimum;
  const percentage = key === 'precipitation_probability' || key === 'relative_humidity_2m';
  const low = percentage ? minimum * .85 : minimum;
  const high = percentage ? maximum * .85 + 15 : maximum;
  rows.querySelectorAll('.hourly-timeline-track b').forEach((value,index) => {
    const reading = values[index];
    const ratio = Number.isFinite(reading) ? (high > low ? (reading-low)/(high-low) : (high === 0 && !temperature ? 0 : .5)) : 0;
    const clamped = Math.max(0, Math.min(1, ratio));
    value.parentElement.dataset.ratio = String(clamped);
    value.parentElement.style.setProperty('--value-position', `${31 + clamped * 43}%`);
    value.style.setProperty('--reading-color',metricColor(key,reading));
    value.textContent = format(reading,key);
  });
  alignHourlyLines(rows);
  if (!valid.length) return '此时段暂无数据';
  if (minimum === maximum) return format(maximum,key);
  return `${format(minimum,key).split(' ')[0]} – ${format(maximum,key)}`;
}

function metricPicker(metrics,name,caption='指标') {
  return `<div class="metric-control">${caption ? `<span>${caption}</span>` : ''}<details class="metric-picker">
    <summary aria-label="${name}"></summary>
    <div class="metric-options" role="group" aria-label="${name}">${Object.entries(metrics).map(([key,metric])=>
      `<button type="button" data-value="${key}">${Array.isArray(metric) ? metric[0] : metric}</button>`).join('')}</div>
  </details></div>`;
}

function bindMetricPicker(panel,initial,onChange) {
  const picker=panel.querySelector('.metric-picker');
  const summary=picker.querySelector('summary');
  const menu=picker.querySelector('.metric-options');
  const name=summary.getAttribute('aria-label');
  function sync(value) {
    for (const button of menu.children) {
      const active=button.dataset.value===value;
      button.setAttribute('aria-pressed',String(active));
      if (active) {
        summary.textContent=button.textContent;
        summary.setAttribute('aria-label',name+'，'+button.textContent);
      }
    }
  }
  function close() {
    picker.open=false;
    summary.focus({preventScroll:true});
  }
  menu.onclick=event=>{
    const button=event.target.closest('button');
    if (!button) return;
    sync(button.dataset.value);
    close();
    onChange(button.dataset.value);
  };
  picker.ontoggle=()=>{
    if (!picker.open) return;
    const rect=summary.getBoundingClientRect();
    const below=window.innerHeight-rect.bottom;
    const above=rect.top;
    // Keep today's forecast visible when the weekly menu fits above its button.
    const needed=menu.scrollHeight+18;
    const up=(picker.closest('.week-metric') && above>=needed) || (below<needed && above>below);
    menu.classList.toggle('above',up);
    menu.style.maxHeight=Math.max(80,(up ? above : below)-16)+'px';
    const current=menu.querySelector('[aria-pressed=true]');
    menu.scrollTop=Math.max(0,current.offsetTop-(menu.clientHeight-current.offsetHeight)/2);
  };
  picker.onkeydown=event=>{
    if (event.key==='Escape' && picker.open) {
      event.stopPropagation();
      close();
    }
  };
  sync(initial);
  return sync;
}

function renderHourlyTimeline(panel, h, now, lineObserver, view) {
  const {metrics,format,valueAt} = hourMetrics(h);
  const ids = h.time.map((_,i) => i).slice(now,now+72);
  if (!ids.length) return;
  const available = [...new Set([24,48,72].map(count => Math.min(count,ids.length)))];
  let metric = view?.hourMetric || 'temperature_2m';
  let count = available.includes(view?.count) ? view.count : available[0];
  panel.innerHTML = `<div class="hourly-timeline-controls">
    <div class="hourly-timeline-ranges" role="group" aria-label="逐小时预报范围">${available.map(size =>
      `<button type="button" data-count="${size}" aria-pressed="${size===count}">${size} 小时</button>`).join('')}</div>
    ${metricPicker(metrics,'未来逐小时指标')}
    </div><p class="hourly-timeline-scale"></p><div class="hourly-timeline-rows"></div>`;
  const rows = panel.querySelector('.hourly-timeline-rows');
  const scale = panel.querySelector('.hourly-timeline-scale');
  const container = panel.closest('details');
  let slots = null;
  function summarize(values) {
    const valid = values.slice(0, count).filter(Number.isFinite);
    if (!valid.length) return '此时段暂无数据';
    const minimum = Math.min(...valid), maximum = Math.max(...valid);
    if (minimum === maximum) return format(maximum, metric);
    return `${format(minimum, metric).split(' ')[0]} – ${format(maximum, metric)}`;
  }
  function ensureRows() {
    if (slots) return;
    rows.innerHTML = hourlyRows(h,ids,now);
    lineObserver.observe(rows);
    slots = [...rows.children];
  }
  function update() {
    const values = ids.map(i => valueAt(i,metric));
    if (container && !container.open && !slots) {
      scale.textContent = summarize(values);
      return;
    }
    ensureRows();
    slots.forEach((slot,index) => {slot.hidden = index >= count;});
    scale.textContent = updateHourlyValues(rows,values,metric,format,count);
  }
  if (container) {
    container.addEventListener('toggle', () => {
      if (container.open) update();
    });
  }
  bindMetricPicker(panel,metric,value=>{metric=value;update();});
  panel.querySelectorAll('[data-count]').forEach(button => button.onclick = () => {
    count = Number(button.dataset.count);
    panel.querySelectorAll('[data-count]').forEach(option => option.setAttribute('aria-pressed',String(option===button)));
    update();
  });
  update();
  if (view?.hourScroll) rows.scrollTop = view.hourScroll;
  return () => { if (isWindMetric(metric)) update(); };
}

function twilightBand(score) {
  if (!Number.isFinite(score)) return null;
  const pct = Math.round(score * 100);
  if (pct >= 72) return { pct, grade: '极佳', color: '#ffae8c' };
  if (pct >= 52) return { pct, grade: '较佳', color: '#ffcb8e' };
  if (pct >= 32) return { pct, grade: '一般', color: '#d7c8b8' };
  return { pct, grade: '偏弱', color: '#9ab4cc' };
}

function dailyTwilightSummary(h, daily, index) {
  if (!h || !daily?.time?.[index]) return [];
  const items = [];
  for (const {kind:key, time} of solarEvents(daily)) {
    if (!time.startsWith(daily.time[index])) continue;
    const label = key === 'sunrise' ? '朝霞' : '晚霞';
    const score = twilightQuality(h, time);
    const band = twilightBand(score);
    if (!band) continue;
    items.push({ key, label, clock: time.slice(11, 16), ...band });
  }
  return items;
}

// Balanced daily weather_code aggregation from 24h hourly data:
// 1) High-impact weather (thunderstorm, freezing precip, moderate/heavy rain, significant snow) always surfaces.
// 2) Light precipitation requires a meaningful daily threshold (sum >= 0.5mm, max >= 0.4mm/h, or >= 3 wet hours)
//    so a single 0.1mm overnight drizzle hour does not label a mostly clear day as drizzle.
// 3) Otherwise, daytime dominant sky condition (daytime fog >= 2h, else daytime mean cloud cover).
function aggregateDailyWeatherCode(h, daily, index) {
  const fallback = daily?.weather_code?.[index];
  const day = daily?.time?.[index];
  if (!h?.time?.length || !day) return fallback;
  const ids = [];
  for (let i = 0; i < h.time.length; i++) {
    if (h.time[i]?.startsWith(day)) ids.push(i);
  }
  if (ids.length < 6) return fallback;

  const isFreezing = c => c === 56 || c === 57 || c === 66 || c === 67;
  const isHeavyRain = c => c === 63 || c === 65 || c === 81 || c === 82;
  const isSnowCode = c => (c >= 71 && c <= 77) || c === 85 || c === 86;
  const isLiquidPrecipCode = c => (c >= 51 && c <= 55) || c === 61 || c === 80 || isHeavyRain(c);

  let thunderCode = null;
  let freezingCode = null;
  let heavyRainCode = null;
  let snowSum = 0, snowHours = 0, maxSnowHour = -1, snowCode = null;
  let precipSum = 0, maxHourlyPrecip = 0, wetHours = 0;
  let peakWetPrecip = -1, peakWetCode = null;

  for (const i of ids) {
    const code = h.weather_code?.[i];
    const precip = Number.isFinite(h.precipitation?.[i]) ? Math.max(0, h.precipitation[i]) : 0;
    const snow = Number.isFinite(h.snowfall?.[i]) ? Math.max(0, h.snowfall[i]) : 0;

    if (Number.isFinite(code)) {
      if (code >= 95) thunderCode = thunderCode === null ? code : Math.max(thunderCode, code);
      if (isFreezing(code)) freezingCode = freezingCode === null ? code : Math.max(freezingCode, code);
      if (isHeavyRain(code) || (isLiquidPrecipCode(code) && precip >= 2.5)) {
        const candidate = isHeavyRain(code) ? code : 63;
        heavyRainCode = heavyRainCode === null ? candidate : Math.max(heavyRainCode, candidate);
      }
      if (isSnowCode(code)) {
        snowSum += snow;
        snowHours += 1;
        if (snow > maxSnowHour || (snow === maxSnowHour && (snowCode === null || code > snowCode))) {
          maxSnowHour = snow;
          snowCode = code;
        }
      }
      if (isLiquidPrecipCode(code) && precip > 0) {
        precipSum += precip;
        if (precip > maxHourlyPrecip) maxHourlyPrecip = precip;
        if (precip >= 0.1) wetHours += 1;
        if (precip > peakWetPrecip || (precip === peakWetPrecip && (peakWetCode === null || code > peakWetCode))) {
          peakWetPrecip = precip;
          peakWetCode = code;
        }
      }
    }
  }

  // Layer 1: high-impact weather
  if (thunderCode !== null) return thunderCode;
  if (freezingCode !== null) return freezingCode;
  if (heavyRainCode !== null) return heavyRainCode;
  if (snowCode !== null && (snowSum >= 0.2 || snowHours >= 2)) return snowCode;

  // Layer 2: meaningful light/moderate precipitation (balanced thresholds)
  if (peakWetCode !== null && (precipSum >= 0.5 || maxHourlyPrecip >= 0.4 || wetHours >= 3)) {
    return peakWetCode;
  }

  // Layer 3: daytime dominant sky condition
  let daytime = ids.filter(i => h.is_day?.[i] === 1);
  if (!daytime.length && !daily.polar?.[index]) {
    daytime = ids.filter(i => {
      const hh = Number(h.time[i].slice(11, 13));
      return hh >= 7 && hh < 19;
    });
  }
  const skyIds = daytime.length ? daytime : ids;

  let fogHours = 0, fogCode = null;
  let cloudSum = 0, cloudCount = 0;
  for (const i of skyIds) {
    const code = h.weather_code?.[i];
    if (code === 45 || code === 48) {
      fogHours += 1;
      fogCode = fogCode === null ? code : Math.max(fogCode, code);
    }
    const cloud = h.cloud_cover?.[i];
    if (Number.isFinite(cloud)) {
      cloudSum += cloud;
      cloudCount += 1;
    }
  }
  if (fogHours >= 2) return fogCode;
  if (cloudCount > 0) {
    const avgCloud = cloudSum / cloudCount;
    return avgCloud < 25 ? 0 : avgCloud <= 75 ? 2 : 3;
  }
  return fallback;
}

function weekCurrentValue(forecast,key) {
  // Hourly rain and snow cannot be compared to a daily accumulation.
  if (!forecast.current?.time || key==='rain' || key==='snowfall') return null;
  const {current,hourly}=forecast;
  let value=current[key];
  if (!Number.isFinite(value)) {
    const i=hourly.time.findIndex(t=>t.slice(0,13)===current.time.slice(0,13));
    if (i<0) return null;
    value=hourly[key]?.[key==='precipitation_probability' ? i+1 : i];
  }
  if (!Number.isFinite(value)) return null;
  return isWindMetric(key) ? value*windFactor() : value;
}

function renderWeekList(list, forecast, today, lineObserver, onJump, view) {
  const h = forecast.hourly, daily = forecast.daily;
  const {metrics,format,valueAt} = hourMetrics(h);
  const storageKey = 'weather-week-metric';
  let initial = 'temperature_2m';
  try {
    const saved = localStorage.getItem(storageKey);
    if (Object.hasOwn(metrics,saved)) initial = saved;
  } catch {}
  if (view?.weekMetric && Object.hasOwn(metrics,view.weekMetric)) initial = view.weekMetric;
  const days = daily.time.flatMap((day,i) => day < today ? [] : [{day,i}]);
  list.innerHTML = `<div class="hourly-timeline-controls week-metric">${metricPicker(metrics,'未来七天指标')}</div>` +
    days.map(({day,i}) => {
      const dayCode = aggregateDailyWeatherCode(h, daily, i);
      const [, condition] = weather(dayCode);
      const polar = daily.polar?.[i];
      const icon = weatherGlyph(dayCode,polar !== '极夜','week-'+i);
      const weekday = shortWeekday(day);
      const weekend = weekday === '六' || weekday === '日';
      const twilights = dailyTwilightSummary(h, daily, i);
      const twilightBar = polar
        ? `<div class="week-twilight">${polar} · 太阳全天在地平线${polar === '极昼' ? '上' : '下'}方</div>`
        : twilights.length
        ? `<div class="week-twilight">${twilights.map(item =>
            `<span class="week-twilight-item" title="${item.label} ${item.clock} · 评分 ${item.pct}/100（${item.grade}）"><small>${item.label}</small><b style="color:${item.color}">${item.pct}</b><em>${item.grade} · ${item.clock}</em></span>`
          ).join('')}</div>`
        : '';
      return `<details class="week-day"${view?.openDays.includes(day) ? ' open' : ''}${day === today ? ' data-today' : ''}><summary><time${weekend ? ' class="weekend-date"' : ''} datetime="${day}">${day === today ? '今天' : '周' + weekday} <small>${day.slice(5).replace('-','/')}</small></time><span class="week-condition">${icon} ${condition}</span><b class="week-value"></b></summary>
        ${twilightBar}<div class="week-hours"></div><button type="button" class="quiet week-jump">在主图查看</button></details>`;
    }).join('');
  let key=initial;
  const sections = [...list.querySelectorAll('.week-day')];
  const dayHours = days.map(({day}) => h.time.flatMap((time,j) => time.startsWith(day) ? [j] : []));
  function showMetric() {
    const current=weekCurrentValue(forecast,key);
    const temperature = key === 'temperature_2m' || key === 'apparent_temperature';
    const range = temperature || key === 'relative_humidity_2m' || key === 'pressure_msl';
    const humidity = key === 'relative_humidity_2m';
    const probability = key === 'precipitation_probability';
    const readings = dayHours.map(ids => ids.map(j => valueAt(j,key)));
    const domain = readings.flat();
    const summaries = readings.map((values,index) => {
      const valid = values.filter(Number.isFinite);
      const i = days[index].i;
      if (key === 'temperature_2m') {
        const low = daily.temperature_2m_min[i], high = daily.temperature_2m_max[i];
        if (Number.isFinite(low) && Number.isFinite(high)) return {low,high};
      }
      // An hourly gust at midnight belongs to the preceding hour.
      // Use the provider's local-day maximum instead of shifting the boundary.
      if (key === 'wind_gusts_10m' && Number.isFinite(daily.wind_gusts_10m_max?.[i])) {
        return {low:0, high:daily.wind_gusts_10m_max[i] * windFactor()};
      }
      if (!valid.length) return null;
      if (key === 'rain' || key === 'snowfall') {
        if (valid.length !== values.length) return null;
        return {low:0,high:valid.reduce((sum,value) => sum+value,0)};
      }
      return {low:range ? Math.min(...valid) : 0,high:Math.max(...valid)};
    });
    const available = summaries.filter(Boolean);
    const dataMin = available.length ? Math.min(...available.map(item => item.low)) : 0;
    const dataMax = available.length ? Math.max(dataMin,...available.map(item => item.high)) : dataMin;
    const openRange = range && !humidity;
    const pad = openRange ? (dataMax - dataMin) * (8 / 84) : 0;
    const minimum = probability || !available.length ? 0 : humidity ? dataMin * .9 : dataMin - pad;
    const maximum = probability ? 100 : humidity ? dataMax * .9 + 10 : key === 'uv_index' ? 11 : dataMax + pad;
    const percent = value => maximum === minimum ? (range ? 50 : 0) : Math.max(0,Math.min(100,(value-minimum)*100/(maximum-minimum)));
    sections.forEach((section,index) => {
      const ids = dayHours[index], values = readings[index];
      const badge = section.querySelector('.week-value');
      const item = summaries[index];
      let textEl = badge.querySelector('.week-value-text');
      let track = badge.querySelector('.week-track');
      let dot = badge.querySelector('.week-current');
      if (!textEl) {
        badge.textContent = '';
        textEl = document.createElement('span');
        textEl.className = 'week-value-text';
        track = document.createElement('span');
        track.className = 'week-track';
        badge.append(textEl, track);
      }
      badge.classList.toggle('week-range',Boolean(item));
      if (item) {
        const {low,high} = item;
        const first = key === 'pressure_msl' ? low.toFixed(0) : format(low,key);
        const nextText = range ? first+'–'+format(high,key) : format(high,key);
        if (textEl.textContent && textEl.textContent !== nextText) {
          textEl.classList.remove('is-switching');
          void textEl.offsetWidth;
          textEl.classList.add('is-switching');
        }
        textEl.textContent = nextText;
        badge.style.setProperty('--low',percent(low)+'%');
        badge.style.setProperty('--high',percent(high)+'%');
        badge.style.setProperty('--min-fill',range || high > 0 ? '3px' : '0px');
        badge.style.setProperty('--week-color',metricColor(key,high));
        if (temperature) badge.style.setProperty('--week-gradient',temperatureGradient(low,high));
        badge.dataset.metric = temperature ? 'temperature' : key;
        track.hidden = false;
        if (days[index].day===today && Number.isFinite(current)) {
          if (!dot) {
            dot=document.createElement('i');
            dot.className='week-current';
            badge.append(dot);
          }
          const value=Math.max(low,Math.min(high,current));
          badge.style.setProperty('--current-position',percent(value)+'%');
          dot.style.backgroundColor=metricColor(key,value);
          dot.title='当前'+metrics[key][0]+' '+format(current,key);
          dot.setAttribute('role','img');
          dot.setAttribute('aria-label',dot.title);
          dot.hidden = false;
        } else if (dot) {
          dot.hidden = true;
        }
      } else {
        textEl.textContent = '—';
        track.hidden = true;
        if (dot) dot.hidden = true;
      }
      if (!section.open) return;
      const rows = section.querySelector('.week-hours');
      if (!rows.hasChildNodes()) {
        rows.innerHTML = hourlyRows(h,ids);
        lineObserver.observe(rows);
      }
      updateHourlyValues(rows,values,key,format,values.length,domain);
    });
  }
  sections.forEach((section,index) => {
    section.addEventListener('toggle', () => { if (section.open) showMetric(); });
    section.querySelector('button').onclick = () => onJump(days[index].day);
  });
  bindMetricPicker(list,initial,value=>{
    key=value;
    try { localStorage.setItem(storageKey,key); } catch {}
    showMetric();
  });
  showMetric();
  return {
    refreshWind() {
      if (isWindMetric(key)) showMetric();
    }
  };
}

function chartTextScale(container) {
  const svg = container._svg || container.querySelector('svg');
  if (!svg || !svg.clientHeight || !svg.clientWidth) return 1;
  const viewBox = svg.viewBox.baseVal;
  return (svg.clientWidth / viewBox.width) / (svg.clientHeight / viewBox.height);
}

// Distances use horizontal SVG units after the chart's aspect correction.
function moonMarkerShift(x,dy,sunRadius,moonRadius,left,right,mini) {
  if (x<left || x>right) return 0;
  const gap=sunRadius+moonRadius+(mini?1.5:3);
  if (Math.abs(dy)>=gap) return 0;
  const dx=Math.sqrt(gap*gap-dy*dy);
  return x+dx+moonRadius+1>right ? -dx : dx;
}

const moonYScale=scale=>Math.min(scale,1.24);

// Both anchors stay on "now". Only the phase moves sideways, at its actual altitude.
function fitMoonMarker(container,mini=false,cachedScale=null,cachedLeft=null,cachedWidth=null) {
  let refs = container._moonMarker;
  if (!refs) {
    const leader=container.querySelector('[data-moon-leader]');
    const sun=leader ? container.querySelector('[data-solar-now]') : null;
    const moon=leader ? container.querySelector('[data-lunar-now]') : null;
    const offset=moon?.querySelector('[data-moon-offset]');
    if (!leader || !sun || !offset) {
      container._moonMarker = { none: true };
      return;
    }
    const {e:x,f:y}=moon.transform.baseVal.getItem(0).matrix;
    const sunY=sun.transform.baseVal.getItem(0).matrix.f;
    const sunRadius=sun.querySelector('[data-sun-core]').r.baseVal.value;
    refs = container._moonMarker = { leader, offset, x, y, sunY, sunRadius, baseRadius: Number(offset.dataset.radius), lastShift: null };
  }
  if (refs.none) return;
  const scale = cachedScale ?? chartTextScale(container);
  const moonRadius = refs.baseRadius * moonYScale(scale) / scale;
  const left = cachedLeft ?? container.scrollLeft;
  const right = left + (cachedWidth ?? container.clientWidth);
  const shift = moonMarkerShift(refs.x,(refs.sunY-refs.y)/scale,refs.sunRadius,moonRadius,left,right,mini);
  if (refs.lastShift === shift) return;
  refs.lastShift = shift;
  refs.offset.setAttribute('transform',`translate(${shift} 0)`);
  refs.leader.setAttribute('x1',refs.x);
  refs.leader.setAttribute('x2',refs.x+shift);
  refs.leader.setAttribute('y1',refs.y);
  refs.leader.setAttribute('y2',refs.y);
}

// Keep celestial clocks in their own bounded lanes. Never chase the Sun
// upward beyond the SVG: when no safe baseline exists, omit this clock only.
function celestialClockPlacement(kind, y, box, scale, x, sun) {
  const top = kind === 'solar' ? 2 : horizonY + 5;
  const bottom = kind === 'solar' ? horizonY - 3 : horizonY + 35;
  const ascent = (box.y - y) * scale;
  const descent = ascent + box.height * scale;
  const lo = top - ascent, hi = bottom - descent;
  if (lo > hi) return {shift: 0, hidden: true};
  const clamp = baseline => Math.max(lo, Math.min(hi, baseline));
  const preferred = clamp(y);
  const left = box.x, right = box.x + box.width;
  const dx = sun ? Math.max(left - sun.x, 0, sun.x - right) : Infinity;
  const radius = sun ? sun.radius + 2 : 0;
  if (dx >= radius) return {shift: preferred - y, hidden: false};
  const clearance = Math.sqrt(radius * radius - dx * dx) * scale;
  const lowEdge = sun.y - clearance, highEdge = sun.y + clearance;
  const candidates = [preferred, lowEdge - descent, highEdge - ascent]
    .filter(baseline => baseline >= lo && baseline <= hi)
    .filter(baseline => baseline + descent <= lowEdge || baseline + ascent >= highEdge)
    .sort((a,b) => Math.abs(a - y) - Math.abs(b - y));
  return candidates.length ? {shift: candidates[0] - y, hidden: false} :
    {shift: preferred - y, hidden: true};
}

function fitChartOverlays(container) {
  const scale = chartTextScale(container);
  const sunNode=container.querySelector('[data-solar-now]');
  const sunMatrix=sunNode?.transform?.baseVal.getItem(0).matrix;
  const sunRadius=sunNode?.querySelector('[data-sun-core]')?.r?.baseVal.value ?? 5.8;
  const sun=sunMatrix ? {x:sunMatrix.e,y:sunMatrix.f,radius:sunRadius} : null;
  // Undo nonuniform viewBox scaling around the moon's center without moving its time.
  const yScale = moonYScale(scale);
  for (const moon of container.querySelectorAll('[data-moon-disc]')) {
    moon.setAttribute('transform',`translate(10 10) scale(${yScale/scale} ${yScale}) translate(-10 -10)`);
  }
  for (const dot of container.querySelectorAll('[data-now-dot], [data-now-anchor]')) {
    dot.setAttribute('transform',`scale(1 ${scale})`);
  }
  // Keep exact event times; alter only the baseline inside fixed lanes.
  for (const label of container.querySelectorAll('svg text:not([data-thermal-label])')) {
    const y = Number(label.getAttribute('y'));
    let shift=0;
    const kind = label.getAttribute('data-celestial-time');
    if (kind) {
      const box=label._clockBox || (label._clockBox=label.getBBox());
      const placement=celestialClockPlacement(kind,y,box,scale,Number(label.getAttribute('x')),sun);
      shift=placement.shift;
      label.dataset.clockOccluded=placement.hidden ? '1' : '0';
      label.setAttribute('visibility',placement.hidden ? 'hidden' : 'visible');
    }
    label.setAttribute('transform',`translate(0 ${y*(1-scale)+shift}) scale(1 ${scale})`);
  }
}

function fitTemperatureLabels(container,{curveBands,labelTop,labelBottom},left=container.scrollLeft,cachedScale=null,cachedWidth=null) {
  const right = left + (cachedWidth ?? container.clientWidth);
  const labels = container._thermalLabels || [...container.querySelectorAll('[data-thermal-label]')];
  const scale = cachedScale ?? chartTextScale(container);
  const visible = [];
  for (const label of labels) {
    const rawX = Number(label.getAttribute('x'));
    if (Number.isFinite(rawX) && (rawX < left - 36 || rawX > right + 36)) {
      if (label._vis !== 'hidden') {
        label.setAttribute('visibility', 'hidden');
        label._vis = 'hidden';
      }
      continue;
    }
    const box = label._bbox || (label._bbox = label.getBBox());
    if (box.x + box.width < left - 24 || box.x > right + 24) {
      if (label._vis !== 'hidden') {
        label.setAttribute('visibility', 'hidden');
        label._vis = 'hidden';
      }
      continue;
    }
    const baseline = Number(label.getAttribute('y'));
    visible.push({label, x:box.x, dx:0, width:box.width, y:baseline+(box.y-baseline)*scale, height:box.height*scale, baseline});
  }
  const occupied = [];
  // Air temperature is emitted first, so apparent temperature yields to it.
  for (const item of visible) {
    const {label, baseline} = item;
    const direction = Math.sign(Number(label.dataset.thermalLabel));
    // Look for a nearby clear spot on either side of a steep section.
    const primary=label.dataset.series!=='feels';
    const anchor=baseline-Number(label.dataset.thermalLabel);
    let best=null;
    for (const dx of [0,-5,5,-10,10,-16,16,-22,22]) {
      const x=item.x+dx;
      if (best && best.cost<=Math.abs(dx)*1.5) continue;
      const blocked=curveBands(x-3,x+item.width+3);
      for (const other of occupied) {
        if (x<=other.right+3 && x+item.width>=other.left-3) {
          blocked.push({top:other.top-3,bottom:other.bottom+3});
        }
      }
      // The nearest free position is either the preferred baseline or a band edge.
      const candidates=[item.y,labelTop,labelBottom-item.height];
      for (const band of blocked) candidates.push(band.top-item.height,band.bottom);
      for (const top of candidates) {
        const bottom=top+item.height, dy=top-item.y;
        if (top<labelTop || bottom>labelBottom || Math.abs(dy)>(primary ? 44 : 26)) continue;
        const reverse=direction<0 ? bottom>anchor : top<anchor;
        // Keep apparent-temperature labels strictly on their own side of the
        // anchor curve so they never jump across the air-temperature curve.
        if (!primary && reverse) continue;
        let cost=Math.abs(dy)+Math.abs(dx)*1.5+(reverse ? 120 : 0);
        if (best && cost>=best.cost) continue;
        // Keep the air reading close to its peak or trough. Where secondary
        // curves crowd it, give the number a halo instead of losing the label.
        let halo=false, collision=false;
        for (const band of blocked) {
          if (top>=band.bottom || bottom<=band.top+.001) continue;
          if (!primary || !band.secondary) { collision=true; break; }
          halo=true;
        }
        if (collision) continue;
        if (halo) cost+=14;
        if (!best || cost<best.cost) best={x,dx,dy,top,bottom,cost,halo};
      }
    }
    const nextVis = best ? 'visible' : 'hidden';
    if (label._vis !== nextVis) {
      label.setAttribute('visibility', nextVis);
      label._vis = nextVis;
    }
    if (!best) continue;
    label.setAttribute('stroke-width',best.halo ? 3.6 : 1.6);
    label.setAttribute('transform',`translate(${item.dx+best.dx} ${best.dy+baseline*(1-scale)}) scale(1 ${scale})`);
    occupied.push({left:best.x,right:best.x+item.width,top:best.top,bottom:best.bottom});
  }
}

function centerDate(label) {
  const start = Number(label.dataset.start);
  const span = Number(label.dataset.span);
  const width = Number(label.dataset.fullWidth);
  const rect = label.previousElementSibling;
  const center = start + span / 2;
  const half = width / 2;
  label.setAttribute('visibility','visible');
  rect.setAttribute('visibility','visible');
  label.setAttribute('x',center);
  rect.setAttribute('x',center-half);
}

function fitDateLabels(container) {
  const labels = [...container.querySelectorAll('[data-date-label]')];
  const widths = labels.map(label => label.getComputedTextLength());
  labels.forEach((label,i) => {
    const span = Number(label.dataset.span);
    const padding = span<40 ? 4 : span<56 ? 6 : 10;
    label.dataset.fullWidth = String(Math.ceil(widths[i])+padding);
    label.previousElementSibling.setAttribute('width',label.dataset.fullWidth);
    centerDate(label);
  });
}

// The card stays outside the plot. Only constrain its height when neither side fits.
function hourCardPlacement(chart, height, top, bottom) {
  const gap = 8;
  const above = Math.floor(chart.top - top - gap);
  const below = Math.floor(bottom - chart.bottom - gap);
  const useTop = above >= height || (below < height && above > below);
  return {side:useTop ? 'above' : 'below', available:Math.max(0,useTop ? above : below), gap};
}

function renderComposite(forecast,location=forecast,view=null){
  const root=document.getElementById('composite'),h=forecast.hourly,n=h.time.length;
  const layers = new Set(Object.keys(chartLayers).filter(key => key !== 'gust'));
  try {
    const saved = JSON.parse(localStorage.getItem('weather-chart-layers'));
    const legacy = Array.isArray(saved);
    const selected = legacy ? [...saved,'daylight','celestialTimes'] : Array.isArray(saved?.selected) ? [...saved.selected] : null;
    if (selected?.includes('gust')) layers.add('gust');
    if (Array.isArray(selected)) {
      if (!saved.version && selected.includes('sunshine')) selected.push('moon');
      if ((saved?.version || 0) < 3 && selected.includes('daylight')) selected.push('celestialTimes');
      for (const key of layers) if (!selected.includes(key)) layers.delete(key);
    }
  } catch {}
  if (view) {
    layers.clear();
    for (const key of view.layers) layers.add(key);
  }
  const layerPresets = {
    minimal: ['temperature', 'precipitation', 'clouds', 'daylight', 'celestialTimes'],
    rain: ['temperature', 'precipitation', 'clouds', 'wind', 'humidity', 'daylight', 'celestialTimes'],
    all: Object.keys(chartLayers),
  };
  const layerOptions = `<div class="layer-presets" role="group" aria-label="快捷图层预设">
    <button type="button" data-layer-preset="minimal">精简</button>
    <button type="button" data-layer-preset="rain">降水</button>
    <button type="button" data-layer-preset="all">全部</button>
  </div><div class="layer-checklist">${Object.entries(chartLayers).map(([key, label]) =>
    `<label><input type="checkbox" value="${key}" ${layers.has(key) ? 'checked' : ''}><span data-layer-key="${key}">${layerLegendMark(key)}<em>${label}</em></span></label>`
  ).join('')}</div>`;
  root.innerHTML=`<div class="composite-heading"><div class="trend-title"><h2>天气趋势</h2></div><div class="composite-tools" role="group" aria-label="综合图时间范围">${[24,72,168].map(v=>`<button type="button" data-hours="${v}" aria-pressed="${v===72}">${v/24} 天</button>`).join('')}<button type="button" data-now>今天</button><button type="button" data-zoom="in" aria-label="放大时间轴">＋</button><button type="button" data-zoom="out" aria-label="缩小时间轴">−</button></div></div><div class="range-tools"><div class="composite-readout" aria-live="polite"></div><details class="composite-layer-picker"><summary aria-label="选择图层" title="选择图层">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
        <path d="m2 8 10-5 10 5-10 5z" fill="currentColor" fill-opacity=".14"/>
        <path d="m2 12 10 5 10-5M2 16l10 5 10-5"/>
      </svg>
      <span>图层</span>
    </summary><div class="composite-layer-options">${layerOptions}</div></details></div><div class="composite-scroll"></div><div class="composite-mini" aria-label="拖动选区浏览全部日期"><div class="composite-window"><button type="button" data-edge="left" aria-label="调整开始时间"></button><button type="button" data-edge="right" aria-label="调整结束时间"></button></div></div><div class="day-actions"><details><summary><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="13" rx="3"/><path d="M3 8h14M7 2v4m6-4v4"/></svg>未来七天</summary><div class="day-list"></div></details><details><summary><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 5v5l3 2"/></svg>未来逐小时</summary><div class="hourly-timeline"></div></details></div>`;
  const scroll=root.querySelector('.composite-scroll'),mini=root.querySelector('.composite-mini'),windowBox=root.querySelector('.composite-window');let span=Math.min(72,n),position=0,drag=null;
  const lineTools=document.createElement('div');
  lineTools.className='curve-legend';
  lineTools.setAttribute('role','group');
  lineTools.setAttribute('aria-label','突出显示曲线，再点恢复');
  scroll.before(lineTools);
  let focusedLine=view?.focusedLine || '';
  const lineNames={temperature:'气温',feels:'体感',wind:'风速',gust:'阵风',humidity:'湿度',pressure:'气压'};
  function focusLine(key) {
    focusedLine=key;
    for (const button of lineTools.children) button.setAttribute('aria-pressed',String(button.dataset.focus===key));
    for (const node of scroll.querySelectorAll('[data-line],[data-series]')) {
      const match=(node.dataset.line || node.dataset.series)===key;
      node.classList.toggle('line-muted',!!key && !match);
      node.classList.toggle('line-focus',match);
    }
  }
  function updateLineTools() {
    const keys=comparison.series ? [] : Object.keys(lineNames).filter(key=>layers.has(key));
    lineTools.hidden=keys.length<2;
    if (lineTools.dataset.keys!==keys.join()) {
      lineTools.dataset.keys=keys.join();
      lineTools.innerHTML=keys.map(key=>`<button type="button" data-focus="${key}" title="突出显示${lineNames[key]}，再点恢复"><i></i>${lineNames[key]}</button>`).join('');
    }
    focusLine(keys.includes(focusedLine) ? focusedLine : '');
  }
  lineTools.onclick=e=>{
    const key=e.target.closest('button')?.dataset.focus;
    if (key) focusLine(focusedLine===key ? '' : key);
  };
  const now=Math.max(0,h.time.findIndex(t=>t.slice(0,13)===forecast.current.time.slice(0,13)));
  const precipHours = precipitationHours(h, now);
  root.querySelector('.range-tools').insertAdjacentHTML('beforebegin',
    rainOutlook(h, now, precipHours.slice(0, 6)) || upcomingWeather(h, now));
  const brief = root.querySelector('.forecast-brief');
  const comparison = mountForecastTools(root,forecast,location,now,()=>{
    updateBrief();
    refreshChart();
    touchInstructions = comparison.series ? '点来源名单独查看 · 再点恢复 · 双指缩放' : '轻点查看小时天气 · 双指缩放';
    if (!detailsOpen) touchHint.textContent = touchInstructions;
    if (detailsOpen && selectedHour!==null) {
      hourCard.dataset.hour='';
      showHour(selectedHour);
    }
  });
  const updateBrief = () => {
    brief.textContent = weatherBrief(h, now, forecast.current, precipHours);
    if (comparison.brief) {
      brief.textContent = brief.textContent.replace('预计无降水。','') + comparison.brief;
    }
  };
  updateBrief();
  const daily = forecast.daily;
  const angles = celestialAngles(h,location.latitude,location.longitude,forecast.utc_offset_seconds ?? 0);
  const clouds=cloudProfile(h);
  const moonPeriods = lunarPeriods(h.time,location.latitude,location.longitude,forecast.utc_offset_seconds ?? 0);
  const celestialCanvas=document.getElementById('celestial-sky');
  const chartTime=()=>{
    const instant=celestialCanvas.astronomy?.now;
    if (!instant) return forecast.current.time;
    const local=new Date(+instant+(forecast.utc_offset_seconds ?? 0)*1000).toISOString().slice(0,16);
    return local>=h.time[0] && local.slice(0,13)<=h.time.at(-1).slice(0,13) ? local : forecast.current.time;
  };
  const today = forecast.current.time.slice(0,10);
  root._hourlyLineObserver?.disconnect();
  const lineObserver = new ResizeObserver(entries => entries.forEach(({target}) => alignHourlyLines(target)));
  root._hourlyLineObserver = lineObserver;
  const weekPanel = root.querySelector('.day-list');
  const hourlyPanel = root.querySelector('.hourly-timeline');
  const weekDetails = weekPanel.closest('details');
  const hourlyDetails = hourlyPanel.closest('details');
  let weekList = null, refreshHourlyWind = null;
  function ensureWeekList() {
    if (weekList) return;
    weekList = renderWeekList(weekPanel, forecast, today, lineObserver, day => {
      const start = h.time.findIndex(time => time.startsWith(day));
      if (start >= 0) setWindow(start, Math.min(n, start + 24));
      root.scrollIntoView({block:'start'});
    }, view);
  }
  function ensureHourlyTimeline() {
    if (refreshHourlyWind) return;
    refreshHourlyWind = renderHourlyTimeline(hourlyPanel, h, now, lineObserver, view);
  }
  if (view?.weekOpen) weekDetails.open = true;
  if (view?.hourOpen) hourlyDetails.open = true;
  if (weekDetails) {
    weekDetails.addEventListener('toggle', () => { if (weekDetails.open) ensureWeekList(); });
    if (weekDetails.open) ensureWeekList();
  } else ensureWeekList();
  if (hourlyDetails) {
    hourlyDetails.addEventListener('toggle', () => { if (hourlyDetails.open) ensureHourlyTimeline(); });
    if (hourlyDetails.open) ensureHourlyTimeline();
  } else ensureHourlyTimeline();
  const nowButton = document.getElementById('back-today');
  const nowDirection = document.getElementById('now-direction');
  const markerPosition=()=>.5+(currentHourPosition(h.time,chartTime()) ?? now);
  let currentMarker=markerPosition();
  const todayStart = Math.max(0,h.time.findIndex(time=>time.startsWith(today)));
  let chartFrame = null;
  function syncScrollEdges() {
    if (!chartFrame) return;
    const maxScroll = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
    chartFrame.classList.toggle('can-scroll-left', scroll.scrollLeft > 4);
    chartFrame.classList.toggle('can-scroll-right', maxScroll - scroll.scrollLeft > 4);
  }
  const sync = () => {
    position = scroll.scrollLeft / Math.max(1,scroll.scrollWidth-scroll.clientWidth) * (n-span);
    windowBox.style.left = `${position/n*100}%`;
    windowBox.style.width = `${span/n*100}%`;
    const includesNow = position <= currentMarker && position + span > currentMarker;
    const direction = includesNow || Math.abs(todayStart-position) <= .5 ? '' : position > todayStart ? 'left' : 'right';
    nowButton.hidden = !direction;
    nowButton.title = direction === 'left' ? '向左回到今天' : '向右回到今天';
    nowDirection.textContent = direction === 'left' ? '←' : '→';
    syncScrollEdges();
  };
  const readout = root.querySelector('.composite-readout');
  function updateRangeReadout() {
    const first = Math.round(position);
    const last = Math.min(n-1, first+span-1);
    const next = forecastRange(h.time[first],h.time[last]);
    if (readout.textContent !== next) readout.textContent = next;
  }
  let returning = false, returnTimer;
  function finishReturn() {
    returning = false;
    sync();
    updateRangeReadout();
    drawMain();
  }
  function go(i, smooth=false) {
    const target = Math.max(0,Math.min(n-span,i));
    const left = Math.max(0,Math.min(scroll.scrollWidth-scroll.clientWidth,target/n*scroll.scrollWidth));
    clearTimeout(returnTimer);
    returning = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      Math.abs(scroll.scrollLeft-left) > 1;
    if (returning) {
      scroll.scrollTo({left,behavior:'smooth'});
      returnTimer = setTimeout(finishReturn, 180);
      return;
    }
    scroll.scrollLeft = left;
    fitTimelineEdges();
    sync();
    updateRangeReadout();
  }
  let temperatureFrame = 0, renderedLayout = '', renderedWidth = 0, selectedHour = null;
  let mainChart;
  let cachedTicks = [], cachedDates = [];
  const skyCanvas = document.getElementById('sky');
  // Keep the guide outside the SVG so moving it cannot invalidate the
  // cloud pixels under its previous position on iOS.
  const cursor=document.createElement('div');
  cursor.dataset.hourCursor='';
  cursor.setAttribute('aria-hidden','true');
  cursor.hidden=true;
  const cursorAirDot=document.createElement('span');
  cursorAirDot.className='composite-cursor-dot is-air';
  cursorAirDot.hidden=true;
  const cursorFeelsDot=document.createElement('span');
  cursorFeelsDot.className='composite-cursor-dot is-feels';
  cursorFeelsDot.hidden=true;
  cursor.append(cursorFeelsDot, cursorAirDot);
  const grip = document.createElement('span');
  grip.className = 'preview-grip';
  grip.title = '左右拖动预览天空';
  cursor.append(grip);
  grip.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    grip.setPointerCapture(e.pointerId);
  };
  grip.onpointermove = e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    const rect = scroll.getBoundingClientRect();
    const x = Math.min(rect.width - 1, Math.max(0, e.clientX - rect.left));
    skyTravel.select(Math.floor((x + scroll.scrollLeft) / mainChart.step));
  };
  const zeroBadge = document.createElement('span');
  zeroBadge.className = 'composite-zero-tag';
  zeroBadge.textContent = '0°';
  zeroBadge.setAttribute('aria-hidden', 'true');
  zeroBadge.hidden = true;
  function updateZeroBadge() {
    if (mainChart?.zeroRatio == null) {
      zeroBadge.hidden = true;
      return;
    }
    zeroBadge.hidden = false;
    zeroBadge.style.top = `${(mainChart.zeroRatio * 100).toFixed(2)}%`;
  }
  function paintCursor() {
    const x=selectedHour===null || !mainChart ? -1 : (selectedHour+.5)*mainChart.step-scroll.scrollLeft;
    cursor.hidden=x<0 || x>=scroll.clientWidth;
    if (!cursor.hidden) {
      const bandWidth = Math.max(8, Math.min(34, mainChart.step));
      cursor.style.setProperty('--cursor-band', `${bandWidth}px`);
      cursor.style.transform=`translate3d(${x-.5}px,0,0)`;
      if (typeof cursorAirDot !== 'undefined') {
        const airRatio = mainChart.airRatios?.[selectedHour];
        if (Number.isFinite(airRatio)) {
          cursorAirDot.hidden = false;
          cursorAirDot.style.top = `${(airRatio * 100).toFixed(2)}%`;
          cursorAirDot.style.color = mainChart.comparison ? '#f7d59c' : temperatureColor(h.temperature_2m[selectedHour]);
        } else {
          cursorAirDot.hidden = true;
        }
        const feelsRatio = mainChart.feelsRatios?.[selectedHour];
        if (Number.isFinite(feelsRatio)) {
          cursorFeelsDot.hidden = false;
          cursorFeelsDot.style.top = `${(feelsRatio * 100).toFixed(2)}%`;
          cursorFeelsDot.style.color = mainChart.comparison ? '#b4e4f7' : temperatureColor(h.apparent_temperature?.[selectedHour]);
        } else {
          cursorFeelsDot.hidden = true;
        }
      }
    }
  }
  function fitTimelineEdges(cachedScale=null, cachedLeft=null, cachedWidth=null) {
    paintCursor();
    const left = cachedLeft ?? scroll.scrollLeft;
    const vw = cachedWidth ?? scroll.clientWidth;
    fitMoonMarker(scroll, false, cachedScale, left, vw);
    if (cachedTicks.length) {
      for (const item of cachedTicks) {
        const vis = item.el.dataset.clockOccluded === '1' ? 'hidden' : 'visible';
        if (item.vis !== vis) {
          item.el.setAttribute('visibility', vis);
          item.vis = vis;
        }
      }
    }
  }
  const legendMarks = [
    ['temperature', root.querySelector('[data-mark="temperature"]'), h.temperature_2m],
    ['feels', root.querySelector('[data-mark="feels"]'), h.apparent_temperature],
  ];
  function updateLegendGradients(start, end) {
    for (const [key, mark, series] of legendMarks) {
      if (!mark) continue;
      let min = Infinity, max = -Infinity;
      const limit = Math.min(end, series?.length || 0);
      for (let i = start; i < limit; i++) {
        const v = series[i];
        if (Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      if (min > max) {
        mark.style.background = '#8295a6';
        continue;
      }
      mark.style.background = temperatureGradient(min,max);
      lineTools.style.setProperty('--'+key, mark.style.background);
    }
  }
  function cacheMainNodes() {
    scroll._svg = scroll.querySelector('svg');
    scroll._moonMarker = null;
    cachedTicks = [...scroll.querySelectorAll('[data-time-tick]')].map(el => ({
      el,
      x: Number(el.getAttribute('x')),
      inset: el.textContent.length === 2 ? 9 : el.hasAttribute('data-celestial-time') ? 15 : 17,
      vis: '',
    }));
    cachedDates = [...scroll.querySelectorAll('[data-date-label]')];
    scroll._thermalLabels = [...scroll.querySelectorAll('[data-thermal-label]')];
  }
  function drawMain() {
    const viewport = scroll.clientWidth || root.clientWidth || 700;
    const width = Math.max(viewport, viewport * n / span);
    const start = Math.max(0, Math.floor(position));
    const end = Math.min(n, Math.ceil(position + span));
    const layoutKey = [span, width, scroll.clientHeight].join('/');
    const left = Math.min(n-span,Math.max(0,position))*width/n;
    if (layoutKey === renderedLayout && mainChart) {
      const scale = chartTextScale(scroll);
      const scrollLeft = scroll.scrollLeft;
      updateLegendGradients(start, end);
      fitTimelineEdges(scale, scrollLeft, viewport);
      fitTemperatureLabels(scroll, mainChart, left, scale, viewport);
      syncScrollEdges();
      return;
    }
    renderedLayout = layoutKey;
    renderedWidth = viewport;
    mainChart = compositeSvg(h, width, false, chartTime(), position, span, daily, layers,moonPeriods,angles,celestialCanvas.astronomy,clouds,comparison.series);
    scroll.innerHTML = mainChart.svg;
    drawComparisonAxis(mainChart.labels || []);
    updateLineTools();
    cacheMainNodes();
    const scale = chartTextScale(scroll);
    updateZeroBadge();
    updateLegendGradients(start, end);
    fitDateLabels(scroll);
    fitTimelineEdges(scale, scroll.scrollLeft, viewport);
    fitChartOverlays(scroll);
    fitTemperatureLabels(scroll, mainChart, left, scale, viewport);
    syncScrollEdges();
  }
  function draw(updateMini=true) {
    if (!comparison.series && layers.has('clouds') && clouds.some(c=>c.cover) && !root.querySelector('#trend-clouds')) {
      defineTrendClouds(root,clouds,angles);
    }
    drawMain();
    if (updateMini) {
      const small = compositeSvg(h,mini.clientWidth || scroll.clientWidth || 700,true,chartTime(),0,n,daily,overviewLayers(layers),moonPeriods,angles,celestialCanvas.astronomy,clouds,comparison.series);
      mini.querySelector('svg')?.remove();
      mini.insertAdjacentHTML('afterbegin',small.svg);
      mini._svg = mini.querySelector('svg');
      mini._moonMarker = null;
      fitDateLabels(mini);
      fitChartOverlays(mini);
      fitMoonMarker(mini,true);
    }
    go(position);
  }
  scroll.addEventListener('scroll', () => {
    // Ignore pixels from the old SVG while ResizeObserver restores the time range.
    if (pinch || renderedWidth!==scroll.clientWidth) return;
    skyCanvas?.pauseBriefly?.(220);
    sync();
    updateRangeReadout();
    if (returning) {
      paintCursor();
      clearTimeout(returnTimer);
      returnTimer = setTimeout(finishReturn,100);
      return;
    }
    if (!temperatureFrame) temperatureFrame = requestAnimationFrame(() => {
      temperatureFrame = 0;
      if (renderedWidth===scroll.clientWidth) drawMain();
    });
  }, {passive:true});
  function easeRange(previous) {
    if (span===previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    scroll._svg?.animate?.([{opacity:.55},{opacity:1}], {duration:190,easing:'ease-out'});
    windowBox.animate?.([{width:previous/n*100+'%'},{width:span/n*100+'%'}],{duration:190,easing:'ease-out'});
  }
  root.querySelectorAll('[data-hours]').forEach(button=>button.onclick=()=>{
    const previous=span;
    const next=Math.min(Number(button.dataset.hours),n);
    const anchor=skyTravel.index ?? currentMarker;
    const start=anchor>=position && anchor<position+span ? anchor-(anchor-position)*next/span : position;
    const left=Math.max(0,Math.min(n-next,start));
    setWindow(Math.round(left),Math.round(left)+next);
    easeRange(previous);
  });
  root.querySelector('[data-now]').onclick=()=>{ skyTravel.select(null); clearCursor(); go(todayStart,true); };
  let pendingInspectHour = null;
  let touchInstructions = '轻点查看小时天气 · 双指缩放';
  let inspectFrame = 0;
  function flushInspect() {
    inspectFrame = 0;
    if (!detailsOpen || pendingInspectHour === null) return;
    showHour(pendingInspectHour);
  }
  function clearCursor() {
    detailsOpen = false;
    pendingInspectHour = null;
    if (inspectFrame) {
      cancelAnimationFrame(inspectFrame);
      inspectFrame = 0;
    }
    scroll.classList.remove('is-inspecting');
    selectedHour = typeof skyTravel === 'undefined' ? null : skyTravel.index;
    paintCursor();
    hourCard.hidden = true;
    hourCard.dataset.hour = '';
    touchHint.textContent = touchInstructions;
  }
  const inspect=(e, immediate = false)=>{
    if (!detailsOpen) return;
    const rect=scroll.getBoundingClientRect();
    const i=Math.max(0,Math.min(n-1,Math.floor((e.clientX-rect.left+scroll.scrollLeft)/scroll.scrollWidth*n)));
    selectedHour = i;
    paintCursor();
    pendingInspectHour = i;
    if (immediate) {
      if (inspectFrame) { cancelAnimationFrame(inspectFrame); inspectFrame = 0; }
      showHour(i);
    } else if (!inspectFrame) {
      inspectFrame = requestAnimationFrame(flushInspect);
    }
  };
  let detailsOpen = false;
  let touchGesture = null;
  let pinch = null;
  let refreshPending = false;
  // Replacing the SVG mid-touch can detach the original touch target. Coalesce
  // minute ticks and resizes, then draw the latest state once the gesture ends.
  function refreshChart() {
    if (touchGesture || pinch) {
      refreshPending = true;
      return;
    }
    refreshPending = false;
    currentMarker = markerPosition();
    renderedLayout = '';
    draw();
  }
  function pinchGeometry(touches) {
    const [a,b] = touches;
    const rect = scroll.getBoundingClientRect();
    return {
      distance: Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),
      fraction: Math.max(0,Math.min(1,((a.clientX+b.clientX)/2-rect.left)/rect.width)),
    };
  }
  const hourCard = document.createElement('div');
  hourCard.className = 'composite-hour-card';
  hourCard.setAttribute('role','region');
  hourCard.setAttribute('aria-label','小时天气详情');
  hourCard.hidden = true;
  hourCard.innerHTML = `<div class="composite-hour-head">
      <div class="composite-hour-hero">
        <div class="composite-hour-top">
          <strong class="composite-hour-temp" data-h="temp"></strong>
          <span class="composite-hour-condition"><span class="hour-cond-icon" data-h="glyph" aria-hidden="true"></span><span class="hour-cond-label" data-h="cond"></span></span>
        </div>
        <div class="composite-hour-sub">
          <span class="composite-hour-feels">体感 <b data-h="feels"></b></span>
          <span class="composite-hour-wind" data-h="wind" style="color:${windColor}"><span data-h="windSpeed"></span><span class="hour-wind-dir" data-h="windDirWrap" hidden><svg class="hour-wind-arrow" data-h="windArrow" width="10" height="10" viewBox="-5 -7 10 14" aria-hidden="true"><path d="M0 -6L3.5 4L0 2L-3.5 4Z" fill="currentColor"/></svg><em class="hour-wind-compass" data-h="windCompass"></em></span></span>
        </div>
      </div>
      <time class="composite-hour-time" data-h="time"><strong data-h="clock"></strong><span data-h="date"></span></time>
    </div>
    <div class="hour-event" data-h="event" hidden></div>
    <div class="compare-hour" data-h="comparison" hidden></div>
    <div class="composite-hour-celestial" data-h="celestialRow" hidden>
      <div class="hour-celestial-item hour-celestial-sun">
        <span class="hour-celestial-icon" aria-hidden="true"><canvas class="hour-sun-canvas" data-size="40" width="80" height="80" style="width:40px;height:40px"></canvas></span>
        <div class="hour-celestial-meta">
          <span class="hour-celestial-primary"><strong>太阳</strong></span>
          <span class="hour-celestial-sub" data-h="sunAlt"></span>
        </div>
      </div>
      <div class="hour-celestial-item hour-celestial-moon">
        <span class="hour-celestial-icon" aria-hidden="true"><canvas class="hour-moon-canvas" data-size="40" width="80" height="80" style="width:40px;height:40px"></canvas></span>
        <div class="hour-celestial-meta">
          <span class="hour-celestial-primary"><strong data-h="moonLabel"></strong><span class="hour-moon-frac" data-h="moonFrac"></span></span>
          <span class="hour-celestial-sub" data-h="moonAlt"></span>
        </div>
      </div>
    </div>
    <div class="composite-hour-grid">
      <span class="hour-metric"><small>湿度</small><strong data-h="humidity" style="color:${hourMetricColors.relative_humidity_2m}"></strong></span>
      <span class="hour-metric"><small>气压</small><strong data-h="pressure" style="color:${hourMetricColors.pressure_msl}"></strong></span>
      <span class="hour-metric"><small>UV</small><strong data-h="uv"><span data-h="uvVal"></span> <em class="hour-uv-grade" data-h="uvGrade"></em></strong></span>
      <span class="hour-metric"><small>降水概率</small><strong class="hour-precip-prob-val" data-h="precipProb"></strong></span>
      <span class="hour-metric"><small data-h="slot2Label"></small><strong data-h="slot2Val"></strong></span>
      <span class="hour-metric"><small data-h="slot3Label"></small><strong data-h="slot3Val"></strong></span>
    </div>`;
  const hRefs = {};
  hourCard.querySelectorAll('[data-h]').forEach(el => { hRefs[el.dataset.h] = el; });
  hRefs.grid = hourCard.querySelector('.composite-hour-grid');
  hRefs.sunCanvas = hourCard.querySelector('.hour-sun-canvas');
  hRefs.moonCanvas = hourCard.querySelector('.hour-moon-canvas');
  let cardAnchorTop = null;
  let cardSide = 'above';
  chartFrame = document.createElement('div');
  chartFrame.className = 'composite-chart-frame';
  scroll.before(chartFrame);
  const comparisonAxis = document.createElement('div');
  comparisonAxis.className = 'compare-axis';
  const drawComparisonAxis = bindComparisonAxis(comparisonAxis,scroll);
  chartFrame.append(scroll, comparisonAxis, zeroBadge, cursor, hourCard);
  function positionHourCard(opening=false, lockTop=false) {
    if (!detailsOpen || hourCard.hidden) return;
    const chart = chartFrame.getBoundingClientRect();
    const viewport = window.visualViewport;
    const origin = viewport?.offsetTop || 0;
    const style = getComputedStyle(hourCard);
    const top = origin + 10 + parseFloat(style.getPropertyValue('--safe-top'));
    const bottom = origin + (viewport?.height || window.innerHeight) - 10 -
      parseFloat(style.getPropertyValue('--safe-bottom'));
    if (chart.bottom <= top || chart.top >= bottom) return clearCursor();
    const height = hourCard.scrollHeight + hourCard.offsetHeight - hourCard.clientHeight;
    const {side,available,gap} = hourCardPlacement(chart, height, top, bottom);
    const minimum = Math.min(102, height, Math.floor((bottom - top) / 2));
    if (opening) {
      cardSide = side;
      hourCard.dataset.side = side;
      hourCard.style.setProperty('--chart-gap', gap + 'px');
      if (available < minimum) {
        const delta = side === 'above' ? chart.top - gap - minimum - top : chart.bottom + gap + minimum - bottom;
        window.scrollBy({top: delta, behavior: 'instant'});
      }
      if (side === 'above') {
        const boxHeight = Math.min(height, Math.max(minimum, available));
        cardAnchorTop = -(gap + boxHeight);
        hourCard.style.top = cardAnchorTop + 'px';
        hourCard.style.bottom = 'auto';
        hourCard.style.maxHeight = Math.max(minimum, available) + 'px';
      } else {
        cardAnchorTop = null;
        hourCard.style.top = '';
        hourCard.style.bottom = '';
        hourCard.style.maxHeight = Math.max(minimum, available) + 'px';
      }
      return;
    }
    if (lockTop && cardSide === 'above' && cardAnchorTop !== null) {
      return;
    }
    cardSide = side;
    hourCard.dataset.side = side;
    hourCard.style.setProperty('--chart-gap', gap + 'px');
    if (side === 'above') {
      const boxHeight = Math.min(height, Math.max(minimum, available));
      cardAnchorTop = -(gap + boxHeight);
      hourCard.style.top = cardAnchorTop + 'px';
      hourCard.style.bottom = 'auto';
      hourCard.style.maxHeight = Math.max(minimum, available) + 'px';
    } else {
      cardAnchorTop = null;
      hourCard.style.top = '';
      hourCard.style.bottom = '';
      hourCard.style.maxHeight = Math.max(minimum, available) + 'px';
    }
  }
  const fmt = (value, digits = 0, unit = '') => {
    if (!Number.isFinite(value)) return '—';
    const text = value.toFixed(digits);
    return (Number(text) === 0 ? (0).toFixed(digits) : text) + unit;
  };
  const dewPointAt = (temp, humidity) => {
    if (!Number.isFinite(temp) || !Number.isFinite(humidity) || humidity <= 0) return null;
    const rh = Math.min(100, Math.max(1, humidity));
    const a = 17.625, b = 243.04;
    const gamma = Math.log(rh / 100) + a * temp / (b + temp);
    return b * gamma / (a - gamma);
  };
  const formatVisibility = meters => {
    if (!Number.isFinite(meters) || meters < 0) return '—';
    if (meters >= 10000) return `${(meters / 1000).toFixed(0)} km`;
    if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
    return `${Math.round(meters)} m`;
  };
  const moonPhaseNames = ['新月','蛾眉月','上弦月','盈凸月','满月','亏凸月','下弦月','残月'];
  const moonPhaseLabel = phase => moonPhaseNames[Math.floor(((phase % 1) + 1) % 1 * 8 + .5) % 8];
  const hourMoonCache = new Map();
  let lastGlyphKey = '';
  let events=trendEvents(h);
  function showHour(i) {
    if (!hourCard.hidden && hourCard.dataset.hour === String(i)) return;
    if (scroll.isConnected) skyTravel.select(i,true);
    const opening = hourCard.hidden;
    hourCard.dataset.hour = String(i);
    const code = h.weather_code?.[i];
    const isDay = h.is_day?.[i] !== 0;
    const [icon, condition] = weather(code);
    const uv = h.uv_index?.[i];
    const uvLabel = Number.isFinite(uv) ? (uvBands.find(band => uv < band.max) || uvBands.at(-1))?.label : null;
    const direction = h.wind_direction_10m?.[i];
    const compass = Number.isFinite(direction) ?
      ['北','东北','东','东南','南','西南','西','西北'][Math.round(direction / 45) % 8] : '';
    const speed = h.wind_speed_10m?.[i];
    const speedText = windReading(speed, h.wind_gusts_10m?.[i]);
    const rain = compositeRain(h,i);
    const snow = h.snowfall?.[i];
    const hasRain = Number.isFinite(rain) && rain > 0;
    const hasSnow = Number.isFinite(snow) && snow > 0;
    const precipProbVal = h.precipitation_probability?.[i];
    const precipProb = fmt(precipProbVal, 0, '%');
    const tempVal = h.temperature_2m[i];
    const feelsVal = h.apparent_temperature?.[i];
    const time = h.time[i];
    const dayLabel = time.startsWith(today) ? '今天' : '周' + shortWeekday(time);

    // Update fixed header nodes in place (no innerHTML churn)
    hRefs.temp.textContent = fmt(tempVal, 0, '°');
    hRefs.temp.style.color = metricColor('temperature_2m', tempVal);
    const glyphKey = `${code}/${isDay ? 1 : 0}`;
    if (glyphKey !== lastGlyphKey) {
      lastGlyphKey = glyphKey;
      hRefs.glyph.innerHTML = weatherGlyph(code, isDay, 'hour') || icon;
    }
    hRefs.cond.textContent = condition;
    hRefs.feels.textContent = fmt(feelsVal, 0, '°');
    hRefs.feels.style.color = metricColor('apparent_temperature', feelsVal);
    hRefs.windSpeed.textContent = speedText;
    if (Number.isFinite(direction)) {
      hRefs.windDirWrap.hidden = false;
      hRefs.windArrow.style.transform = `rotate(${Math.round(direction + 180)}deg)`;
      hRefs.windCompass.textContent = compass;
    } else {
      hRefs.windDirWrap.hidden = true;
    }
    hRefs.time.setAttribute('datetime', time);
    hRefs.clock.textContent = time.slice(11, 16);
    hRefs.date.textContent = `${dayLabel} ${time.slice(5, 10).replace('-', '/')}`;

    const inCompare = Boolean(comparison.series);
    const showCompareTable = inCompare && i >= comparison.series.first;
    hourCard.classList.toggle('is-compare', inCompare);
    hRefs.event.hidden = inCompare || !events.has(i);
    hRefs.event.textContent = events.get(i)?.map(item=>item.text).join(' · ') || '';
    hRefs.comparison.hidden = !showCompareTable;
    if (showCompareTable) hRefs.comparison.innerHTML = comparisonDetail(comparison.series,i);
    hRefs.grid.hidden = inCompare;

    // Update 3x2 metric grid in place when outside multi-model comparison mode
    if (!inCompare) {
      // Row 1: humidity, pressure, UV
      // Row 2: precip probability + adaptive slots (rain / snow when active, otherwise visibility / dew point)
      const humidityVal = h.relative_humidity_2m?.[i];
      hRefs.humidity.textContent = fmt(humidityVal, 0, '%');
      hRefs.pressure.textContent = fmt(h.pressure_msl?.[i], 0, ' hPa');
      hRefs.uv.style.color = metricColor('uv_index', uv);
      hRefs.uvVal.textContent = uvLabel ? fmt(uv, 1) : '—';
      hRefs.uvGrade.textContent = uvLabel || '';
      hRefs.precipProb.textContent = precipProb;
      const visText = formatVisibility(h.visibility?.[i]);
      const dewVal = dewPointAt(tempVal, humidityVal);
      const dewText = fmt(dewVal, 0, '°');
      const dewColor = Number.isFinite(dewVal) ? temperatureColor(dewVal) : '#cce6fa';
      const slots = [];
      if (hasRain) slots.push(['降雨量', fmt(rain, rain < .05 ? 2 : 1, ' mm'), 'hour-rain-val', '']);
      if (hasSnow) slots.push(['降雪量', fmt(snow, snow < .05 ? 2 : 1, ' cm'), 'hour-snow-val', '']);
      if (slots.length < 2) slots.push(['能见度', visText, 'hour-vis-val', '']);
      if (slots.length < 2) slots.push(['露点', dewText, 'hour-dew-val', dewColor]);
      hRefs.slot2Label.textContent = slots[0][0];
      hRefs.slot2Val.textContent = slots[0][1];
      hRefs.slot2Val.className = slots[0][2];
      hRefs.slot2Val.style.color = slots[0][3];
      hRefs.slot3Label.textContent = slots[1][0];
      hRefs.slot3Val.textContent = slots[1][1];
      hRefs.slot3Val.className = slots[1][2];
      hRefs.slot3Val.style.color = slots[1][3];
    }

    // Dedicated two-column celestial row: omitted in multi-model comparison mode
    const hasCoords = !inCompare && Number.isFinite(location.latitude) && Number.isFinite(location.longitude) && typeof drawHourlyMoonIcon === 'function';
    const hourDate = hasCoords ? new Date(Date.parse(time + 'Z') - (forecast.utc_offset_seconds ?? 0) * 1000) : null;
    let moonMeta = null;
    if (hasCoords) {
      moonMeta = hourMoonCache.get(i);
      if (!moonMeta) {
        const observer = new Astronomy.Observer(location.latitude, location.longitude, 0);
        const appearance = lunarAppearance(hourDate, location.latitude, location.longitude);
        const view = lunarView(hourDate, observer, appearance.moon);
        const moonAlt = Math.max(0, Math.round(appearance.moon.altitude * 180 / Math.PI));
        const sunAlt = Math.max(0, Math.round(appearance.sun.altitude * 180 / Math.PI));
        moonMeta = {
          fraction: Math.round(appearance.illumination.fraction * 100),
          label: moonPhaseLabel(appearance.illumination.phase),
          moonUp: appearance.moon.clearance >= 0,
          moonAlt,
          sunUp: appearance.sun.clearance >= 0,
          sunAlt,
          appearance,
          view,
        };
        hourMoonCache.set(i, moonMeta);
      }
    }
    if (moonMeta) {
      hRefs.celestialRow.hidden = false;
      hRefs.sunAlt.textContent = moonMeta.sunUp ? `地平线上 · ${moonMeta.sunAlt}°` : '地平线下';
      hRefs.sunAlt.dataset.up = moonMeta.sunUp ? '1' : '0';
      hRefs.moonLabel.textContent = moonMeta.label;
      hRefs.moonFrac.textContent = `${moonMeta.fraction}%`;
      hRefs.moonAlt.textContent = moonMeta.moonUp ? `地平线上 · ${moonMeta.moonAlt}°` : '地平线下';
      hRefs.moonAlt.dataset.up = moonMeta.moonUp ? '1' : '0';
    } else {
      hRefs.celestialRow.hidden = true;
    }

    hourCard.hidden = false;
    if (opening) hourCard.scrollTop = 0;
    positionHourCard(opening, !opening);
    if (moonMeta) {
      if (typeof drawHourlySunIcon === 'function') {
        drawHourlySunIcon(hRefs.sunCanvas, hourDate, location.latitude, location.longitude, moonMeta);
      }
      const paintMoon = () => {
        if (hourCard.dataset.hour !== String(i) || hourCard.hidden) return;
        drawHourlyMoonIcon(hRefs.moonCanvas, hourDate, location.latitude, location.longitude, moonMeta);
      };
      paintMoon();
      if (typeof loadLunarMap === 'function' && !lunarMap) {
        loadLunarMap().then(map => { if (map) paintMoon(); });
      }
    }
  }
  const touchHint = document.createElement('p');
  touchHint.className = 'composite-touch-hint';
  touchHint.textContent = touchInstructions;
  root.querySelector('.range-tools').before(touchHint);
  const layerPicker = root.querySelector('.composite-layer-picker');
  function closeRangeMenus() {
    if (layerPicker) layerPicker.open = false;
    if (root.querySelectorAll) {
      for (const menu of root.querySelectorAll('.range-tools details[open]')) menu.open = false;
    }
  }
  function toggleHour(point, touch) {
    // The tap handler cancels the click that normally dismisses open range menus.
    closeRangeMenus();
    if (detailsOpen) {
      clearCursor();
      return;
    }
    detailsOpen = true;
    scroll.classList.add('is-inspecting');
    if (touch) touchHint.textContent = '左右拖动查看小时天气，再轻点退出';
    inspect(point, true);
  }
  let pan = null, suppressClick = false;
  scroll.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (scroll.scrollWidth <= scroll.clientWidth + 1) return;
    pan = { id: e.pointerId, startX: e.clientX, startLeft: scroll.scrollLeft, moved: false };
    scroll.setPointerCapture(e.pointerId);
  });
  scroll.addEventListener('pointermove', e => {
    if (pan && pan.id === e.pointerId) {
      const dx = e.clientX - pan.startX;
      if (!pan.moved && Math.abs(dx) > 5) {
        pan.moved = true;
        scroll.classList.add('is-dragging');
        if (detailsOpen) clearCursor();
      }
      if (pan.moved) {
        scroll.scrollLeft = pan.startLeft - dx;
        return;
      }
    }
    if (e.pointerType !== 'touch' && detailsOpen) inspect(e);
  });
  function endPan(e) {
    if (!pan || pan.id !== e.pointerId) return;
    const moved = pan.moved;
    pan = null;
    scroll.classList.remove('is-dragging');
    if (moved) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
  }
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    scroll.addEventListener(ev, endPan);
  }
  scroll.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) {
      if (!e.deltaY) return;
      e.preventDefault();
      const rect = scroll.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const anchorHour = position + fraction * span;
      const factor = e.deltaY > 0 ? 1.25 : 0.8;
      const nextSpan = Math.min(n, Math.max(Math.min(12, n), Math.round(span * factor)));
      if (nextSpan === span) return;
      const nextStart = Math.max(0, Math.min(n - nextSpan, Math.round(anchorHour - fraction * nextSpan)));
      setWindow(nextStart, nextStart + nextSpan);
      return;
    }
    if (e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) === 0) {
      if (scroll.scrollWidth <= scroll.clientWidth + 1) return;
      e.preventDefault();
      scroll.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  scroll.addEventListener('touchstart', e => {
    // A fresh single touch also recovers from a missed end/cancel event.
    if (e.touches.length === 1 && (touchGesture || pinch)) endChartTouch();
    if (e.touches.length === 2) {
      const {distance,fraction} = pinchGeometry(e.touches);
      pinch = {distance:Math.max(1,distance), span, hour:position+fraction*span,
        start:position, next:span, svg:scroll.querySelector('svg')};
      touchGesture = null;
      clearCursor();
      if (e.cancelable) e.preventDefault();
      return;
    }
    const finger = e.touches[0];
    touchGesture = e.touches.length === 1
      ? {x:finger.clientX, y:finger.clientY, axis:null, lockLeft:scroll.scrollLeft}
      : null;
  }, {passive:false});
  scroll.addEventListener('touchmove', e => {
    if (pinch && e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      const {distance,fraction} = pinchGeometry(e.touches);
      pinch.next = Math.max(Math.min(12,n),Math.min(n,pinch.span*pinch.distance/Math.max(1,distance)));
      pinch.start = Math.max(0,Math.min(n-pinch.next,pinch.hour-fraction*pinch.next));
      if (pinch.svg) {
        const scale = pinch.span/pinch.next;
        const shift = scroll.scrollLeft - pinch.start*scroll.clientWidth/pinch.next;
        pinch.svg.style.transformOrigin = '0 0';
        pinch.svg.style.transform = `translateX(${shift}px) scaleX(${scale})`;
      }
      windowBox.style.left = `${pinch.start/n*100}%`;
      windowBox.style.width = `${pinch.next/n*100}%`;
      return;
    }
    if (e.touches.length !== 1) {
      touchGesture = null;
      return;
    }
    if (!touchGesture) return;
    const finger = e.touches[0];
    const dx = Math.abs(finger.clientX - touchGesture.x);
    const dy = Math.abs(finger.clientY - touchGesture.y);
    if (!touchGesture.axis && Math.max(dx,dy) > 4) {
      touchGesture.axis = dx >= dy ? 'x' : 'y';
    }
    if (!detailsOpen) return;
    // A diagonal start can become a deliberate scrub. Once horizontal, keep
    // tracking through direction reversals until the finger is lifted.
    if (touchGesture.axis === 'y' && dx >= 8 && dx > dy * 1.4) {
      touchGesture.axis = 'x';
    }
    if (touchGesture.axis !== 'y') {
      if (e.cancelable) e.preventDefault();
      if (scroll.scrollLeft !== touchGesture.lockLeft) scroll.scrollLeft = touchGesture.lockLeft;
      if (touchGesture.axis === 'x') inspect(finger);
    }
  }, {passive:false});
  scroll.addEventListener('touchend', e => {
    if (pinch) {
      if (e.touches.length < 2) finishPinch();
      return;
    }
    const tap = touchGesture && !touchGesture.axis && !e.touches.length;
    endChartTouch();
    if (!tap) return;
    if (e.cancelable) e.preventDefault();
    toggleHour(e.changedTouches[0],true);
  }, {passive:false});
  function finishPinch() {
    if (!pinch) return;
    const {svg,start,next} = pinch;
    pinch = null;
    if (svg) svg.style.transform = '';
    const count = Math.round(next);
    const left = Math.min(n-count,Math.round(start));
    setWindow(left,left+count);
  }
  function endChartTouch() {
    touchGesture = null;
    if (inspectFrame) {
      cancelAnimationFrame(inspectFrame);
      flushInspect();
    }
    if (pinch) finishPinch();
    else if (refreshPending) refreshChart();
  }
  scroll.addEventListener('touchcancel', endChartTouch);
  scroll.addEventListener('click', e => {
    if (suppressClick) { suppressClick = false; return; }
    if (e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents) return;
    toggleHour(e,false);
  });
  root._hourCardEvents?.abort();
  root._hourCardEvents = new AbortController();
  const {signal} = root._hourCardEvents;
  celestialCanvas.addEventListener('skychange', refreshChart, {signal});
  window.addEventListener('blur', endChartTouch, {signal});
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) endChartTouch();
  }, {signal});
  const reposition = () => positionHourCard();
  for (const target of [window,window.visualViewport]) {
    target?.addEventListener('resize',reposition,{signal,passive:true});
    target?.addEventListener('scroll',reposition,{signal,passive:true});
  }
  document.addEventListener('keydown',e=>{
    if (!detailsOpen) return;
    if (e.key === 'Escape') { clearCursor(); return; }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && selectedHour !== null) {
      if (e.target && ['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)) return;
      if (e.target?.closest?.('[data-edge]')) return;
      e.preventDefault();
      const next = Math.max(0, Math.min(n - 1, selectedHour + (e.key === 'ArrowRight' ? 1 : -1)));
      if (next === selectedHour) return;
      selectedHour = next;
      const stepPx = scroll.scrollWidth / n;
      const targetX = (next + .5) * stepPx;
      if (targetX < scroll.scrollLeft + 24) scroll.scrollLeft = Math.max(0, targetX - 36);
      else if (targetX > scroll.scrollLeft + scroll.clientWidth - 24) scroll.scrollLeft = targetX - scroll.clientWidth + 36;
      paintCursor();
      showHour(next);
    }
  },{signal});
  document.addEventListener('click', e => {
    for (const picker of root.querySelectorAll('.metric-picker[open], .forecast-picker[open]')) {
      if (!picker.contains(e.target)) picker.open=false;
    }
    if (detailsOpen && !e.composedPath().includes(chartFrame)) clearCursor();
  }, {signal});
  scroll.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch' && !detailsOpen) clearCursor(); });
  function setWindow(start, end) {
    position = start;
    span = end - start;
    root.querySelectorAll('[data-hours]').forEach(button => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.hours) === span));
    });
    if (refreshPending) refreshChart();
    else draw(false);
  }
  root.querySelectorAll('[data-zoom]').forEach(button => button.onclick = () => {
    const next = Math.min(n, Math.max(Math.min(12,n), Math.round(span * (button.dataset.zoom === 'in' ? 0.5 : 2))));
    const start = Math.min(n-next, Math.max(0, Math.round(position + (span-next)/2)));
    const previous=span;
    setWindow(start, start + next);
    easeRange(previous);
  });
  root._previewHour = i => {
    if (detailsOpen) clearCursor();
    selectedHour=i;
    if (i!==null && (i<position || i+.5>=position+span)) go(i-span/2);
    else if (i===null && (currentMarker<position || currentMarker>=position+span)) go(currentMarker-span/3);
    paintCursor();
  };
  const hourAt = e => {
    const rect = mini.getBoundingClientRect();
    return (e.clientX - rect.left) * n / rect.width;
  };
  function resizeEdge(edge, hour, start, end) {
    const minimum = Math.min(12, n);
    if (edge === 'left') setWindow(Math.max(0, Math.min(end - minimum, hour)), end);
    else setWindow(start, Math.min(n, Math.max(start + minimum, hour)));
  }
  mini.addEventListener('pointerdown', e => {
    if (drag || e.button !== 0 || !windowBox.contains(e.target)) return;
    // Suppress native text selection during mouse drags, including outside
    // the overview. Keep touch scrolling and keyboard focus on the handles.
    const handle = e.target.closest('[data-edge]');
    if (e.pointerType==='mouse') {
      e.preventDefault();
      handle?.focus({preventScroll:true});
    }
    const hour = hourAt(e);
    const edge = handle?.dataset.edge;
    drag = {id:e.pointerId, edge, hour, start:Math.round(position), end:Math.round(position)+span,
      offset:hour-position};
    mini.setPointerCapture(e.pointerId);
  });
  mini.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const hour = hourAt(e);
    if (!drag.edge) return go(hour - drag.offset);
    const anchor = drag.edge === 'left' ? drag.start : drag.end;
    const target = anchor + Math.round(hour - drag.hour);
    if (target !== Math.round(position + (drag.edge === 'right' ? span : 0))) {
      resizeEdge(drag.edge, target, drag.start, drag.end);
    }
  });
  mini.querySelectorAll('[data-edge]').forEach(handle => handle.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const start = Math.round(position), end = start + span, edge = handle.dataset.edge;
    resizeEdge(edge, (edge === 'left' ? start : end) + (e.key === 'ArrowRight' ? 1 : -1), start, end);
  });
  for (const event of ['pointerup','pointercancel','lostpointercapture']) {
    mini.addEventListener(event, e => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
    });
  }
  mini.addEventListener('dblclick', e => {
    if (e.target.closest('[data-edge]')) return;
    const hour = hourAt(e);
    go(Math.round(hour - span / 2), true);
  });
  root._refreshWindUnit = () => {
    events=trendEvents(h);
    for (const node of scroll.querySelectorAll('[data-event]')) {
      node.querySelector('title').textContent=events.get(Number(node.dataset.event)).map(item=>item.text).join(' · ');
    }
    if (comparison.series) {
      comparison.paint();
      refreshChart();
    }
    updateBrief();
    refreshHourlyWind?.();
    weekList?.refreshWind();
    if (detailsOpen && !hourCard.hidden && hourCard.dataset.hour !== undefined) {
      const idx = Number(hourCard.dataset.hour);
      hourCard.dataset.hour = '';
      showHour(idx);
    }
    for (const el of root.querySelectorAll('[data-wind-speed]')) {
      const speed = Number(el.dataset.windSpeed);
      const dir = el.dataset.windDir;
      const title = el.querySelector('title');
      if (title && Number.isFinite(speed)) {
        title.textContent = `风速 ${(speed*windFactor()).toFixed(1)} ${windUnit}，风从 ${dir}° 来`;
      }
    }
  };
  const layerOptionsEl = root.querySelector('.composite-layer-options');
  function syncLayerPresetButtons() {
    for (const btn of layerOptionsEl.querySelectorAll('[data-layer-preset]')) {
      const preset = layerPresets[btn.dataset.layerPreset];
      const active = preset.length === layers.size && preset.every(k => layers.has(k));
      btn.setAttribute('aria-pressed', String(active));
    }
  }
  syncLayerPresetButtons();
  layerOptionsEl.addEventListener('click', e => {
    const btn = e.target.closest('[data-layer-preset]');
    if (!btn) return;
    const preset = layerPresets[btn.dataset.layerPreset];
    if (!preset) return;
    layers.clear();
    for (const key of preset) layers.add(key);
    for (const input of layerOptionsEl.querySelectorAll('input[type="checkbox"]')) {
      input.checked = layers.has(input.value);
    }
    try { localStorage.setItem('weather-chart-layers', JSON.stringify({version:3,selected:[...layers]})); } catch {}
    syncLayerPresetButtons();
    renderedLayout = '';
    draw();
  });
  layerOptionsEl.addEventListener('change', e => {
    const key = e.target.value;
    if (e.target.checked) layers.add(key);
    else layers.delete(key);
    try { localStorage.setItem('weather-chart-layers', JSON.stringify({version:3,selected:[...layers]})); } catch {}
    syncLayerPresetButtons();
    renderedLayout = '';
    draw();
  });
  root._interacting = () => Boolean(detailsOpen || touchGesture || pinch || pan || drag || returning ||
    grip.matches(':active') || document.getElementById('travel-time').matches(':active') ||
    layerPicker.open || comparison.picker.open || root.querySelector('.metric-picker[open]'));
  const activeMetric = panel => panel.querySelector('[data-value][aria-pressed=true]')?.dataset.value;
  root._viewState = () => ({
    span, layers: [...layers], scrollY: window.scrollY, previewTime:skyTravel.time, focusedLine,
    start: h.time[Math.floor(position)], fraction: position - Math.floor(position),
    weekOpen: weekDetails.open, weekMetric: activeMetric(weekPanel),
    openDays: [...weekPanel.querySelectorAll('.week-day[open] > summary time')].map(el => el.dateTime),
    hourOpen: hourlyDetails.open, hourMetric: activeMetric(hourlyPanel),
    count: Number(hourlyPanel.querySelector('[data-count][aria-pressed=true]')?.dataset.count),
    hourScroll: hourlyPanel.querySelector('.hourly-timeline-rows')?.scrollTop,
  });
  root._compositeObserver?.disconnect();
  root._compositeObserver = new ResizeObserver(() => {
    if (touchGesture || pinch) refreshPending = true;
    else draw();
  });
  root._compositeObserver.observe(scroll);
  if (view) {
    // Match local timestamps rather than indices when the forecast crosses midnight.
    span = Math.min(view.span, n);
    position = Math.min(n - span, Math.max(0, h.time.indexOf(view.start) + view.fraction));
    root.querySelectorAll('[data-hours]').forEach(button =>
      button.setAttribute('aria-pressed', String(Number(button.dataset.hours) === span)));
  } else position = Math.max(0, Math.min(n - span, currentMarker - span / 3));
  selectedHour=skyTravel.index;
  if (scroll.clientWidth) draw();
  document.fonts?.ready.then(() => {
    if (!scroll.isConnected || !mainChart) return;
    for (const label of scroll.querySelectorAll('[data-thermal-label]')) label._bbox = null;
    fitDateLabels(scroll);
    fitTimelineEdges();
    fitChartOverlays(scroll);
    fitTemperatureLabels(scroll,mainChart);
    fitDateLabels(mini);
  });
}
