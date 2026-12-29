// A missing preference is the original Weather Canvas appearance.
(() => {
  const picker = document.getElementById('skin-picker');
  const open = document.getElementById('choose-skin');
  const choices = [...picker.querySelectorAll('button:not([value=close])')];
  const key = 'weather-skin';
  function select(value) {
    const choice = choices.find(button => button.value === value) || choices[0];
    for (const button of choices) button.setAttribute('aria-pressed', String(button === choice));
    if (choice.value === 'native') delete document.documentElement.dataset.skin;
    else document.documentElement.dataset.skin = choice.value;
    document.getElementById('sky').refreshSkin?.();
  }
  let saved;
  try { saved = localStorage.getItem(key); } catch {}
  select(saved);
  open.onclick = () => {
    picker.showModal();
    picker.querySelector('[aria-pressed=true]').focus();
  };
  picker.onclick = e => { if (e.target === picker) picker.close(); };
  picker.querySelector('form').onsubmit = e => {
    const value = e.submitter?.value;
    if (!value || value === 'close') return;
    select(value);
    try {
      if (value === 'native') localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {}
  };
})();

// Tint the calculated sky, keeping the solar cycle, cloud lighting and visibility.
function skinPalette(skin, palette, weather, altitude) {
  if (!skin) return palette;
  const blend = (a, b, f) => a.map((v,i) => Math.round(v + f * (b[i] - v)));
  const {daylight, top, middle, horizon, rim, shadow} = palette;
  if (skin === 'obsidian') {
    const charcoal = (rgb, amount) => {
      const l = Math.round((rgb[0] + rgb[1] + rgb[2]) / 3 * amount);
      return [l, l, l + 1];
    };
    return {...palette, top:charcoal(top,.025), middle:charcoal(middle,.06),
      horizon:charcoal(horizon,.18), base:[0,0,0], shadow:charcoal(shadow,.12), rim:charcoal(rim,.37)};
  }
  const jade = skin === 'jade', iris = skin === 'iris';
  const overcast = Math.max(weather.dim, weather.haze, weather.wet ? .85 : 0);
  const warmth = (1 - smoothSkyFade(Math.abs(altitude), 1, 16)) * (1 - overcast * .8);
  const zenith = iris ? [45,36,94] : jade ? [194,221,212] : [127,202,239];
  const noon = iris ? [119,86,161] : jade ? [248,242,215] : [215,243,255];
  const sunset = iris ? [255,141,149] : [255,216,160];
  const night = iris ? [24,16,60] : jade ? [16,50,51] : [13,43,72];
  const day = blend(zenith, jade ? [192,204,198] : [143,168,188], overcast * .52);
  const tintedTop = blend(night, day, daylight);
  const edge = blend(night, blend(noon,sunset,warmth), Math.min(1,daylight * 1.6));
  const amount = (iris ? .82 : .88) - .15 * overcast;
  return {...palette, top:blend(top,tintedTop,amount),
    middle:blend(middle,blend(tintedTop,edge,.58),amount),
    horizon:blend(horizon,edge,amount), shadow:blend(shadow,tintedTop,.62),
    rim:blend(rim,edge,.23), base:night};
}

function nextSolarLabel(events, now) {
  const next = events.find(event => event.date > now);
  if (!next) return '';
  const minutes = Math.ceil((next.date - now) / 60000);
  const hours = Math.floor(minutes / 60);
  const duration = [hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟'].filter(Boolean);
  return '距' + (next.kind === 'sunrise' ? '日出 ' : '日落 ') + duration.join(' ');
}

// Use the existing cloud/rain clock. Only the highlights on open water move.
function drawSeaRipples(ctx, width, horizon, t, wind, drift, daylight) {
  const span = Math.min(640, width);
  const breeze = Math.min(1, wind / 9);
  ctx.save();
  ctx.translate((width - span) / 2, horizon);
  ctx.strokeStyle = '#faffff';
  ctx.globalAlpha = .08 + .45 * daylight;
  ctx.lineWidth = .6 + breeze * .55;
  ctx.beginPath();
  for (let i = 0; i < 58; i++) {
    const phase = i * 2.7 + t * (.8 + breeze) * (1 + i % 4 * .13);
    const x = span * (.03 + (i * 37 % 58) / 86) + Math.sin(phase) * 7 * drift;
    const y = 3 + i % 19 + Math.cos(phase) * (1 + breeze);
    const half = (1.5 + breeze * 2) * (1 + Math.cos(phase * 1.6));
    ctx.moveTo(x - half, y);
    ctx.lineTo(x + half, y);
  }
  ctx.stroke();
  ctx.restore();
}

// Build only the selected landscape. Keep drawing work out of the animation loop.
function skinLandscape(skin, weather, palette, width, reflection) {
  if (!width || !skin || skin === 'obsidian') return null;
  // A 412-unit central illustration with panoramic extensions on wide screens.
  // Its waterline at y=170 aligns with the celestial horizon, 21px above the stats.
  const span = 412 * Math.max(1, width / 640);
  const margin = (span - 412) / 2;
  const sunX = reflection === null ? null : reflection * span / width - margin;
  const layer = document.createElement('canvas');
  layer.width = Math.min(2400, Math.round(2 * span));
  layer.height = 520;
  const ctx = layer.getContext('2d');
  ctx.scale(layer.width / span,2);
  ctx.translate(margin,0);
  let seed = 457;
  const random = () => (seed = (Math.imul(1664525,seed) + 1013904223) >>> 0) / 4294967296;
  const {daylight, stars} = palette;
  const {haze, wet, snow, wind, dim} = weather;
  function gradient(y1,y2,...colors) {
    const fill = ctx.createLinearGradient(0,y1,0,y2);
    colors.forEach((color,i) => fill.addColorStop(i/(colors.length-1),color));
    return fill;
  }
  function shape(d,fill) {
    ctx.fillStyle = fill;
    ctx.fill(new Path2D(d));
  }
  function mist(x,y,w,h,color) {
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(w,h);
    const glow = ctx.createRadialGradient(0,0,0,0,0,1);
    glow.addColorStop(0,color);
    glow.addColorStop(1,color.slice(0,7)+'00');
    ctx.fillStyle = glow;
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();
  }
  function birds() {
    if (wet || haze > .65 || daylight < .42) return;
    for (const [x,y,size] of [[208,74,5],[225,61,4],[234,72,3],[250,55,2]]) {
      ctx.save();
      ctx.translate(x,y);
      ctx.scale(size,size);
      ctx.rotate(-.25);
      shape('M-1 -.3Q-.24 -.25 0 .23Q.14 -.24 1 -.18Q.37 -.12 0 .48Q-.33 -.02 -1 -.3','#315667');
      ctx.restore();
    }
  }
  function ridge(points, variance, color, fade, forest = false) {
    const line = new Path2D();
    if (margin) {
      const left = points[0][1], right = points.at(-1)[1];
      points = [[-margin,left],[-margin*.55,left-16],...points,[414+margin*.6,right+28],[414+margin,right]];
    }
    line.moveTo(-margin,260);
    const edge = [];
    function segment(x,y,u,v,roughness) {
      if (u-x < .6) {
        line.lineTo(x,y);
        edge.push([x,y]);
        return;
      }
      const mid = (x+u)/2, peak = (y+v)/2 + (random()-.5)*roughness;
      segment(x,y,mid,peak,roughness*.58);
      segment(mid,peak,u,v,roughness*.58);
    }
    for (let i=1;i<points.length;i++) segment(...points[i-1],...points[i],variance);
    line.lineTo(414+margin,260);
    line.closePath();
    ctx.fillStyle = gradient(Math.min(...points.map(p=>p[1])),242,color,fade);
    ctx.fill(line);
    if (snow) {
      ctx.strokeStyle = '#e9f6ffb3';
      ctx.lineWidth = 3;
      ctx.stroke(line);
    }
    if (!forest) return;
    const pine = new Path2D('M0 -1L.09 -.62L.044 -.63L.16 -.35L.08 -.36L.21 0L-.16 0L-.08 -.36L-.15 -.33L-.045 -.63L-.09 -.6Z');
    ctx.fillStyle = color;
    for (const [x,y] of edge) {
      if (random() > .24) continue;
      const size = (3 + random()**2 * 18) * (.18 + Math.min(1,((x-210)/205)**2));
      ctx.save();
      ctx.translate(x,y+1);
      ctx.scale(size,size);
      ctx.fill(pine);
      ctx.restore();
    }
  }
  function mountainScene() {
    if (skin === 'jade') {
      birds();
      ridge([[0,136],[88,174],[151,167],[211,131],[282,171],[360,142],[414,103]],15,'#a5b8a3','#fbecd5');
      mist(277,166,205,32,'#fff5d6eb');
      ridge([[0,175],[67,186],[163,169],[203,152],[266,183],[301,181],[350,158],[414,121]],13,'#6b9990','#f2edd8');
      mist(246,183,154,17,'#fffbe3f0');
      ridge([[0,188],[68,203],[147,209],[205,190],[270,194],[322,170],[371,164],[414,150]],11,'#3f756e','#b7d0bd');
      mist(202,202,212,16,'#fef6e1eb');
      ridge([[0,210],[62,220],[148,225],[260,218],[332,201],[389,183],[414,170]],10,'#255455','#a7c4b4',true);
    } else {
      ctx.globalAlpha = stars;
      for (let i=0;i<260;i++) {
        const x = random()*span - margin;
        mist(x,190-x*.54+(random()-.5)*48,random()*34+5,random()*12+3,'#c8aaff13');
      }
      ctx.fillStyle = '#ffefffc9';
      for (let i=0;i<630;i++) {
        const x = random()*span - margin, r = random()**4 + .24;
        ctx.fillRect(x,190-x*.54+(random()+random()-1)*58,r,r);
      }
      ctx.globalAlpha = 1;
      ridge([[0,154],[102,201],[161,174],[196,145],[225,172],[248,149],[286,167],[318,163],[370,130],[414,123]],19,'#635187','#dfa4be');
      ridge([[0,179],[94,199],[176,174],[212,190],[244,170],[274,186],[317,174],[340,164],[385,151],[414,140]],14,'#413665','#95658e');
      mist(287,192,149,21,'#ffa1a784');
      ridge([[0,178],[73,205],[158,211],[207,196],[247,199],[307,207],[357,179],[414,171]],10,'#25254e','#50406e',true);
      ridge([[0,178],[70,207],[151,215],[213,221],[320,214],[393,188],[414,163]],7,'#151833','#242348',true);
    }
  }
  function coast() {
    birds();
    shape('M-800 157L-206 157L-149 173L-97 159L-68 119L0 136L44 147L110 162L162 171H-800Z M304 171L346 151L363 147L412 121L446 138L502 129L576 159H2000V171Z','#85acba');
    ctx.fillStyle = gradient(170,245,'#458fae','#62c4ce','#168eac','#0c6992');
    ctx.fillRect(-margin,170,span,90);
    const reflection = sunX != null && !wet;
    if (reflection) mist(sunX,172,60,98,'#ffe497cd');
    for (let i=0;i<Math.min(4200,span*3);i++) {
      const x = random()*span - margin, y = random()**1.4*78;
      const glint = reflection && Math.abs(x-sunX) < (8+y*.45)*random();
      ctx.fillStyle = glint ? '#fff2becc' : random()>.45 ? '#ffffff55' : '#07598433';
      ctx.fillRect(x,170+y,1+random()**3*15,(.35+random()*.52)*(1+Math.min(1,wind/10)));
    }
    if (!wet && daylight > .42) {
      shape('M185 185H206L203 188H190Z','#1f4b68');
      shape('M195 164V183H186Q191 179 195 164M197 169L204 183H197Z','#fff9e2');
    }
    shape('M306 194L328 178L342 165L383 159L412 152V218L379 200L355 198Z','#21566d');
    shape('M330 177L352 162L371 161L390 154L412 151V168L370 172Z',snow?'#eef9ff':'#478873');
    shape('M336 184L371 172L354 195H316Z M375 190L412 178V216L377 202Z','#183d57');
    shape('M302 194L332 193L365 199L315 196Z M360 203L386 202L412 211L412 214Z','#e1ffff');
    if (margin) {
      shape('M410 153L441 165L481 161L499 180L528 188L583 194L620 211L685 219L730 239H410Z','#20536a');
      shape('M410 180L459 171L492 188L529 190L560 211L687 224L768 242H410Z','#1c3f55');
      shape('M410 151L438 153L457 162L489 161L508 184L480 171L451 168L410 168Z',snow?'#eef9ff':'#478873');
    }
    ctx.save();
    ctx.translate(378,162);
    shape('M-12 -11H-28V4H-9Z','#f7ead3');
    shape('M-30 -8L-24 -15L-9 -16L-6 -9Z','#a7453e');
    shape('M-24 -6H-20V0H-24ZM-17 -6H-14V-2H-17Z','#2c4a5a');
    shape('M-10 0L-5.5 -52H5.5L10 0Z',gradient(-52,0,'#fffff8','#ead9c3'));
    shape('M-8.3 -18L-7.4 -30H7.4L8.3 -18Z M-6.8 -39L-6 -49H6L6.8 -39Z','#d85138');
    shape('M1 -52H6L10 0H1Z','#20456142');
    shape('M-2.5 0V-10Q0 -14 2.5 -10V0Z M-1 -34h2v4h-2Z M-1 -45h2v4h-2Z','#133751');
    shape('M-8 -50H8L7 -53H-7Z M-5 -53V-64L0 -68L5 -64V-53Z','#133451');
    shape('M-7 -63L0 -69L7 -63Z','#bc4034');
    ctx.strokeStyle = '#0f3f51';
    ctx.stroke(new Path2D('M0 -68V-73M-8 -52V-56H8V-52M-6 -56V-53M6 -56V-53'));
    shape('M-3.5 -61.5H3.5V-56H-3.5Z','#ffe597');
    ctx.restore();
  }

  if (skin === 'sea') coast();
  else mountainScene();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = 'rgba(7,20,45,' + (.68*(1-daylight)+.19*dim) + ')';
  ctx.fillRect(-margin,0,span,260);
  ctx.globalCompositeOperation = 'source-over';
  if (skin === 'sea') {
    mist(378,103,14,14,'#ffcb79bb');
    if (daylight < .5) {
      shape('M378 103L270 117L270 90Z','#ffe5ac1c');
      mist(378,103,27,27,'#ffca7166');
    }
  }
  if (haze > 0) {
    ctx.globalAlpha = haze;
    mist(231,166,392,122,daylight > .4 ? '#e0ecedde' : '#7e8d9aba');
    ctx.globalAlpha = 1;
  }
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = gradient(191,248,'#000','#0000');
  ctx.fillRect(-margin,0,span,260);
  return layer;
}
