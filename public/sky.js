// Adapted from r-ayin/sunset-prediction v2.0 (MIT); see vendor/sunset-prediction-LICENSE.txt.
function twilightQuality(hourly, eventTime) {
  const index = hourly.time.findIndex(time => time.slice(0,13) === eventTime.slice(0,13));
  if (index < 0) return null;
  const average = key => {
    const values = (hourly[key] || []).slice(Math.max(0,index-1),index+3).filter(Number.isFinite);
    return values.length ? values.reduce((sum,value)=>sum+value,0)/values.length : null;
  };
  const low=average('cloud_cover_low'), mid=average('cloud_cover_mid'), high=average('cloud_cover_high');
  const total=average('cloud_cover'), humidity=average('relative_humidity_2m');
  const visibility=average('visibility'), rain=average('precipitation_probability');
  if ([low,mid,high,total,humidity,visibility,rain].some(value => value === null)) return null;
  const highDominant = high >= 30 && low < 40 && total <= 80;
  const lowDominant = low >= 20 && low <= 55 && high < 40 && total <= 80;
  let score = 0;
  if (highDominant) score += .40;
  else if (lowDominant) score += .28;
  else if (total >= 10 && total <= 75) score += .22;
  else if (total < 10) score += .05;
  else if (total > 80) score -= .10;
  if (high > 15 && low > 10) score += .08;
  else if (highDominant && high > 40) score += .04;
  score += visibility >= 20000 ? .18 : visibility >= 12000 ? .12 : visibility >= 6000 ? .05 : -.08;
  if (humidity >= 40 && humidity <= 60) score += .15;
  else if (humidity >= 30 && humidity <= 75) score += .08;
  else if (humidity > 85) score -= .10;
  else score += .04;
  if (rain > 50) score -= .15;
  else if (rain > 25) score -= .08;
  if (total > 75) score -= .08*(total-75)/25;
  else if (total >= 15 && total <= 60) score += .05;
  return Math.max(0,Math.min(1,Math.round(score*100)/100));
}

// Follow the current passage above the horizon, including a Moon that rose yesterday.
function skyPassage(now, latitude, longitude, day) {
  const position=day ? SunCalc.getPosition : SunCalc.getMoonPosition;
  const altitude=t=>position(new Date(t),latitude,longitude).altitude;
  const time=now.getTime(), start=altitude(time);
  if (!(start>0)) return null;
  const step=10*60000;
  function side(direction) {
    const samples=[];
    let previous=start;
    for (let i=1;i<=26*6;i++) {
      const t=time+i*direction*step, h=altitude(t);
      if (h<=0) {
        samples.push({time:t-direction*step*(-h)/(previous-h),altitude:0});
        return samples;
      }
      samples.push({time:t,altitude:h});
      previous=h;
    }
    return samples;
  }
  const past=side(-1), future=side(1);
  // At high latitudes the body may never set. Bound that arc by its lower
  // culminations instead of inventing horizon crossings or dropping the track.
  for (const side of [past,future]) {
    if (side.at(-1).altitude===0) continue;
    const low=side.findIndex((p,i)=>p.altitude<=(i ? side[i-1].altitude : start) &&
      p.altitude<=side[i+1]?.altitude);
    if (low>=0) side.length=low+1;
  }
  const rise=past.at(-1).time, set=future.at(-1).time;
  const samples=[...past.reverse(),{time,altitude:start},...future];
  return {index:past.length,samples:samples.map(p=>({...p,progress:(p.time-rise)/(set-rise)}))};
}

// Horizontal progress stays continuous even when azimuth wraps near the zenith.
function skyPoint(body, peak, width, height, title) {
  // Vertical component of the direction vector gives a rounded zenith.
  const altitude = Math.max(0,Math.min(1,Math.sin(body.altitude)/Math.max(.01,Math.sin(peak))));
  const horizon = height-25;
  const y = horizon - (horizon-title.y)*altitude;
  if (Number.isFinite(body.progress)) {
    const center=Math.max(title.left,Math.min(title.right,width/2));
    const x=width*(.1+.8*body.progress)+(center-width/2)*Math.sin(Math.PI*body.progress);
    return {x,y};
  }
  const azimuthX = width*(.5+.36*Math.sin(body.azimuth));
  // Ease the highest part of the arc into the gap between the title and controls.
  const mix = Math.max(0,Math.min(1,(title.y+48-y)/32));
  const x = azimuthX + (Math.max(title.left,Math.min(title.right,azimuthX))-azimuthX)*mix*mix*(3-2*mix);
  return {x,y};
}

// Keep the apparent height, shifting sideways first when a reading is in the way.
function clearSkyPoint(point, width, height, obstacles, radius) {
  let best = point, cost = Infinity;
  for (let dy=-36;dy<=36;dy+=3) {
    const y=point.y+dy;
    if (y<radius+8 || y>height-radius-7) continue;
    for (let dx=-96;dx<=96;dx+=3) {
      const x=point.x+dx;
      let distance=dx*dx+dy*dy*4;
      if (x<radius+4 || x>width-radius-4 || distance>=cost) continue;
      for (const rect of obstacles) {
        const gapX=Math.max(0,rect.left-x,x-rect.right);
        const gapY=Math.max(0,rect.top-y,y-rect.bottom);
        distance+=100*Math.max(0,radius+6-Math.sqrt(gapX*gapX+gapY*gapY))**2;
        if (distance>=cost) break;
      }
      if (distance<cost) {
        best={x,y};
        cost=distance;
        if (!cost) return best;
      }
    }
  }
  return best;
}

// Both renderers start with a right-lit disc in screen coordinates (y down).
// Project the Sun onto the local sky plane at the Moon, then turn the lit limb toward it.
function lunarAppearance(now,latitude,longitude) {
  const sun=SunCalc.getPosition(now,latitude,longitude);
  const moon=SunCalc.getMoonPosition(now,latitude,longitude);
  const illumination=SunCalc.getMoonIllumination(now);
  const delta=sun.azimuth-moon.azimuth;
  const across=Math.cos(sun.altitude)*Math.sin(delta);
  const up=Math.sin(sun.altitude)*Math.cos(moon.altitude)-
    Math.cos(sun.altitude)*Math.sin(moon.altitude)*Math.cos(delta);
  const rotation=Math.atan2(-up,across);
  return {sun,moon,illumination,rotation};
}

function skyBodies(now,latitude,longitude) {
  const appearance=lunarAppearance(now,latitude,longitude);
  const {sun,moon}=appearance;
  const noon=SunCalc.getTimes(now,latitude,longitude).solarNoon;
  const peak=SunCalc.getPosition(noon,latitude,longitude).altitude;
  const solar=sun.altitude>0 ? skyPassage(now,latitude,longitude,true) : null;
  const lunar=moon.altitude>0 ? skyPassage(now,latitude,longitude,false) : null;
  return {now,...appearance,noon,peak,solar,lunar};
}

// A common angular scale keeps the two discs comparable. Use SunCalc's lunar
// distance and a first-order Earth orbit, with M measured from J2000.
function skyRadii(now,moon,width) {
  const days=(now.getTime()-Date.UTC(2000,0,1,12))/86400000;
  const anomaly=(357.5291+.98560028*days)*Math.PI/180;
  const sunDistance=149597870*(1-.0167*Math.cos(anomaly));
  const moonDistance=Math.hypot(moon.distance*Math.cos(moon.altitude),moon.distance*Math.sin(moon.altitude)-6371);
  // Magnify the apparent angles equally so a crescent remains legible on a phone.
  const scale=Math.max(7,Math.min(10.5,width*.023))/.00465;
  return {solar:scale*Math.asin(695700/sunDistance),lunar:scale*Math.asin(1737.4/moonDistance)};
}

function skyLayout(astronomy,width,height,title,obstacles,clarity=1,visibility=24000) {
  const radii=skyRadii(astronomy.now,astronomy.moon,width);
  const occupied=obstacles.slice(), bodies=[];
  for (const key of ['solar','lunar']) {
    const passage=astronomy[key];
    if (!passage) continue;
    const solar=key==='solar', radius=radii[key];
    const peak=solar ? astronomy.peak : Math.PI/2;
    // Reserve a little space between the two arcs near the zenith.
    const top=solar ? title : {...title,y:title.y+16};
    const point=skyPoint(passage.samples[passage.index],peak,width,height,top);
    const center=clearSkyPoint(point,width,height,occupied,radius);
    const {x,y}=center;
    occupied.push({left:x-radius,right:x+radius,top:y-radius,bottom:y+radius});
    const light=skyLight(astronomy,solar,clarity,visibility);
    bodies.push({solar,passage,peak,top,center,radius,light});
  }
  return bodies;
}

function drawSkyTrack(ctx, passage, peak, width, height, title, center, day) {
  const {samples,index}=passage;
  const points=samples.map(sample=>skyPoint(sample,peak,width,height,title));
  const current=points[index];
  // Apply the disc's layout correction to the arc as a whole, not to individual
  // samples. Otherwise each nearby label would put a kink in the line.
  const origin=current.x, dx=center.x-origin, dy=center.y-current.y;
  const spread=Math.max(96,Math.abs(dx)*1.2);
  for (const point of points) {
    const distance=(point.x-origin)/spread;
    const influence=Math.exp(-distance*distance);
    point.x+=dx*influence;
    point.y+=dy*influence;
  }
  ctx.save();
  const color=day ? '#ffdf91' : '#b9e4ff';
  const fade=ctx.createLinearGradient(points[0].x,0,points.at(-1).x,0);
  fade.addColorStop(0,color+'00');
  fade.addColorStop(.13,color);
  fade.addColorStop(.87,color);
  fade.addColorStop(1,color+'00');
  ctx.strokeStyle=fade;
  ctx.lineWidth=1;
  ctx.lineCap=ctx.lineJoin='round';
  const opacity=ctx.globalAlpha;
  for (const future of [false,true]) {
    ctx.globalAlpha=opacity*(future ? .48 : .61);
    ctx.setLineDash(future ? [.8,4] : []);
    ctx.beginPath();
    ctx.moveTo(center.x,center.y);
    const step=future ? 1 : -1;
    for (let i=index+step;points[i];i+=step) ctx.lineTo(points[i].x,points[i].y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSkyTracks(ctx,bodies,width,height,obstacles) {
  for (const {passage,peak,top,center,solar} of bodies) {
    drawSkyTrack(ctx,passage,peak,width,height,top,center,solar);
  }
  // Fade the lines only where a visible disc covers them. In overcast weather
  // the solid and dotted sections must still meet without a circular gap.
  ctx.save();
  ctx.globalCompositeOperation='destination-out';
  ctx.globalAlpha=.74;
  for (const r of obstacles) ctx.fillRect(r.left-2,r.top-2,r.right-r.left+4,r.bottom-r.top+4);
  for (const {center,radius,light} of bodies) {
    if (!light.opacity) continue;
    ctx.globalAlpha=light.opacity;
    ctx.beginPath();
    ctx.arc(center.x,center.y,radius,0,2*Math.PI);
    ctx.fill();
  }
  ctx.restore();
}

function twilightIntensity(altitude, score, lowCloud, wet) {
  const fade = x => Math.max(0,Math.min(1,x));
  const window = fade((altitude+10)/7)*fade((9-altitude)/8);
  return window * (.14+.86*score) * (1-.85*fade(lowCloud)) * (wet ? .12 : 1);
}

// Build the bands of twilight once per minute. High clouds catch the last warm light.
function twilightSky(dawn, highCloud) {
  const layer = document.createElement('canvas');
  layer.width=800;
  layer.height=360;
  const sky=layer.getContext('2d');
  const wash=sky.createLinearGradient(0,0,0,360);
  const stops=dawn
    ? ['#424e94','#9574ae','#ff9089','#ffbb74','#cc6a9597','#9378a400']
    : ['#292b6d','#744394','#ed4d74','#ff853e','#bf4d81aa','#65488a00'];
  [0,.23,.39,.49,.63,1].forEach((offset,i)=>wash.addColorStop(offset,stops[i]));
  sky.fillStyle=wash;
  sky.fillRect(0,0,800,360);
  const sunX=dawn ? 170 : 630;
  sky.translate(sunX,173);
  sky.scale(1,.34);
  const light=sky.createRadialGradient(0,0,0,0,0,340);
  light.addColorStop(0,'#ffdf9cca');
  light.addColorStop(.48,'#ffab6b66');
  light.addColorStop(1,'#ff945000');
  sky.fillStyle=light;
  sky.fillRect(-340,-340,680,680);
  sky.resetTransform();
  // Stable overlapping wisps avoid flicker when resizing or returning to the page.
  for (let i=0;i<72;i++) {
    const x=(i*307)%880-40, y=62+(i*47)%157;
    const w=58+45*Math.sin(i*1.7), h=2.8+2*Math.cos(i*.82);
    sky.save();
    sky.translate(x,y+9*Math.sin(x/145));
    sky.rotate((dawn ? 1 : -1)*(.04+.035*Math.cos(i/5)));
    sky.scale(w,h);
    const tint=sky.createRadialGradient(0,0,0,0,0,1);
    tint.addColorStop(0,i%3 ? '#ffdcaa' : '#684676');
    tint.addColorStop(1,i%3 ? '#ffb58000' : '#68467600');
    sky.globalAlpha=(.1+.48*highCloud)*(1-Math.abs(y-145)/130);
    sky.fillStyle=tint;
    sky.fillRect(-1,-1,2,2);
    sky.restore();
  }
  return layer;
}

function drawOrb(ctx, radius, fill) {
  ctx.beginPath();
  ctx.arc(0,0,radius,0,Math.PI*2);
  ctx.fillStyle=fill;
  ctx.fill();
}

function smoothSkyFade(value,from,to) {
  const t=Math.max(0,Math.min(1,(value-from)/(to-from)));
  return t*t*(3-2*t);
}

// Cloud cover estimates how much of the sky is blocked, not the optical
// depth along a particular sightline. Fade out completely under heavy cover.
function skyClarity(cover,low,mid,high,wet) {
  const cloud=Math.min(1,.48*cover+.39*low+.23*mid+.12*high);
  return (1-cloud)**1.35*(1-smoothSkyFade(cover,.5,.85))*(wet ? .3 : 1);
}

function skyLight({sun,moon,illumination},solar,clarity,visibility) {
  const altitude=solar ? sun.altitude : moon.altitude;
  const daylight=smoothSkyFade(sun.altitude*180/Math.PI,-6,9);
  const haze=1-smoothSkyFade(visibility,1000,24000);
  // Approximate the longer optical path near the horizon. Blue light is
  // attenuated faster than green. These RGB values are a visual estimate.
  const path=1/(.025+.975*Math.max(0,Math.sin(altitude)));
  const reddening=(path-1)*(1+.65*haze);
  const base=solar ? [255,255,252] : [249-20*daylight,246-5*daylight,236+19*daylight];
  const rgb=base.map((channel,i)=>Math.round(channel*Math.exp(-[0,.024,.071][i]*reddening)));
  const phase=solar ? 1 : smoothSkyFade(illumination.fraction,.008,.065);
  const contrast=solar ? 1 : (1-.46*daylight)*(.68+.32*Math.sqrt(illumination.fraction));
  const air=smoothSkyFade(visibility,400,4000)*Math.exp(-.044*haze*(path-1));
  const opacity=clarity*phase*contrast*air;
  const glow=solar ? .64 : .26*illumination.fraction*(1-daylight);
  return {rgb,opacity:opacity<.055 ? 0 : opacity,glow};
}

function drawDiscGlow(ctx,radius,{rgb,opacity,glow}) {
  if (!glow) return;
  const extent=radius*3.6;
  const halo=ctx.createRadialGradient(0,0,radius*.9,0,0,extent);
  for (const [at,weight] of [[0,1],[.2,.42],[.58,.1],[1,0]]) {
    halo.addColorStop(at,`rgba(${rgb.join(',')},${weight*glow*opacity})`);
  }
  drawOrb(ctx,extent,halo);
}

function drawSolarDisc(ctx,radius,rgb) {
  const disc=ctx.createRadialGradient(0,0,0,0,0,radius);
  disc.addColorStop(0,`rgb(${rgb.join(',')})`);
  disc.addColorStop(.78,`rgb(${rgb[0]},${rgb[1]*.99},${rgb[2]*.95})`);
  disc.addColorStop(1,`rgb(${rgb[0]},${rgb[1]*.91},${rgb[2]*.78})`);
  drawOrb(ctx,radius,disc);
}

function drawLunarDisc(ctx, rotation, fraction, radius, rgb) {
  // Only the sunlit part is painted. The dark side blends into the sky.
  ctx.rotate(rotation);
  const lit=ctx.createRadialGradient(radius*.25,-radius*.17,0,0,0,radius);
  lit.addColorStop(0,`rgb(${rgb.join(',')})`);
  lit.addColorStop(.78,`rgb(${rgb.map(c=>c*.96).join(',')})`);
  lit.addColorStop(1,`rgb(${rgb.map(c=>c*.86).join(',')})`);
  const half=Math.PI/2, terminator=radius*(1-2*fraction);
  ctx.beginPath();
  ctx.arc(0,0,radius,-half,half);
  if (Math.abs(terminator)<.01) ctx.lineTo(0,-radius);
  else ctx.ellipse(0,0,Math.abs(terminator),radius,0,half,-half,terminator>0);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle=lit;
  ctx.fill();
  ctx.scale(radius/16,radius/16);
  for (const [x,y,r] of [[6,-6,4],[-4,-5,5],[2,-1,3],[-7,3,3],[9,5,2],[-2,8,2]]) {
    const sea=ctx.createRadialGradient(x,y,0,x,y,r);
    sea.addColorStop(0,'#7b829532');
    sea.addColorStop(1,'#7b829500');
    ctx.fillStyle=sea;
    ctx.fillRect(x-r,y-r,2*r,2*r);
  }
}

function drawSkyBodies(ctx,{rotation,illumination},bodies) {
  for (const {center,solar,radius,light} of bodies) {
    if (!light.opacity) continue;
    ctx.save();
    ctx.translate(center.x,center.y);
    ctx.globalAlpha=light.opacity;
    drawDiscGlow(ctx,radius,light);
    if (solar) drawSolarDisc(ctx,radius,light.rgb);
    else drawLunarDisc(ctx,rotation,illumination.fraction,radius,light.rgb);
    ctx.restore();
  }
}

function updateSky(current, location, forecast) {
  const code = current.weather_code;
  const storm = code >= 95;
  const snow = current.snowfall > 0 || (code >= 71 && code <= 77) || code === 85 || code === 86;
  const rain = current.rain > 0 || current.showers > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82);
  const mode = storm ? 'storm' : snow ? 'snow' : rain ? 'rain' : code >= 3 ? 'cloudy' : 'clear';
  const canvas = document.getElementById('sky');
  const night = !current.is_day;
  document.body.dataset.sky = night ? 'night' : mode;
  const latitude = location.latitude, longitude = location.longitude;
  const cover = Number.isFinite(current.cloud_cover) ? current.cloud_cover/100 : mode === 'clear' ? 0 : 1;
  const lowCloud = Number.isFinite(current.cloud_cover_low) ? current.cloud_cover_low/100 : cover;
  const midCloud = Number.isFinite(current.cloud_cover_mid) ? current.cloud_cover_mid/100 : cover;
  const highCloud = Number.isFinite(current.cloud_cover_high) ? current.cloud_cover_high/100 : cover;
  const visibility=Number.isFinite(current.visibility) ? current.visibility : 24000;
  const twilightEvents = ['sunrise','sunset'].flatMap(kind =>
    (forecast.daily?.[kind] || []).filter(Boolean).map(time => ({
      kind,date:Date.parse(time+'Z')-(forecast.utc_offset_seconds || 0)*1000,
      score:twilightQuality(forecast.hourly,time)
    })));
  const key = [mode,night,rain,snow,code,latitude,longitude,cover,lowCloud,midCloud,highCloud,visibility,
    ...twilightEvents.flatMap(event=>[event.date,event.score])].join('/');
  if (canvas.dataset.weather === key) return;
  canvas.dataset.weather = key;
  canvas.stop?.();
  const ctx = canvas.getContext('2d');
  const celestialCanvas = document.getElementById('celestial-sky');
  const celestialContext = celestialCanvas.getContext('2d');
  if (!ctx || !celestialContext) return;
  const colors = {
    clear: ['#11639e','#61b4da','#101e49','#354b78'],
    cloudy: ['#43627e','#8297a8','#162840','#374d63'],
    rain: ['#254561','#548396','#101f36','#315367'],
    snow: ['#567894','#9dbacc','#213654','#526781'],
    storm: ['#202940','#485671','#101729','#323857']
  };
  const palette = colors[mode];
  canvas.style.background = night
    ? `linear-gradient(${palette[2]},${palette[3]})`
    : `linear-gradient(${palette[0]},${palette[1]})`;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const particles = Array.from({length:180},()=>({
    x:Math.random(), y:Math.random(), z:.25+Math.random()*.75
  }));
  const clouds = document.createElement('canvas');
  clouds.width = 900;
  clouds.height = 360;
  const cloud = clouds.getContext('2d');
  const coverage = mode === 'clear' ? [0,16,45][code] || 0 : 100;
  for (let i=0; i<coverage; i++) {
    const x = Math.random()*900, y = Math.random()*270;
    const radius = 36+Math.random()*110;
    const gradient = cloud.createRadialGradient(x,y,0,x,y,radius);
    const tint = storm || night ? '139,162,202' : '237,247,255';
    gradient.addColorStop(0,`rgba(${tint},.14)`);
    gradient.addColorStop(1,`rgba(${tint},0)`);
    cloud.fillStyle = gradient;
    cloud.fillRect(x-radius,y-radius,radius*2,radius*2);
  }
  const fade = cloud.createLinearGradient(0,220,0,360);
  fade.addColorStop(0,'#fff');
  fade.addColorStop(1,'transparent');
  cloud.globalCompositeOperation = 'destination-in';
  cloud.fillStyle = fade;
  cloud.fillRect(0,0,clouds.width,clouds.height);
  let frame, minuteTimer, width, height, last = 0;
  // SunCalc 1.9 uses radians, with azimuth measured westward from south.
  const clamp = value => Math.max(0,Math.min(1,value));
  const degrees = radians => radians*180/Math.PI;
  const transmission = (1-clamp(cover))**1.35;
  const wet = rain || snow || storm;
  const clarity=skyClarity(cover,lowCloud,midCloud,highCloud,wet);
  const city = document.getElementById('city');
  const today = document.getElementById('today-range');
  const toolbar = document.querySelector('.toolbar');
  let astronomy, astronomyMinute, twilight, twilightLayer, title, obstacles;
  let celestialWidth=0, celestialHeight=0, celestialScale=0;

  function resizeCelestial() {
    const w=celestialCanvas.clientWidth, h=celestialCanvas.clientHeight;
    if (!w || !h) return;
    const scale=Math.min(devicePixelRatio,2);
    if (w !== celestialWidth || h !== celestialHeight || scale !== celestialScale) {
      celestialWidth=w;
      celestialHeight=h;
      celestialScale=scale;
      celestialCanvas.width=Math.round(w*scale);
      celestialCanvas.height=Math.round(h*scale);
      celestialContext.setTransform(scale,0,0,scale,0,0);
    }
    const bounds=celestialCanvas.getBoundingClientRect();
    const label=(today.hidden ? city : today).getBoundingClientRect();
    const controls=toolbar.getBoundingClientRect();
    const readings=document.querySelectorAll('.hero-location p:not(:empty),.current-reading-meta > *,#temperature,#condition,#hero-icon svg,#feels span,#today-stats .stat > *');
    const range=document.createRange();
    obstacles=[label,controls,city.getBoundingClientRect()];
    for (const reading of readings) {
      if (reading.matches('p')) {
        range.selectNodeContents(reading);
        obstacles.push(...range.getClientRects());
      } else obstacles.push(reading.getBoundingClientRect());
    }
    obstacles=obstacles.filter(r=>r.width && r.height).map(r=>({
      left:r.left-bounds.left,right:r.right-bounds.left,top:r.top-bounds.top,bottom:r.bottom-bounds.top
    }));
    const left=label.right-bounds.left+24, right=controls.left-bounds.left-24;
    title = left<=right
      ? {left,right,y:controls.top-bounds.top+controls.height/2}
      : {left:w*.56,right:w*.86,y:Math.max(label.bottom,controls.bottom)-bounds.top+20};
    if (astronomy) drawSunAndMoon(astronomy);
  }

  function drawCelestialSky() {
    const now = new Date();
    const minute = Math.floor(now.getTime()/60000);
    if (minute !== astronomyMinute) {
      astronomyMinute = minute;
      astronomy=skyBodies(now,latitude,longitude);
      const {sun,noon}=astronomy;
      const sunAltitude = degrees(sun.altitude);
      const daylight = clamp((sunAltitude+10)/14);
      const blend = (dark,light) => {
        const rgb = [1,3,5].map(i => Math.round(parseInt(dark.slice(i,i+2),16)*(1-daylight) +
          parseInt(light.slice(i,i+2),16)*daylight));
        return `rgb(${rgb.join(',')})`;
      };
      canvas.style.background = `linear-gradient(${blend(palette[2],palette[0])},${blend(palette[3],palette[1])})`;
      const nearest = twilightEvents.reduce((best,event) =>
        !best || Math.abs(event.date-now.getTime()) < Math.abs(best.date-now.getTime()) ? event : best,null);
      const event = nearest && Math.abs(nearest.date-now.getTime()) < 2*3600000 ? nearest : null;
      const fallback = (1-clamp(lowCloud))**1.4*(1-.55*clamp(midCloud))*(.55+.45*clamp(highCloud));
      twilight = twilightIntensity(sunAltitude,event?.score ?? fallback,lowCloud,wet);
      twilightLayer = twilight>.015 ? twilightSky(event ? event.kind==='sunrise' : now<noon,highCloud) : null;
      drawSunAndMoon(astronomy);
    }
    const sunAltitude = degrees(astronomy.sun.altitude);
    if (twilightLayer) {
      ctx.save();
      ctx.globalAlpha=Math.pow(twilight,.8);
      const extent=Math.max(300,(celestialHeight-25)*2.1);
      ctx.drawImage(twilightLayer,0,0,width,extent);
      ctx.restore();
    }
    if (sunAltitude < -6 && transmission > .03) {
      const horizon = Math.min(height*.43,390);
      ctx.fillStyle = `rgba(242,248,255,${transmission*.6*clamp((-sunAltitude-6)/8)})`;
      for (const star of particles) ctx.fillRect(star.x*width,star.y*horizon,star.z*1.5,star.z*1.5);
    }
  }

  function drawSunAndMoon(astronomy) {
    const ctx=celestialContext, width=celestialWidth, height=celestialHeight;
    if (!width || !height) return;
    ctx.clearRect(0,0,width,height);
    const bodies=skyLayout(astronomy,width,height,title,obstacles,clarity,visibility);
    drawSkyTracks(ctx,bodies,width,height,obstacles);
    drawSkyBodies(ctx,astronomy,bodies);
  }

  function paint(time) {
    const t = time/1000;
    ctx.clearRect(0,0,width,height);
    drawCelestialSky();
    if (coverage) {
      ctx.save();
      ctx.globalAlpha=1-.7*twilight;
      ctx.drawImage(clouds,-width*.15+width*.12*Math.sin(t*.055),-30,width*1.3,Math.min(height,480));
      ctx.restore();
    }
    if (storm) {
      const phase = t%12;
      if (phase < .8) {
        ctx.globalAlpha = .52*(1-phase/.8);
        ctx.fillStyle = '#b3c8ff66';
        ctx.fillRect(0,0,width,height);
        ctx.strokeStyle = '#e9efff';
        ctx.beginPath();
        const x = width*.68;
        ctx.moveTo(x,0);
        for (const [dx,y] of [[-22,42],[-16,39],[-41,76],[-25,71],[-57,126]]) ctx.lineTo(x+dx,y);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    if (rain || snow || storm) {
      for (const p of particles) {
        const flake = snow && (!rain || p.z < .65);
        const y = (p.y*height+t*(flake ? 32 : 320)*p.z)%height;
        const drift = flake ? 12*Math.sin(t+p.y*40) : -y*.17;
        const x = (p.x*width+drift+width)%width;
        if (flake) {
          ctx.fillStyle = `rgba(247,251,255,${p.z*.85})`;
          ctx.beginPath();
          ctx.arc(x,y,p.z*2,0,Math.PI*2);
          ctx.fill();
        } else {
          ctx.strokeStyle = `rgba(203,233,255,${p.z*.48})`;
          ctx.beginPath();
          ctx.moveTo(x,y);
          ctx.lineTo(x-2*p.z,y+12*p.z);
          ctx.stroke();
        }
      }
    }
  }
  function animate(time) {
    if (time-last >= 33) {
      paint(time);
      last = time;
    }
    frame = requestAnimationFrame(animate);
  }
  function resizeSky() {
    resizeCelestial();
    const scale = Math.min(devicePixelRatio,2);
    if (width === canvas.clientWidth && height === canvas.clientHeight &&
        canvas.width === Math.floor(width*scale) && canvas.height === Math.floor(height*scale)) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width*scale;
    canvas.height = height*scale;
    ctx.setTransform(scale,0,0,scale,0,0);
    paint(motion.matches ? 1000 : performance.now());
  }
  function updatePlayback() {
    cancelAnimationFrame(frame);
    clearTimeout(minuteTimer);
    if (document.hidden) return;
    if (motion.matches) {
      paint(1000);
      minuteTimer=setTimeout(updatePlayback,60000-Date.now()%60000);
    } else frame = requestAnimationFrame(animate);
  }
  const heroObserver = new ResizeObserver(() => {
    resizeCelestial();
    if (motion.matches) paint(1000);
  });
  for (const element of [celestialCanvas,city,today,toolbar,document.getElementById('today-stats')]) heroObserver.observe(element);
  window.addEventListener('resize',resizeSky);
  document.addEventListener('visibilitychange',updatePlayback);
  motion.addEventListener('change',updatePlayback);
  canvas.stop = () => {
    heroObserver.disconnect();
    clearTimeout(minuteTimer);
    cancelAnimationFrame(frame);
    window.removeEventListener('resize',resizeSky);
    document.removeEventListener('visibilitychange',updatePlayback);
    motion.removeEventListener('change',updatePlayback);
  };
  resizeSky();
  updatePlayback();
}
