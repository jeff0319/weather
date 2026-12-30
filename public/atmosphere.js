// Forecast inputs for the sky. The instantaneous fields share an hourly time grid.
function skyWeather(current, hourly) {
  const clamp = v => Math.max(0, Math.min(1, v));
  const i = hourly.time.findIndex(t => t.slice(0, 13) === current.time.slice(0, 13));
  const t = Number(current.time.slice(14, 16)) / 60;
  function sample(key) {
    if (Number.isFinite(current[key])) return current[key];
    if (i < 0) return null;
    const a = hourly[key]?.[i], b = hourly[key]?.[i + 1];
    if (!Number.isFinite(a)) return null;
    return Number.isFinite(b) ? a + (b - a) * t : a;
  }
  const code = current.weather_code;
  const storm = code >= 95, fog = code === 45 || code === 48;
  const snow = current.snowfall > 0 || (code >= 71 && code <= 77) || code === 85 || code === 86;
  const rain = current.rain > 0 || current.showers > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82);
  const wet = storm || rain || snow;
  const mode = storm ? 'storm' : snow ? 'snow' : rain ? 'rain' : fog ? 'fog' : code === 3 ? 'cloudy' : 'clear';
  const layers = ['low', 'mid', 'high'].map(level => sample('cloud_cover_' + level));
  const cover = skyCloudCover(sample('cloud_cover'), ...layers, [0, 22, 58][code] ?? 95);
  // Only infer missing layers from cover not accounted for by the known layers.
  const remaining = Math.max(0, cover - skyCloudCover(null, ...layers));
  const [low, mid, high] = layers.map((value, index) => Number.isFinite(value)
    ? clamp(value / 100) : remaining * [.6, .45, .35][index]);
  const visibility = Math.min(fog ? 1000 : Infinity, sample('visibility') ?? 24000);
  const haze = 1 - smoothSkyFade(visibility, 600, 18000);
  const beam = sample('direct_radiation_instant'), shortwave = sample('shortwave_radiation_instant');
  const incoming = sample('terrestrial_radiation_instant');
  // Near the horizon the denominator is too small to infer cloud thickness.
  const weight = smoothSkyFade(incoming ?? 0, 70, 240);
  const direct = weight && beam !== null ? clamp(beam / (incoming * .68)) : null;
  const irradiance = weight && shortwave !== null ? clamp(shortwave / (incoming * .78)) : null;
  const clarity = skyClarity(cover, low, mid, high, wet);
  const sunlight = direct === null ? clarity : clarity + (direct - clarity) * weight * (wet ? .35 : .85);
  const shade = Math.min(1, .38 * cover + .52 * low + .25 * mid + .08 * high);
  const dim = irradiance === null ? shade : shade + ((1 - irradiance) - shade) * weight * .68;
  const wind = Math.max(0, current.wind_speed_10m ?? 0);
  // Precipitation at an hourly timestamp covers the preceding hour.
  const lastRain = wet || i < 0 ? undefined : [0, 1, 2].find(back =>
    hourly.rain?.[i-back] > 0 || hourly.showers?.[i-back] > 0 ||
    (hourly.precipitation?.[i-back] > 0 && !(hourly.snowfall?.[i-back] > 0)));
  const clearing = lastRain !== undefined;
  const rainMist = clearing ? 1 - smoothSkyFade(lastRain + t, 0, 3) : 0;
  const bearing = hourly.wind_direction_10m?.[i];
  const drift = Number.isFinite(bearing) ? -Math.sin(bearing * Math.PI / 180) : -.45;
  // Current rain is in mm and snowfall in cm. Scale their visual intensities separately.
  const liquid = Math.max(0, (current.rain ?? 0) + (current.showers ?? 0));
  const amount = Math.max(liquid / 1.8, (current.snowfall ?? 0) / .5);
  const strength = amount > 0 ? .15 + .85 * Math.min(1, Math.sqrt(amount)) :
    storm || [65, 75, 82, 86].includes(code) ? 1 : [51, 61, 71].includes(code) ? .25 : .55;
  return { mode, storm, rain, snow, wet, clearing, rainMist, cover, low, mid, high, visibility, haze, clarity, sunlight, dim, wind, drift, strength };
}

function skyPalette(weather, altitude, moonlight, dawn, twilight) {
  const { storm, snow, rain, haze, dim, low, mid, cover, strength, wet } = weather;
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const daylight = smoothSkyFade(altitude, -10, 7);
  const noon = smoothSkyFade(altitude, 0, 45);
  const shade = Math.min(1, .68 * dim + .2 * low + .12 * mid + (rain ? .28 : 0));
  const muted = Math.max(shade, haze * .87);

  // Diffuse sky light still varies with solar elevation under a closed cloud deck.
  const diffuse = noon * (1 - .58 * dim);
  let top = mix(mix([49, 87, 151], [3, 93, 179], noon), mix([62, 73, 90], [109, 127, 143], diffuse), muted);
  let horizon = mix(mix([133, 167, 199], [97, 191, 246], noon), mix([124, 137, 151], [184, 197, 205], diffuse), muted);
  if (storm) {
    top = mix([21, 27, 40], [47, 58, 77], diffuse);
    horizon = mix([59, 69, 84], [103, 121, 138], diffuse);
  } else if (snow) {
    top = mix([78, 92, 113], [123, 145, 165], diffuse);
    horizon = mix([157, 172, 188], [212, 224, 230], diffuse);
  } else if (rain) {
    top = mix(mix([42, 58, 72], [23, 33, 47], strength), [83, 103, 116], diffuse * .75);
    horizon = mix([95, 113, 129], [156, 175, 182], diffuse);
  } else {
    const veil = smoothSkyFade(haze, .46, 1);
    top = mix(top, mix([86, 94, 103], [144, 151, 157], noon), veil * .91);
    horizon = mix(horizon, mix([143, 152, 159], [200, 203, 199], noon), veil);
  }

  // Keep moonlight local on clear nights. Fog and snow scatter light more
  // broadly, while dense rain and thunderheads suppress it.
  const nightTop = mix([8, 10, 14], [16, 19, 24], moonlight);
  const nightEdge = mix([19, 22, 27], [30, 34, 41], moonlight);
  let cloudTop = [23, 26, 31], cloudEdge = [49, 51, 55];
  if (storm) {
    cloudTop = [11, 14, 20]; cloudEdge = [27, 31, 40];
  } else if (snow) {
    cloudTop = [30, 35, 42]; cloudEdge = [74, 79, 85];
  } else if (rain) {
    cloudTop = mix([23, 27, 32], [14, 18, 24], strength);
    cloudEdge = mix([51, 55, 60], [34, 39, 47], strength);
  } else {
    const veil = smoothSkyFade(haze, .62, 1);
    cloudTop = mix(cloudTop, [40, 41, 42], veil);
    cloudEdge = mix(cloudEdge, [83, 80, 75], veil);
  }
  // Night scattering depends on the cloud deck, not the last daytime radiation sample.
  const scatter = Math.max(.87 * haze, .64 * cover + .26 * low + .10 * mid);
  top = mix(mix(nightTop, cloudTop, scatter), top, daylight);
  horizon = mix(mix(nightEdge, cloudEdge, scatter), horizon, daylight);
  const open = (1 - muted) * (wet ? .12 : 1);
  const blueHour = smoothSkyFade(altitude, -16, -5) * (1 - smoothSkyFade(altitude, -5, 6)) * open;
  top = mix(top, [34, 50, 98], blueHour);
  horizon = mix(horizon, dawn ? [123, 122, 158] : [113, 93, 134], blueHour);
  const amber = smoothSkyFade(altitude, -7, 1) * (1 - smoothSkyFade(altitude, 1, 19)) * open;
  horizon = mix(horizon, dawn ? [255, 190, 134] : [255, 150, 95], .6 * amber);

  const shadow = mix(mix([15, 18, 22], cloudTop, .68), mix(top, [69, 91, 113], .18), daylight);
  const cloudLight = mix(horizon, [244, 250, 255], (.52 + .37 * noon) * (1 - .73 * shade));
  let rim = mix(mix(cloudEdge, [93, 99, 109], .18 + moonlight * .35), cloudLight, daylight);
  rim = mix(rim, dawn ? [255, 202, 151] : [255, 159, 107], Math.min(1, twilight * 1.45 + amber * .5));
  const stars = (1 - smoothSkyFade(altitude, -14, -5)) * (1 - cover) ** 1.7 * (1 - haze) * (1 - .55 * moonlight);
  const base = mix([13, 16, 21], [32, 60, 91], smoothSkyFade(altitude, -16, 0));
  const middle = mix(top, horizon, .43);
  const scattering = (.16 * amber + .27 * twilight) * (1 - haze);
  const edge = mix(horizon, dawn ? [255,212,158] : [255,165,103], scattering);
  return { top, middle, horizon:edge, base, shadow, rim, stars, daylight };
}

// Broad scattered light sits behind the clouds. The sharp disc stays in the hero.
function skyBackground({ top, middle, horizon, base }, bodies, width, height = 200) {
  const layers = [];
  for (const { center, light, solar } of bodies) {
    const weight = light.opacity * (solar ? .24 : .075 * light.glow);
    if (weight < .01) continue;
    const color = solar ? light.rgb : [186, 199, 218];
    const extent = solar ? 260 : 110;
    const at = `calc(50% + ${center.x - width / 2}px) ${center.y}px`;
    layers.push(`radial-gradient(circle ${extent}px at ${at},rgba(${color},${weight}),rgba(${color},${weight * .35}) 38%,rgba(${color},0))`);
  }
  const edge = Math.max(120, height - 21);
  layers.push(`linear-gradient(rgb(${top}),rgb(${middle}) ${edge*.62}px,rgb(${horizon}) ${edge}px,rgb(${base}) 100%)`);
  return layers.join(',');
}

// Periodic value noise lets the same cloud bank drift across the screen without seams.
function skyNoise(seed) {
  const grid = new Float32Array(256 * 256);
  for (let i = 0; i < grid.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    grid[i] = seed / 4294967296;
  }
  return (x, y, period) => {
    const u = Math.floor(x), v = Math.floor(y);
    const mask = period - 1;
    const l = u & mask, r = (u + 1) & mask;
    const a = (v & 255) << 8, b = ((v + 1) & 255) << 8;
    const dx = x - u, dy = y - v;
    const tx = dx * dx * (3 - 2 * dx), ty = dy * dy * (3 - 2 * dy);
    const top = grid[a + l] + tx * (grid[a + r] - grid[a + l]);
    return top + ty * (grid[b + l] + tx * (grid[b + r] - grid[b + l]) - top);
  };
}

// Build density once per weather change. High veils are stretched and low clouds
// have a billowing edge. Re-lighting the cached field does not regenerate noise.
function cloudBank(amount, high, seed) {
  if (amount < .02) return null;
  const layer = document.createElement('canvas');
  const w = layer.width = 480, h = layer.height = 216;
  const ctx = layer.getContext('2d');
  const noise = skyNoise(seed);
  const density = new Float32Array(w * h);
  const image = ctx.createImageData(w, h);
  const pixels = image.data;
  const threshold = .29 - .58 * amount;
  // Prune fine octaves cleanly in clear sky far below threshold (max f>=16 delta < .043).
  const fineCutoff = threshold - .2;
  for (let y = 0; y < h; y++) {
    const v = y / h;
    const baseV = (high ? 10 : 3.4) * v + v * v * 1.75;
    const warpScale = high ? .8 : .55;
    const rowOffset = y * w;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const warp = noise(u * 4, 3 * v, 4) - .5;
      const yy = baseV + warp * warpScale;
      const xx = u + .055 * (noise(u * 4, v * 4 + 12, 4) - .5);
      let field = 0, gain = .5;
      for (let f = 1; f <= 8; f *= 2, gain *= .55) {
        field += gain * (noise(xx * 4 * f, yy * f + 7, 4 * f) - .5);
      }
      if (field > fineCutoff) {
        for (let f = 16; f <= 32; f *= 2, gain *= .55) {
          field += gain * (noise(xx * 4 * f, yy * f + 7, 4 * f) - .5);
        }
      }
      density[rowOffset + x] = field;
    }
  }
  function light({ rim, shadow }, lightProgress, altitude, haze) {
    // The lit side travels across a bank instead of flipping at noon.
    const dx = Math.round(6 * (2 * lightProgress - 1));
    const dy = Math.round(3 - 9 * smoothSkyFade(altitude, -2, 25));
    const contrast = 1 - .57 * smoothSkyFade(amount, .66, 1);
    const alphaMin = threshold - .105;
    const gainAlpha = 255 * (high ? .37 : .66) * (1 - haze * .76) * Math.min(1, amount * 4);
    const r0 = shadow[0], g0 = shadow[1], b0 = shadow[2];
    const dr = rim[0] - r0, dg = rim[1] - g0, db = rim[2] - b0;
    for (let y = 0; y < h; y++) {
      const fade = 1 - smoothSkyFade(y / h, .48, 1);
      if (fade <= 0) {
        const start = y * w * 4, end = start + w * 4;
        for (let p = start + 3; p < end; p += 4) pixels[p] = 0;
        continue;
      }
      const row = Math.min(h - 1, Math.max(0, y + dy)) * w;
      const rowOffset = y * w;
      for (let x = 0; x < w; x++) {
        const i = rowOffset + x, p = i << 2, d = density[i];
        if (d <= alphaMin) {
          pixels[p + 3] = 0;
          continue;
        }
        const edge = d - density[row + (x + dx + w) % w];
        const depth = smoothSkyFade(d, threshold - .1, threshold + .25);
        const brightness = Math.max(0, Math.min(1, .76 - .5 * depth + edge * 2.5 * contrast));
        const alpha = smoothSkyFade(d, alphaMin, threshold + .05) * fade;
        pixels[p] = r0 + dr * brightness;
        pixels[p + 1] = g0 + dg * brightness;
        pixels[p + 2] = b0 + db * brightness;
        pixels[p + 3] = gainAlpha * alpha;
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  function draw(target, width, height, seconds, wind, sample) {
    const span = Math.max(570, Math.min(960, width * 1.45)) * (high ? 1.18 : 1);
    const offset = ((seconds * wind * (high ? .32 : 1.12)) % span + span) % span;
    const drawH = Math.min(height, high ? 360 : 475);
    for (let x = offset - span; x < width; x += span) target.drawImage(layer, x, -12, span, drawH);
    if (!sample) return 0;
    // Sample the same moving alpha field for moonlight, without GPU readback.
    const x = Math.floor(((sample.x - offset + span) % span) * w / span);
    const y = Math.floor((sample.y + 12) * h / drawH);
    return y >= 0 && y < h ? pixels[(y * w + x) * 4 + 3] / 255 : 0;
  }
  return { light, draw };
}
