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
    return null;
  }
  const past=side(-1), future=side(1);
  // No horizon crossing during polar day or a circumpolar lunar passage.
  if (!past || !future) return null;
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

function drawSkyTrack(ctx, passage, peak, width, height, title, obstacles, center, day) {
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
  const color=day ? '#ffe8ae' : '#c7e2ff';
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
    ctx.globalAlpha=opacity*(future ? .38 : .5);
    ctx.setLineDash(future ? [.8,4] : []);
    ctx.beginPath();
    ctx.moveTo(center.x,center.y);
    const step=future ? 1 : -1;
    for (let i=index+step;points[i];i+=step) ctx.lineTo(points[i].x,points[i].y);
    ctx.stroke();
  }
  // Dim only the track behind the readings, before drawing the disc.
  ctx.globalCompositeOperation='destination-out';
  ctx.globalAlpha=.74;
  for (const r of obstacles) ctx.fillRect(r.left-2,r.top-2,r.right-r.left+4,r.bottom-r.top+4);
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

function drawSolarDisc(ctx, altitude) {
  const low = altitude<9;
  const radius=12+2*Math.max(0,1-altitude/10);
  const halo=ctx.createRadialGradient(0,0,radius-1,0,0,radius*3.9);
  halo.addColorStop(0,low ? '#ffad6ec2' : '#fff6cbba');
  halo.addColorStop(.21,'#ffe4a950');
  halo.addColorStop(.56,'#fff2b818');
  halo.addColorStop(1,'#fff5c700');
  drawOrb(ctx,radius*3.9,halo);
  const disc=ctx.createRadialGradient(-2,-3,1,0,0,radius);
  disc.addColorStop(0,'#fffef9');
  disc.addColorStop(.78,low ? '#ffe9aa' : '#fffbe1');
  disc.addColorStop(1,low ? '#ffc580' : '#fff3b4');
  drawOrb(ctx,radius,disc);
}

function drawLunarDisc(ctx, sun, moon, fraction) {
  const radius=16;
  const glow=ctx.createRadialGradient(0,0,radius,0,0,53);
  glow.addColorStop(0,'#d0e5ff55');
  glow.addColorStop(.34,'#b2d3ff1c');
  glow.addColorStop(1,'#a6c8ff00');
  ctx.save();
  ctx.globalAlpha*=Math.sqrt(fraction);
  drawOrb(ctx,53,glow);
  ctx.restore();
  const shadow=ctx.createRadialGradient(-4,-5,0,0,0,radius);
  shadow.addColorStop(0,'#425775');
  shadow.addColorStop(1,'#1b3050');
  drawOrb(ctx,radius,shadow);
  // Point the bright limb toward the Sun in the observer's local sky.
  const delta=sun.azimuth-moon.azimuth;
  const across=Math.cos(sun.altitude)*Math.sin(delta);
  const up=Math.sin(sun.altitude)*Math.cos(moon.altitude)-
    Math.cos(sun.altitude)*Math.sin(moon.altitude)*Math.cos(delta);
  ctx.rotate(Math.atan2(-up,across));
  const lit=ctx.createRadialGradient(5,-2,1,0,0,radius);
  lit.addColorStop(0,'#fffef0');
  lit.addColorStop(.78,'#f4eed8');
  lit.addColorStop(1,'#d5d6cb');
  const half=Math.PI/2, terminator=radius*(1-2*fraction);
  ctx.beginPath();
  ctx.arc(0,0,radius,-half,half);
  if (Math.abs(terminator)<.01) ctx.lineTo(0,-radius);
  else ctx.ellipse(0,0,Math.abs(terminator),radius,0,half,-half,terminator>0);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle=lit;
  ctx.fill();
  for (const [x,y,r] of [[6,-6,4],[-4,-5,5],[2,-1,3],[-7,3,3],[9,5,2],[-2,8,2]]) {
    const sea=ctx.createRadialGradient(x,y,0,x,y,r);
    sea.addColorStop(0,'#7b829532');
    sea.addColorStop(1,'#7b829500');
    ctx.fillStyle=sea;
    ctx.fillRect(x-r,y-r,2*r,2*r);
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
  const twilightEvents = ['sunrise','sunset'].flatMap(kind =>
    (forecast.daily?.[kind] || []).filter(Boolean).map(time => ({
      kind,date:Date.parse(time+'Z')-(forecast.utc_offset_seconds || 0)*1000,
      score:twilightQuality(forecast.hourly,time)
    })));
  const key = [mode,night,rain,snow,code,latitude,longitude,cover,lowCloud,midCloud,highCloud,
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
      const sun = SunCalc.getPosition(now,latitude,longitude);
      const moon = SunCalc.getMoonPosition(now,latitude,longitude);
      const illumination = SunCalc.getMoonIllumination(now);
      const noon = SunCalc.getTimes(now,latitude,longitude).solarNoon;
      const peak = SunCalc.getPosition(noon,latitude,longitude).altitude;
      const day=sun.altitude>=0;
      const passage=transmission>.03 && (day || (moon.altitude>0 && illumination.fraction>.015))
        ? skyPassage(now,latitude,longitude,day) : null;
      astronomy = {sun,moon,illumination,peak,passage};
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

  function drawSunAndMoon({sun,moon,illumination,peak,passage}) {
    const ctx=celestialContext, width=celestialWidth, height=celestialHeight;
    if (!width || !height) return;
    ctx.clearRect(0,0,width,height);
    if (transmission<=.03) return;
    const day=sun.altitude>=0;
    if (!day && (moon.altitude<=0 || illumination.fraction<=.015)) return;
    const body=passage ? passage.samples[passage.index] : day ? sun : moon;
    const maxAltitude=day ? peak : Math.PI/2;
    const point=skyPoint(body,maxAltitude,width,height,title);
    const center=clearSkyPoint(point,width,height,obstacles,day ? 14 : 16);
    ctx.save();
    ctx.globalAlpha=transmission*(wet ? .12 : 1)*(!day ? clamp(-degrees(sun.altitude)/6) : 1);
    if (passage) drawSkyTrack(ctx,passage,maxAltitude,width,height,title,obstacles,center,day);
    ctx.translate(center.x,center.y);
    if (day) drawSolarDisc(ctx,degrees(sun.altitude));
    else drawLunarDisc(ctx,sun,moon,illumination.fraction);
    ctx.restore();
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
