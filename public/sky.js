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
      date:Date.parse(time+'Z')-(forecast.utc_offset_seconds || 0)*1000,
      score:twilightQuality(forecast.hourly,time)
    })));
  const key = [mode,night,rain,snow,code,latitude,longitude,cover,lowCloud,midCloud,highCloud,
    ...twilightEvents.map(event=>event.score)].join('/');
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
  let frame, width, height, last = 0;
  // SunCalc 1.9 uses radians, with azimuth measured westward from south.
  const clamp = value => Math.max(0,Math.min(1,value));
  const degrees = radians => radians*180/Math.PI;
  let astronomy, astronomyMinute;
  let celestialWidth=0, celestialHeight=0, celestialScale=0;
  function resizeCelestial() {
    const w=celestialCanvas.clientWidth, h=celestialCanvas.clientHeight;
    const scale=Math.min(devicePixelRatio,2);
    if (w === celestialWidth && h === celestialHeight && scale === celestialScale) return;
    celestialWidth=w;
    celestialHeight=h;
    celestialScale=scale;
    celestialCanvas.width=Math.round(w*scale);
    celestialCanvas.height=Math.round(h*scale);
    celestialContext.setTransform(scale,0,0,scale,0,0);
  }
  function drawCelestialSky() {
    const now = new Date();
    const minute = Math.floor(now.getTime()/60000);
    if (minute !== astronomyMinute) {
      astronomyMinute = minute;
      const sun = SunCalc.getPosition(now,latitude,longitude);
      const moon = SunCalc.getMoonPosition(now,latitude,longitude);
      const illumination = SunCalc.getMoonIllumination(now);
      astronomy = {sun,moon,illumination};
      const sunAltitude = degrees(sun.altitude);
      const daylight = clamp((sunAltitude+10)/14);
      const blend = (dark,light) => {
        const rgb = [1,3,5].map(i => Math.round(parseInt(dark.slice(i,i+2),16)*(1-daylight) +
          parseInt(light.slice(i,i+2),16)*daylight));
        return `rgb(${rgb.join(',')})`;
      };
      canvas.style.background = `linear-gradient(${blend(palette[2],palette[0])},${blend(palette[3],palette[1])})`;
    }
    const {sun,moon,illumination} = astronomy;
    const sunAltitude = degrees(sun.altitude);
    const horizon = Math.min(height*.43,390);
    const xFor = body => width*(.5+.36*Math.sin(body.azimuth));

    const transmission = (1-clamp(cover))**1.35;
    const weatherLight = rain || snow || storm ? .12 : 1;
    const twilightLight = (1-clamp(lowCloud))**1.4*(1-.55*clamp(midCloud))*(.55+.45*clamp(highCloud));
    const nearest = twilightEvents.reduce((best,event) =>
      !best || Math.abs(event.date-now.getTime()) < Math.abs(best.date-now.getTime()) ? event : best,null);
    const quality = nearest && Math.abs(nearest.date-now.getTime()) < 2*3600000 ? nearest.score : null;
    const strength = quality === null ? twilightLight : .14 + .86*quality;
    const twilight = clamp((sunAltitude+11)/6)*clamp((10-sunAltitude)/8)*strength*weatherLight;
    if (twilight > 0) {
      const glow = ctx.createRadialGradient(xFor(sun),horizon,0,xFor(sun),horizon,Math.max(width*.9,230));
      glow.addColorStop(0,`rgba(255,156,100,${twilight*.7})`);
      glow.addColorStop(.42,`rgba(239,125,134,${twilight*.35})`);
      glow.addColorStop(1,'#de8cc500');
      ctx.fillStyle = glow;
      ctx.fillRect(0,0,width,height);
    }
    if (sunAltitude < -6 && transmission > .03) {
      ctx.fillStyle = `rgba(242,248,255,${transmission*.6*clamp((-sunAltitude-6)/8)})`;
      for (const star of particles) ctx.fillRect(star.x*width,star.y*horizon,star.z*1.5,star.z*1.5);
    }
    resizeCelestial();
    drawSunAndMoon(astronomy,transmission,weatherLight);
  }

  function drawSunAndMoon({sun,moon,illumination},transmission,weatherLight) {
    const ctx=celestialContext, width=celestialWidth, height=celestialHeight;
    if (!width || !height) return;
    ctx.clearRect(0,0,width,height);
    const sunAltitude=degrees(sun.altitude);
    const xFor=body=>width*(.5+.36*Math.sin(body.azimuth));
    const horizon=Math.max(20,height-24);
    const yFor=body=>horizon-(horizon-20)*clamp(degrees(body.altitude)/90);
    if (sunAltitude > -.3 && transmission > .03) {
      const x=xFor(sun), y=yFor(sun);
      const glow=ctx.createRadialGradient(x,y,0,x,y,130);
      glow.addColorStop(0,`rgba(255,243,199,${transmission*weatherLight})`);
      glow.addColorStop(.11,`rgba(255,243,199,${transmission*weatherLight})`);
      glow.addColorStop(.17,`rgba(255,212,128,${transmission*.6*weatherLight})`);
      glow.addColorStop(1,'#ffe99c00');
      ctx.fillStyle=glow;
      ctx.fillRect(0,0,width,height);
    }
    if (sunAltitude < 0 && degrees(moon.altitude) > 0 && illumination.fraction > .015 && transmission > .03) {
      const x=xFor(moon), y=yFor(moon), radius=15;
      const glow=ctx.createRadialGradient(x,y,0,x,y,68);
      glow.addColorStop(0,`rgba(219,233,255,${transmission*illumination.fraction*.36})`);
      glow.addColorStop(1,'#dbe9ff00');
      ctx.fillStyle=glow;
      ctx.fillRect(0,0,width,height);
      ctx.save();
      ctx.translate(x,y);
      ctx.globalAlpha=transmission*weatherLight;
      ctx.fillStyle='#263b57';
      ctx.beginPath();
      ctx.arc(0,0,radius,0,Math.PI*2);
      ctx.fill();
      // Trace the illuminated limb and the phase-dependent terminator.
      ctx.rotate(illumination.angle-moon.parallacticAngle-Math.PI/2);
      ctx.fillStyle='#fff3d8';
      ctx.beginPath();
      ctx.arc(0,0,radius,-Math.PI/2,Math.PI/2);
      const terminator=radius*(1-2*illumination.fraction)*4/3;
      ctx.bezierCurveTo(terminator,radius,terminator,-radius,0,-radius);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function paint(time) {
    const t = time/1000;
    ctx.clearRect(0,0,width,height);
    drawCelestialSky();
    if (coverage) {
      ctx.drawImage(clouds,-width*.15+width*.12*Math.sin(t*.055),-30,width*1.3,Math.min(height,480));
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
    if (motion.matches) paint(1000);
    if (!motion.matches && !document.hidden) frame = requestAnimationFrame(animate);
  }
  const heroObserver = new ResizeObserver(() => {
    resizeCelestial();
    if (astronomy) drawSunAndMoon(astronomy,(1-clamp(cover))**1.35,rain || snow || storm ? .12 : 1);
  });
  heroObserver.observe(celestialCanvas);
  window.addEventListener('resize',resizeSky);
  document.addEventListener('visibilitychange',updatePlayback);
  motion.addEventListener('change',updatePlayback);
  canvas.stop = () => {
    heroObserver.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('resize',resizeSky);
    document.removeEventListener('visibilitychange',updatePlayback);
    motion.removeEventListener('change',updatePlayback);
  };
  resizeSky();
  updatePlayback();
}
