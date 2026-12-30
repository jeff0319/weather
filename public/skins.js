// Skin & tone registry: each skin owns its scene/layout and a small curated set of compatible tones.
const SKIN_TONES = {
  jade: { default: 'celadon', list: ['celadon', 'oat', 'apricot'] },
  iris: { default: 'dusk', list: ['dusk', 'indigo'] },
  sea: { default: 'clear', list: ['clear', 'salt'] },
  obsidian: { default: 'amber', list: ['amber', 'silver'] },
};

function resolveSkinTone(skin, tone) {
  const cfg = SKIN_TONES[skin];
  if (!cfg) return null;
  return cfg.list.includes(tone) ? tone : cfg.default;
}

// A missing preference is the original Weather Canvas appearance.
(() => {
  const picker = document.getElementById('skin-picker');
  const open = document.getElementById('choose-skin');
  if (!picker || !open) return;
  const items = [...picker.querySelectorAll('.skin-item')];
  const skinButtons = [...picker.querySelectorAll('.skin-choice')];
  const toneButtons = [...picker.querySelectorAll('.tone-choice')];
  const skinKey = 'weather-skin';
  const tonesKey = 'weather-skin-tones';

  let savedTones = {};
  let previousSky;
  function fadeSky() {
    const sky = document.getElementById('sky');
    if (!sky?.refreshSkin || !sky.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Snapshot just the visible landscape, never the chart or the entire document.
    previousSky?.remove();
    const layer = document.createElement('canvas');
    layer.width = sky.clientWidth;
    layer.height = Math.min(470, sky.clientHeight);
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;inset:0 0 auto;pointer-events:none;mask-image:linear-gradient(#000 200px,transparent)';
    layer.style.background = sky.style.background;
    layer.getContext('2d')?.drawImage(sky, 0, 0, layer.width, sky.clientHeight);
    sky.after(layer);
    previousSky = layer;
    layer.animate([{opacity:1}, {opacity:0}], {duration:300, easing:'ease-out'}).onfinish = () => {
      layer.remove();
      if (previousSky === layer) previousSky = null;
    };
  }
  function sizePreview() {
    const hero = document.querySelector('.hero');
    if (hero) picker.style.setProperty('--preview-height', Math.ceil(hero.getBoundingClientRect().bottom + 8) + 'px');
  }
  try {
    const raw = JSON.parse(localStorage.getItem(tonesKey) || '{}');
    if (raw && typeof raw === 'object') savedTones = raw;
  } catch {}

  function saveState(skin, tone) {
    try {
      if (skin === 'native') localStorage.removeItem(skinKey);
      else localStorage.setItem(skinKey, skin);
      if (tone) {
        savedTones[skin] = tone;
        localStorage.setItem(tonesKey, JSON.stringify(savedTones));
      }
    } catch {}
  }

  function applySelection(skinValue, toneValue, persist = false) {
    const skinBtn = skinButtons.find(button => button.dataset.skinValue === skinValue) || skinButtons[0];
    const skin = skinBtn.dataset.skinValue;
    const tone = resolveSkinTone(skin, toneValue ?? savedTones[skin]);
    if (persist && (document.documentElement.dataset.skin !== skin || document.documentElement.dataset.tone !== tone)) fadeSky();

    for (const item of items) {
      const itemSkin = item.dataset.skinItem;
      const isCurrent = itemSkin === skin;
      item.classList.toggle('is-active', isCurrent);
      const itemTone = resolveSkinTone(itemSkin, isCurrent ? tone : savedTones[itemSkin]);
      if (itemTone) item.dataset.activeTone = itemTone;
      const tonesEl = item.querySelector('.skin-tones');
      if (tonesEl) tonesEl.hidden = !isCurrent;
    }
    for (const button of skinButtons) {
      button.setAttribute('aria-pressed', String(button === skinBtn));
    }
    for (const button of toneButtons) {
      const active = button.dataset.skinValue === skin && button.dataset.toneValue === tone;
      button.setAttribute('aria-pressed', String(active));
    }

    if (skin === 'native') {
      delete document.documentElement.dataset.skin;
      delete document.documentElement.dataset.tone;
    } else {
      document.documentElement.dataset.skin = skin;
      if (tone) document.documentElement.dataset.tone = tone;
      else delete document.documentElement.dataset.tone;
    }

    if (persist) saveState(skin, tone);
    document.getElementById('sky')?.refreshSkin?.();
    if (picker.open) sizePreview();
  }

  let savedSkin;
  try { savedSkin = localStorage.getItem(skinKey); } catch {}
  applySelection(savedSkin, undefined, false);

  open.onclick = () => {
    sizePreview();
    picker.showModal();
  };
  picker.onclick = e => { if (e.target === picker) picker.close(); };
  picker.querySelector('.skin-picker-close')?.addEventListener('click', () => picker.close());

  for (const button of skinButtons) {
    button.addEventListener('click', () => {
      const nextSkin = button.dataset.skinValue;
      const wasActive = button.getAttribute('aria-pressed') === 'true';
      applySelection(nextSkin, savedTones[nextSkin], true);
      // Native has no sub-tones; close right away. Skins with tones stay open for live tone preview,
      // and clicking the already-selected skin row again closes the dialog.
      if (!SKIN_TONES[nextSkin] || wasActive) picker.close();
    });
  }

  for (const button of toneButtons) {
    button.addEventListener('click', () => {
      applySelection(button.dataset.skinValue, button.dataset.toneValue, true);
    });
  }
})();

// Estimate the brightness behind the text from the tinted sky, including
// twilight's darker upper band. Avoid reading pixels back from the canvas.
function useDarkSkyText(skin, palette, twilight) {
  if (skin !== 'jade' && skin !== 'sea') return false;
  const brightness = ([r,g,b]) => .213*r + .715*g + .072*b;
  const sky = .55 * brightness(palette.top) + .45 * brightness(palette.middle);
  const wash = Math.pow(twilight, .8);
  return sky * (1 - wash) + 96 * wash > 147;
}

// Sky palette lookup per skin & tone.
const SKIN_SKY_PALETTES = {
  jade: {
    celadon: {
      zenith: [198, 222, 214], noon: [250, 245, 223], sunset: [255, 218, 166],
      night: [18, 49, 49], overcast: [194, 206, 200], amount: .88,
    },
    oat: {
      zenith: [212, 224, 215], noon: [250, 243, 224], sunset: [255, 214, 164],
      night: [31, 44, 38], overcast: [214, 215, 204], amount: .88,
    },
    apricot: {
      zenith: [228, 221, 212], noon: [253, 244, 227], sunset: [255, 206, 158],
      night: [44, 34, 28], overcast: [222, 213, 202], amount: .88,
    },
  },
  sea: {
    clear: {
      zenith: [127, 202, 239], noon: [215, 243, 255], sunset: [255, 216, 160],
      night: [13, 43, 72], overcast: [143, 168, 188], amount: .88,
    },
    salt: {
      zenith: [188, 214, 227], noon: [247, 241, 229], sunset: [254, 218, 174],
      night: [22, 44, 60], overcast: [194, 204, 210], amount: .88,
    },
  },
  iris: {
    dusk: {
      zenith: [45, 36, 94], noon: [119, 86, 161], sunset: [255, 141, 149],
      night: [24, 16, 60], overcast: [143, 168, 188], amount: .82,
    },
    indigo: {
      zenith: [28, 44, 86], noon: [78, 108, 160], sunset: [232, 164, 154],
      night: [13, 24, 52], overcast: [124, 144, 172], amount: .84,
    },
  },
};

// Tint the calculated sky, keeping the solar cycle, cloud lighting and visibility.
function skinPalette(skin, palette, weather, altitude, tone) {
  if (!skin) return palette;
  const resolvedTone = resolveSkinTone(skin, tone ?? document.documentElement.dataset.tone);
  const blend = (a, b, f) => a.map((v, i) => Math.round(v + f * (b[i] - v)));
  const { daylight, top, middle, horizon, rim, shadow } = palette;
  if (skin === 'obsidian') {
    const silver = resolvedTone === 'silver';
    const charcoal = (rgb, amount) => {
      const l = Math.round((rgb[0] + rgb[1] + rgb[2]) / 3 * amount);
      return silver ? [l, l + 1, l + 3] : [l, l, l + 1];
    };
    return {
      ...palette,
      top: charcoal(top, .025),
      middle: charcoal(middle, .06),
      horizon: charcoal(horizon, .18),
      base: [0, 0, 0],
      shadow: charcoal(shadow, .12),
      rim: charcoal(rim, .37),
    };
  }
  const spec = SKIN_SKY_PALETTES[skin]?.[resolvedTone] || SKIN_SKY_PALETTES.sea.clear;
  const overcast = Math.max(weather.dim, weather.haze, weather.wet ? .85 : 0);
  const warmth = (1 - smoothSkyFade(Math.abs(altitude), 1, 16)) * (1 - overcast * .8);
  const day = blend(spec.zenith, spec.overcast, overcast * .52);
  const tintedTop = blend(spec.night, day, daylight);
  const edge = blend(spec.night, blend(spec.noon, spec.sunset, warmth), Math.min(1, daylight * 1.6));
  const amount = spec.amount - .15 * overcast;
  return {
    ...palette,
    top: blend(top, tintedTop, amount),
    middle: blend(middle, blend(tintedTop, edge, .58), amount),
    horizon: blend(horizon, edge, amount),
    shadow: blend(shadow, tintedTop, .62),
    rim: blend(rim, edge, .23),
    base: spec.night,
  };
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
function drawSeaRipples(ctx, width, horizon, t, wind, drift, daylight, reflection) {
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
  if (reflection) {
    const center = reflection.x - (width - span) / 2;
    ctx.strokeStyle = reflection.solar ? '#fff1bd' : '#daf2ff';
    ctx.globalAlpha = reflection.strength * .68;
    ctx.beginPath();
    for (let i = 0; i < 35; i++) {
      const phase = t * (1 + breeze + (i % 4) * .18) + i * 2.4;
      const y = 2 + i * .75 + Math.sin(phase) * 1.3;
      const x = center + Math.sin(i * 7.38 + i * i * .83 + phase * .24) * (3 + y * .62);
      const half = (1 + .12 * y) * (1 + Math.sin(phase));
      // Keep the light path off the headland and the sailboat.
      if (x + half > span * .74 || (daylight > .42 && x > span * .43 && x < span * .51 && y < 19)) continue;
      ctx.moveTo(x - half, y);
      ctx.lineTo(x + half, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function irisMoonHalo(ctx, moon, offset) {
  if (!moon?.light.opacity || !moon.light.glow) return null;
  const x = moon.center.x + offset, y = moon.center.y;
  const glow = ctx.createRadialGradient(x,y,0,x,y,68);
  glow.addColorStop(0, '#dee9ff');
  glow.addColorStop(.36, '#b4bfff72');
  glow.addColorStop(1, '#9d9eff00');
  return {x, y, glow, strength: moon.light.opacity * moon.light.glow};
}

// A narrow, reusable bank of mist. Only its position changes between frames.
function valleyMist(tone) {
  const strip = document.createElement('canvas');
  strip.width = 384;
  strip.height = 42;
  const ctx = strip.getContext('2d');
  const tint = LANDSCAPE_TONES.jade[resolveSkinTone('jade', tone)].mists[0].slice(0,7);
  for (let i = 0; i < 9; i++) {
    ctx.save();
    ctx.translate(87 + i * 26, 20 + 6 * Math.sin(i * 4));
    ctx.scale(58 + (i % 3) * 12, 8 + (i % 4) * 2);
    const mist = ctx.createRadialGradient(0,0,0,0,0,1);
    mist.addColorStop(0, tint + 'b0');
    mist.addColorStop(1, tint + '00');
    ctx.fillStyle = mist;
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();
  }
  return strip;
}

function drawValleyMist(ctx, strip, width, horizon, t, weather, daylight) {
  const span = Math.min(640, width);
  const phase = t * (.05 + Math.min(weather.wind, 10) * .008);
  const drift = Math.sin(phase) * span * .09;
  const left = (width - span) / 2;
  ctx.save();
  ctx.globalAlpha = (.09 + .18 * daylight) * (1 + weather.rainMist + .45 * weather.haze);
  ctx.drawImage(strip, left + span * .14 + drift, horizon - 18, span * .76, 27);
  ctx.globalAlpha *= .72;
  ctx.drawImage(strip, left + span * .34 - drift * .6, horizon - 1, span * .62, 22);
  ctx.restore();
}

const LANDSCAPE_TONES = {
  jade: {
    celadon: {
      bird: '#335a66',
      ridges: [['#a9bda9', '#fbedd8'], ['#6f9c92', '#f3efdc'], ['#447871', '#bed5c4'], ['#295858', '#adc9ba']],
      mists: ['#fff6dceb', '#fffce6f0', '#fef7e4eb'],
      nightTint: [7, 20, 45],
    },
    oat: {
      bird: '#4d5d56',
      ridges: [['#bcc2b2', '#f8f0df'], ['#8d9f90', '#f3ecda'], ['#61796c', '#d5d9c9'], ['#3f554b', '#bcc4b4']],
      mists: ['#fbf4e2eb', '#fcf8eaf0', '#f8f1e0eb'],
      nightTint: [18, 28, 26],
    },
    apricot: {
      bird: '#6b5649',
      ridges: [['#cfc2b2', '#fbf1e2'], ['#ab9682', '#f5ead9'], ['#836c5b', '#dfd1c0'], ['#5c473b', '#c6b4a1']],
      mists: ['#fdf4e3eb', '#fef8ecf0', '#f9eeddeb'],
      nightTint: [34, 24, 20],
    },
  },
  iris: {
    dusk: {
      nebula: '#c8aaff13', star: '#ffefffc9',
      ridges: [['#635187', '#dfa4be'], ['#413665', '#95658e'], ['#25254e', '#50406e'], ['#151833', '#242348']],
      mist: '#ffa1a784',
      nightTint: [7, 20, 45],
    },
    indigo: {
      nebula: '#8ebeff14', star: '#eef7ffc9',
      ridges: [['#455b88', '#9eb8d6'], ['#2d3f69', '#5e7ba3'], ['#1a294d', '#344c72'], ['#101a34', '#1d2d4a']],
      mist: '#94b8de72',
      nightTint: [8, 18, 40],
    },
  },
  sea: {
    clear: {
      bird: '#315667',
      farShore: '#85acba',
      water: ['#458fae', '#62c4ce', '#168eac', '#0c6992'],
      glintDark: '#07598433',
      cliff: '#21566d', grass: '#478873', cliffShadow: '#183d57', foam: '#e1ffff',
      farCliff: '#20536a', farShadow: '#1c3f55',
      nightTint: [7, 20, 45],
    },
    salt: {
      bird: '#4c6573',
      farShore: '#a8bec7',
      water: ['#719db0', '#96bfc9', '#51879e', '#3a6d85'],
      glintDark: '#2c58702e',
      cliff: '#3c6575', grass: '#6e9682', cliffShadow: '#2b4d5d', foam: '#f5f8f7',
      farCliff: '#3b6272', farShadow: '#2d4d5c',
      nightTint: [14, 28, 42],
    },
  },
};

// Build only the selected landscape. Keep drawing work out of the animation loop.
function skinLandscape(skin, weather, palette, width, reflection, tone) {
  if (!width || !skin || skin === 'obsidian') return null;
  const resolvedTone = resolveSkinTone(skin, tone ?? document.documentElement.dataset.tone);
  // A 412-unit central illustration with panoramic extensions on wide screens.
  // Its waterline at y=170 aligns with the celestial horizon, 21px above the stats.
  const span = 412 * Math.max(1, width / 640);
  const margin = (span - 412) / 2;
  const sunX = reflection?.solar ? reflection.x * span / width - margin : null;
  const layer = document.createElement('canvas');
  layer.width = Math.min(2400, Math.round(2 * span));
  layer.height = 520;
  const ctx = layer.getContext('2d');
  ctx.scale(layer.width / span, 2);
  ctx.translate(margin, 0);
  let seed = 457;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const { daylight, stars } = palette;
  const { haze, wet, snow, wind, dim } = weather;
  function gradient(y1, y2, ...colors) {
    const fill = ctx.createLinearGradient(0, y1, 0, y2);
    colors.forEach((color, i) => fill.addColorStop(i / (colors.length - 1), color));
    return fill;
  }
  function shape(d, fill) {
    ctx.fillStyle = fill;
    ctx.fill(new Path2D(d));
  }
  function mist(x, y, w, h, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(w, h);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    glow.addColorStop(0, color);
    glow.addColorStop(1, color.slice(0, 7) + '00');
    ctx.fillStyle = glow;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  function birds(color) {
    if (wet || haze > .65 || daylight < .42) return;
    for (const [x, y, size] of [[208, 74, 5], [225, 61, 4], [234, 72, 3], [250, 55, 2]]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size, size);
      ctx.rotate(-.25);
      shape('M-1 -.3Q-.24 -.25 0 .23Q.14 -.24 1 -.18Q.37 -.12 0 .48Q-.33 -.02 -1 -.3', color);
      ctx.restore();
    }
  }
  function ridge(points, variance, color, fade, forest = false) {
    const line = new Path2D();
    if (margin) {
      const left = points[0][1], right = points.at(-1)[1];
      points = [[-margin, left], [-margin * .55, left - 16], ...points, [414 + margin * .6, right + 28], [414 + margin, right]];
    }
    line.moveTo(-margin, 260);
    const edge = [];
    function segment(x, y, u, v, roughness) {
      if (u - x < .6) {
        line.lineTo(x, y);
        edge.push([x, y]);
        return;
      }
      const mid = (x + u) / 2, peak = (y + v) / 2 + (random() - .5) * roughness;
      segment(x, y, mid, peak, roughness * .58);
      segment(mid, peak, u, v, roughness * .58);
    }
    for (let i = 1; i < points.length; i++) segment(...points[i - 1], ...points[i], variance);
    line.lineTo(414 + margin, 260);
    line.closePath();
    ctx.fillStyle = gradient(Math.min(...points.map(p => p[1])), 242, color, fade);
    ctx.fill(line);
    if (snow) {
      ctx.strokeStyle = '#e9f6ffb3';
      ctx.lineWidth = 3;
      ctx.stroke(line);
    }
    if (!forest) return;
    const pine = new Path2D('M0 -1L.09 -.62L.044 -.63L.16 -.35L.08 -.36L.21 0L-.16 0L-.08 -.36L-.15 -.33L-.045 -.63L-.09 -.6Z');
    ctx.fillStyle = color;
    for (const [x, y] of edge) {
      if (random() > .24) continue;
      const size = (3 + random() ** 2 * 18) * (.18 + Math.min(1, ((x - 210) / 205) ** 2));
      ctx.save();
      ctx.translate(x, y + 1);
      ctx.scale(size, size);
      ctx.fill(pine);
      ctx.restore();
    }
  }
  let nightTint = [7, 20, 45];
  function mountainScene() {
    if (skin === 'jade') {
      const jt = LANDSCAPE_TONES.jade[resolvedTone] || LANDSCAPE_TONES.jade.celadon;
      nightTint = jt.nightTint;
      birds(jt.bird);
      ridge([[0, 136], [88, 174], [151, 167], [211, 131], [282, 171], [360, 142], [414, 103]], 15, ...jt.ridges[0]);
      ctx.globalAlpha = .62 + .38 * (wet ? 1 : weather.rainMist);
      mist(277, 166, 205, 32, jt.mists[0]);
      ctx.globalAlpha = 1;
      ridge([[0, 175], [67, 186], [163, 169], [203, 152], [266, 183], [301, 181], [350, 158], [414, 121]], 13, ...jt.ridges[1]);
      mist(246, 183, 154, 17, jt.mists[1]);
      ridge([[0, 188], [68, 203], [147, 209], [205, 190], [270, 194], [322, 170], [371, 164], [414, 150]], 11, ...jt.ridges[2]);
      mist(202, 202, 212, 16, jt.mists[2]);
      ridge([[0, 210], [62, 220], [148, 225], [260, 218], [332, 201], [389, 183], [414, 170]], 10, ...jt.ridges[3], true);
    } else {
      const it = LANDSCAPE_TONES.iris[resolvedTone] || LANDSCAPE_TONES.iris.dusk;
      nightTint = it.nightTint;
      ctx.globalAlpha = stars;
      for (let i = 0; i < 260; i++) {
        const x = random() * span - margin;
        mist(x, 190 - x * .54 + (random() - .5) * 48, random() * 34 + 5, random() * 12 + 3, it.nebula);
      }
      ctx.fillStyle = it.star;
      for (let i = 0; i < 630; i++) {
        const x = random() * span - margin, r = random() ** 4 + .24;
        ctx.fillRect(x, 190 - x * .54 + (random() + random() - 1) * 58, r, r);
      }
      ctx.globalAlpha = 1;
      ridge([[0, 154], [102, 201], [161, 174], [196, 145], [225, 172], [248, 149], [286, 167], [318, 163], [370, 130], [414, 123]], 19, ...it.ridges[0]);
      ridge([[0, 179], [94, 199], [176, 174], [212, 190], [244, 170], [274, 186], [317, 174], [340, 164], [385, 151], [414, 140]], 14, ...it.ridges[1]);
      mist(287, 192, 149, 21, it.mist);
      ridge([[0, 178], [73, 205], [158, 211], [207, 196], [247, 199], [307, 207], [357, 179], [414, 171]], 10, ...it.ridges[2], true);
      ridge([[0, 178], [70, 207], [151, 215], [213, 221], [320, 214], [393, 188], [414, 163]], 7, ...it.ridges[3], true);
    }
  }
  function coast() {
    const st = LANDSCAPE_TONES.sea[resolvedTone] || LANDSCAPE_TONES.sea.clear;
    nightTint = st.nightTint;
    birds(st.bird);
    shape('M-800 157L-206 157L-149 173L-97 159L-68 119L0 136L44 147L110 162L162 171H-800Z M304 171L346 151L363 147L412 121L446 138L502 129L576 159H2000V171Z', st.farShore);
    ctx.fillStyle = gradient(170, 245, ...st.water);
    ctx.fillRect(-margin, 170, span, 90);
    const reflectionOn = sunX != null && !wet;
    if (reflectionOn) mist(sunX, 172, 60, 98, '#ffe497cd');
    for (let i = 0; i < Math.min(4200, span * 3); i++) {
      const x = random() * span - margin, y = random() ** 1.4 * 78;
      const glint = reflectionOn && Math.abs(x - sunX) < (8 + y * .45) * random();
      ctx.fillStyle = glint ? '#fff2becc' : random() > .45 ? '#ffffff55' : st.glintDark;
      ctx.fillRect(x, 170 + y, 1 + random() ** 3 * 15, (.35 + random() * .52) * (1 + Math.min(1, wind / 10)));
    }
    if (!wet && daylight > .42) {
      shape('M185 185H206L203 188H190Z', '#1f4b68');
      shape('M195 164V183H186Q191 179 195 164M197 169L204 183H197Z', '#fff9e2');
    }
    shape('M306 194L328 178L342 165L383 159L412 152V218L379 200L355 198Z', st.cliff);
    shape('M330 177L352 162L371 161L390 154L412 151V168L370 172Z', snow ? '#eef9ff' : st.grass);
    shape('M336 184L371 172L354 195H316Z M375 190L412 178V216L377 202Z', st.cliffShadow);
    shape('M302 194L332 193L365 199L315 196Z M360 203L386 202L412 211L412 214Z', st.foam);
    if (margin) {
      shape('M410 153L441 165L481 161L499 180L528 188L583 194L620 211L685 219L730 239H410Z', st.farCliff);
      shape('M410 180L459 171L492 188L529 190L560 211L687 224L768 242H410Z', st.farShadow);
      shape('M410 151L438 153L457 162L489 161L508 184L480 171L451 168L410 168Z', snow ? '#eef9ff' : st.grass);
    }
    ctx.save();
    ctx.translate(378, 162);
    shape('M-12 -11H-28V4H-9Z', '#f7ead3');
    shape('M-30 -8L-24 -15L-9 -16L-6 -9Z', '#a7453e');
    shape('M-24 -6H-20V0H-24ZM-17 -6H-14V-2H-17Z', '#2c4a5a');
    shape('M-10 0L-5.5 -52H5.5L10 0Z', gradient(-52, 0, '#fffff8', '#ead9c3'));
    shape('M-8.3 -18L-7.4 -30H7.4L8.3 -18Z M-6.8 -39L-6 -49H6L6.8 -39Z', '#d85138');
    shape('M1 -52H6L10 0H1Z', '#20456142');
    shape('M-2.5 0V-10Q0 -14 2.5 -10V0Z M-1 -34h2v4h-2Z M-1 -45h2v4h-2Z', '#133751');
    shape('M-8 -50H8L7 -53H-7Z M-5 -53V-64L0 -68L5 -64V-53Z', '#133451');
    shape('M-7 -63L0 -69L7 -63Z', '#bc4034');
    ctx.strokeStyle = '#0f3f51';
    ctx.stroke(new Path2D('M0 -68V-73M-8 -52V-56H8V-52M-6 -56V-53M6 -56V-53'));
    shape('M-3.5 -61.5H3.5V-56H-3.5Z', '#ffe597');
    ctx.restore();
  }

  if (skin === 'sea') coast();
  else mountainScene();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = `rgba(${nightTint.join(',')},${(.68 * (1 - daylight) + .19 * dim).toFixed(4)})`;
  ctx.fillRect(-margin, 0, span, 260);
  ctx.globalCompositeOperation = 'source-over';
  if (skin === 'sea') {
    mist(378, 103, 14, 14, '#ffcb79bb');
    if (daylight < .5) {
      shape('M378 103L270 117L270 90Z', '#ffe5ac1c');
      mist(378, 103, 27, 27, '#ffca7166');
    }
  }
  if (haze > 0) {
    ctx.globalAlpha = haze;
    mist(231, 166, 392, 122, daylight > .4 ? '#e0ecedde' : '#7e8d9aba');
    ctx.globalAlpha = 1;
  }
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = gradient(191, 248, '#000', '#0000');
  ctx.fillRect(-margin, 0, span, 260);
  return layer;
}
