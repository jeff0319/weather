function updateSky(current) {
  const code = current.weather_code;
  const storm = code >= 95;
  const snow = current.snowfall > 0 || (code >= 71 && code <= 77) || code === 85 || code === 86;
  const rain = current.rain > 0 || current.showers > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82);
  const mode = storm ? 'storm' : snow ? 'snow' : rain ? 'rain' : code >= 3 ? 'cloudy' : 'clear';
  const canvas = document.getElementById('sky');
  const night = !current.is_day;
  const key = [mode,night,rain,snow,code].join('/');
  if (canvas.dataset.weather === key) return;
  canvas.dataset.weather = key;
  canvas.stop?.();
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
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
  function paint(time) {
    const t = time/1000;
    ctx.clearRect(0,0,width,height);
    if (mode === 'clear') {
      if (night) {
        for (const star of particles) {
          ctx.fillStyle = `rgba(242,248,255,${star.z*(.55+.25*Math.sin(t+star.x*60))})`;
          ctx.fillRect(star.x*width,star.y*height,star.z*1.5,star.z*1.5);
        }
      }
      const x = width*.66, y = 54;
      const glow = ctx.createRadialGradient(x,y,0,x,y,135+6*Math.sin(t*.6));
      glow.addColorStop(0,night ? '#eff6ff' : '#fffde2');
      glow.addColorStop(night ? .06 : .11,night ? '#ddeaff' : '#fff9cf');
      glow.addColorStop(.16,night ? '#b0cbff52' : '#ffe99c9c');
      glow.addColorStop(1,'#ffffff00');
      ctx.fillStyle = glow;
      ctx.fillRect(0,0,width,height);
    }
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
  window.addEventListener('resize',resizeSky);
  document.addEventListener('visibilitychange',updatePlayback);
  motion.addEventListener('change',updatePlayback);
  canvas.stop = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('resize',resizeSky);
    document.removeEventListener('visibilitychange',updatePlayback);
    motion.removeEventListener('change',updatePlayback);
  };
  resizeSky();
  updatePlayback();
}
