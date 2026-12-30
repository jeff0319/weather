// Adapted from r-ayin/sunset-prediction v2.0 (MIT); see vendor/sunset-prediction-LICENSE.txt.
function twilightQuality(hourly, eventTime) {
  const index = hourly.time.findIndex(time => time.slice(0, 13) === eventTime.slice(0, 13));
  if (index < 0) return null;
  const average = key => {
    const values = (hourly[key] || []).slice(Math.max(0, index - 1), index + 3).filter(Number.isFinite);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  const low = average('cloud_cover_low'), mid = average('cloud_cover_mid'), high = average('cloud_cover_high');
  const total = average('cloud_cover'), humidity = average('relative_humidity_2m');
  const visibility = average('visibility'), rain = average('precipitation_probability');
  if ([low, mid, high, total, humidity, visibility, rain].some(value => value === null)) return null;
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
  if (total > 75) score -= .08 * (total - 75) / 25;
  else if (total >= 15 && total <= 60) score += .05;
  return Math.max(0, Math.min(1, Math.round(score * 100) / 100));
}

// Observer-relative positions. The visible horizon is the upper limb, with
// standard atmospheric refraction, as in Astronomy.SearchRiseSet.
function skyPosition(date, observer, body) {
  const eq = Astronomy.Equator(body, date, observer, true, true);
  const { azimuth, altitude } = Astronomy.Horizon(date, observer, eq.ra, eq.dec);
  const distance = eq.dist * Astronomy.KM_PER_AU;
  const angularRadius = Math.asin((body === 'Sun' ? 695700 : 1738.1) / distance);
  const rad = Math.PI / 180;
  return {
    azimuth: (azimuth - 180) * rad,
    airlessAltitude: altitude * rad,
    altitude: (altitude + Astronomy.Refraction('normal', altitude)) * rad,
    clearance: (altitude + 34 / 60) * rad + angularRadius,
    angularRadius, distance
  };
}

// The API encodes polar night as two identical midnights and polar day as
// consecutive midnights. Neither pair represents actual horizon crossings.
function solarEvents(daily) {
  if (daily?.solarEvents) return daily.solarEvents;
  const events = [];
  const sunrise = daily?.sunrise || [], sunset = daily?.sunset || [];
  for (let i = 0; i < Math.max(sunrise.length, sunset.length); i++) {
    if (sunrise[i]?.slice(11, 16) === '00:00' && sunset[i]?.slice(11, 16) === '00:00') continue;
    if (sunrise[i]) events.push({ kind: 'sunrise', time: sunrise[i] });
    if (sunset[i]) events.push({ kind: 'sunset', time: sunset[i] });
  }
  return events;
}

// Near the polar circles a calendar day can have only one crossing, or a
// sunset before sunrise. Search the whole forecast, not paired daily slots.
function solarForecast(forecast, { latitude, longitude }) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) < 65) return forecast;
  const { daily, hourly } = forecast;
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const offset = (forecast.utc_offset_seconds || 0) * 1000;
  const day = 86400000;
  const midnight = date => Date.parse(date + 'T00:00Z') - offset;
  const local = ms => new Date(ms + offset).toISOString().slice(0, 19);
  const start = midnight(daily.time[0]), end = midnight(daily.time.at(-1)) + day;
  const clearance = ms => skyPosition(new Date(ms), observer, 'Sun').clearance;
  const events = [];
  for (const direction of [1, -1]) {
    let cursor = start;
    while (cursor < end) {
      const event = Astronomy.SearchRiseSet('Sun', observer, direction, new Date(cursor), (end - cursor) / day);
      if (!event || +event.date >= end) break;
      const ms = +event.date;
      events.push({ kind: direction === 1 ? 'sunrise' : 'sunset', time: local(ms), ms });
      cursor = ms + 1000;
    }
  }
  events.sort((a, b) => a.ms - b.ms);
  const polar = daily.time.map(date => {
    if (events.some(event => event.time.startsWith(date))) return null;
    return clearance(midnight(date) + day / 2) > 0 ? '极昼' : '极夜';
  });

  // A brief day or night can fit entirely between two hourly samples.
  const solarSamples = [];
  for (let i = 1; i < events.length; i++) {
    const a = events[i - 1].ms, b = events[i].ms;
    if (b - a >= 2 * 3600000) continue;
    const mid = (a + b) / 2;
    solarSamples.push({ time: local(mid), height: Math.sin(clearance(mid)) });
  }
  let up = clearance(start) > 0, next = 0;
  const is_day = hourly.time.map(time => {
    const ms = Date.parse(time + 'Z') - offset;
    while (next < events.length && events[next].ms <= ms) up = events[next++].kind === 'sunrise';
    return Number(up);
  });
  return { ...forecast, daily: { ...daily, solarEvents: events, solarSamples, polar },
    hourly: { ...hourly, is_day } };
}

const passageCache = new Map();

// Adapt a passage's horizontal span to the local latitude's own annual solar/lunar
// duration range. Maps the city's shortest-to-longest arcs smoothly into [0.70, 1.00]
// of the centered Hero track lane [0.09, 0.91] (~57%–82% of Hero width), keeping every city
// visually balanced while clearly distinguishing winter vs. summer and Sun vs. Moon.
function skyPassageSpanScale(spanMs, latitude = 0) {
  if (!Number.isFinite(spanMs) || spanMs <= 0) return .86;
  const hours = spanMs / 3600000;
  const phi = Math.min(66, Math.abs(Number.isFinite(latitude) ? latitude : 0)) * Math.PI / 180;
  const maxDecl = 28.5 * Math.PI / 180;
  const solarDecl = 23.44 * Math.PI / 180;
  const h0 = -0.833 * Math.PI / 180;
  const dayHours = decl => {
    const cosH = (Math.sin(h0) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl));
    return (24 / Math.PI) * Math.acos(Math.max(-1, Math.min(1, cosH)));
  };
  const minH = dayHours(-maxDecl);
  const maxH = dayHours(maxDecl);
  const solarSwing = Math.max(0, dayHours(solarDecl) - dayHours(-solarDecl));
  // Near the equator, annual duration barely changes: gently taper the visual swing
  // so equatorial arcs stay naturally full rather than artificially narrow.
  const swing = Math.min(1, solarSwing / 2.2);
  const floor = 1 - .30 * swing;
  if (maxH - minH < 0.25) return 1;
  const t = Math.max(0, Math.min(1, (hours - minH) / (maxH - minH)));
  return floor + (1 - floor) * t;
}

// Follow the current passage above the horizon, including a Moon that rose yesterday.
function skyPassage(now, latitude, longitude, day) {
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const body = day ? 'Sun' : 'Moon';
  const altitude = t => skyPosition(new Date(t), observer, body).clearance;
  const time = now.getTime(), start = altitude(time);
  if (!(start > 0)) return null;

  const cacheKey = `${latitude},${longitude},${body}`;
  let arc = passageCache.get(cacheKey);

  if (!arc || time < arc.rise || time > arc.set) {
    const step = 10 * 60000;
    function side(direction) {
      const samples = [];
      const event = Astronomy.SearchRiseSet(body, observer, -direction, now, direction * 26 / 24);
      const limit = event ? +event.date : time + direction * 26 * 3600000;
      for (let t = time + direction * step; direction * (limit - t) > 0; t += direction * step) {
        samples.push({ time: t, altitude: Math.max(0, altitude(t)) });
      }
      if (event) samples.push({ time: limit, altitude: 0 });
      return samples;
    }
    const past = side(-1), future = side(1);
    // At high latitudes the body may never set. Bound that arc by its lower
    // culminations instead of inventing horizon crossings or dropping the track.
    for (const branch of [past, future]) {
      if (!branch.length || branch.at(-1).altitude === 0) continue;
      const low = branch.findIndex((p, i) => p.altitude <= (i ? branch[i - 1].altitude : start) &&
        p.altitude <= (branch[i + 1]?.altitude ?? Infinity));
      if (low >= 0) branch.length = low + 1;
    }
    const rise = past.length ? past.at(-1).time : time;
    const set = future.length ? future.at(-1).time : time;
    const span = Math.max(1, set - rise);
    const spanScale = skyPassageSpanScale(set - rise, latitude);
    const grid = [...past.reverse(), ...future].map(p => {
      const progress = set > rise ? (p.time - rise) / span : .5;
      return {
        ...p,
        progress,
        horizon: .5 + (progress - .5) * spanScale
      };
    });
    arc = { rise, set, span, spanScale, grid };
    if (passageCache.size >= 16) passageCache.clear();
    passageCache.set(cacheKey, arc);
  }

  const { rise, set, span, spanScale, grid } = arc;
  const progress = set > rise ? Math.max(0, Math.min(1, (time - rise) / span)) : .5;
  const currentSample = {
    time, altitude: start, progress,
    horizon: .5 + (progress - .5) * spanScale
  };
  const split = grid.findIndex(p => p.time >= time);
  if (split < 0) {
    return { index: grid.length, samples: [...grid, currentSample], spanScale };
  }
  const nearPrev = split > 0 && time - grid[split - 1].time < 30000;
  const nearNext = grid[split].time - time < 30000;
  const before = nearPrev ? grid.slice(0, split - 1) : grid.slice(0, split);
  const after = nearNext ? grid.slice(split + 1) : grid.slice(split);
  return { index: before.length, samples: [...before, currentSample, ...after], spanScale };
}

// One absolute elevation scale for both Hero bodies; the zenith is the top
// of the shared lane. Never normalize the Sun to local noon or shrink the Moon.
function skyElevation(altitude) {
  return Math.sin(Math.max(0, Math.min(Math.PI / 2, altitude)));
}

const trackX = position => .09 + .82 * position;

function skyPoint(body, width, height, top) {
  const altitude = skyElevation(body.altitude);
  const horizon = height - 21;
  const horizontal = Number.isFinite(body.horizon) ? body.horizon : body.progress;
  return { x: width * trackX(horizontal), y: horizon - (horizon - top) * altitude };
}

// Both renderers start with a right-lit disc in screen coordinates (y down).
// Project the Sun onto the local sky plane at the Moon, then turn the lit limb toward it.
function lunarAppearance(now, latitude, longitude) {
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const sun = skyPosition(now, observer, 'Sun');
  const moon = skyPosition(now, observer, 'Moon');
  // Project the actual light direction before atmospheric refraction. In particular,
  // refraction of a below-horizon Sun must not rotate the Moon's bright limb.
  const s = sun.airlessAltitude, m = moon.airlessAltitude;
  const delta = sun.azimuth - moon.azimuth;
  const across = Math.cos(s) * Math.sin(delta);
  const up = Math.sin(s) * Math.cos(m) - Math.cos(s) * Math.sin(m) * Math.cos(delta);
  const along = Math.sin(s) * Math.sin(m) + Math.cos(s) * Math.cos(m) * Math.cos(delta);
  // Moon-to-Sun component toward the observer, in units of observer-to-Sun distance.
  const toward = moon.distance / sun.distance - along;
  const illumination = {
    phase: Astronomy.MoonPhase(now) / 360,
    fraction: (1 + toward / Math.hypot(across, up, toward)) / 2
  };
  const rotation = Math.atan2(-up, across);
  return { sun, moon, illumination, rotation };
}

let culminationCache = null;
function solarCulmination(now, observer) {
  const stamp = +now;
  if (culminationCache &&
      culminationCache.lat === observer.latitude &&
      culminationCache.lon === observer.longitude &&
      Math.abs(stamp - +culminationCache.noon) < 11.5 * 3600000) {
    return { noon: culminationCache.noon, peak: culminationCache.peak };
  }
  const noon = Astronomy.SearchHourAngle('Sun', observer, 0, new Date(stamp - 12 * 3600000)).time.date;
  const peak = skyPosition(noon, observer, 'Sun').clearance;
  culminationCache = { lat: observer.latitude, lon: observer.longitude, noon, peak };
  return { noon, peak };
}

function skyBodies(now, latitude, longitude) {
  const appearance = lunarAppearance(now, latitude, longitude);
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const { noon, peak } = solarCulmination(now, observer);
  const solar = skyPassage(now, latitude, longitude, true);
  const lunar = skyPassage(now, latitude, longitude, false);
  const view = lunar ? lunarView(now, observer, appearance.moon) : null;
  return { now, ...appearance, noon, peak, solar, lunar, view };
}

// Magnify both apparent radii equally so a crescent remains legible on a phone,
// preserving the true physical Sun/Moon angular-radius ratio.
function skyRadii({ sun, moon }, width) {
  const scale = Math.max(10, Math.min(13.8, width * .034)) / .00465;
  return { solar: scale * sun.angularRadius, lunar: scale * moon.angularRadius };
}

// Keep the Hero disc strictly at its true scaled angular radius (no horizon distortion).
function skyDiscRadius(radius) {
  return radius;
}

// Shared hourly-card disc radii scaled directly from actual angularRadius (~0.267° mean).
function hourlyCelestialRadii({ sun, moon }, canvasSize = 40) {
  const solarAngular = Number.isFinite(sun?.angularRadius) && sun.angularRadius > 0 ? sun.angularRadius : .00465;
  const lunarAngular = Number.isFinite(moon?.angularRadius) && moon.angularRadius > 0 ? moon.angularRadius : .00452;
  const baseRadius = 9.4 * (canvasSize / 40);
  const scale = baseRadius / .00465;
  return { solar: scale * solarAngular, lunar: scale * lunarAngular };
}

function skyLayout(astronomy, width, height, clarity = 1, visibility = 24000, sunlight = clarity, top = 28) {
  const radii = skyRadii(astronomy, width);
  const bodies = [];
  for (const key of ['solar', 'lunar']) {
    const passage = astronomy[key];
    if (!passage) continue;
    const solar = key === 'solar';
    const radius = skyDiscRadius(radii[key], (solar ? astronomy.sun : astronomy.moon).altitude);
    // A common top and horizon preserve relative heights at every season.
    const center = skyPoint(passage.samples[passage.index], width, height, top);
    const light = skyLight(astronomy, solar, solar ? sunlight : clarity, visibility);
    bodies.push({ solar, passage, top, center, radius, light });
  }
  return bodies;
}

// A sunset halo reaches six disc radii. Keep its extra drawing area outside
// the track coordinates, and stop at the viewport on narrow screens.
function skyCanvasMargins({left, right}, viewportWidth) {
  const margin = 80;
  const side = Math.max(0, Math.floor(Math.min(margin, left, viewportWidth - right)));
  return {side, bottom:margin};
}

function drawSkyTrack(ctx, passage, width, height, top, day, lightSky = false) {
  const { samples, index } = passage;
  if (samples.length < 2) return;
  const points = samples.map(sample => skyPoint(sample, width, height, top));
  const x0 = Math.min(...points.map(p => p.x)), x1 = Math.max(...points.map(p => p.x));
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || Math.abs(x1 - x0) < .5) return;
  const center = points[index];
  ctx.save();
  const color = lightSky ? (day ? '#ad571c' : '#39577d') : (day ? '#ffdf91' : '#d2ecff');
  const fade = ctx.createLinearGradient(x0, 0, x1, 0);
  fade.addColorStop(0, color + '00');
  fade.addColorStop(.04, color);
  fade.addColorStop(.96, color);
  fade.addColorStop(1, color + '00');
  ctx.strokeStyle = fade;
  ctx.lineWidth = day ? 1.15 : .95;
  ctx.lineCap = ctx.lineJoin = 'round';
  const opacity = ctx.globalAlpha;
  for (const future of [false, true]) {
    ctx.globalAlpha = opacity * (day ? (future ? .48 : .64) : (future ? .52 : .68));
    ctx.setLineDash(future ? [.8, 4] : []);
    ctx.beginPath();
    ctx.moveTo(center.x, center.y);
    const step = future ? 1 : -1;
    for (let i = index + step; points[i]; i += step) ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSkyTracks(ctx, bodies, width, height, lightSky = false) {
  for (const { passage, top, solar } of bodies) {
    drawSkyTrack(ctx, passage, width, height, top, solar, lightSky);
  }
  // Only erase the track under a visible disc.
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  for (const { center, radius, light } of bodies) {
    if (!light.opacity) continue;
    ctx.globalAlpha = light.opacity;
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.restore();
}

function twilightIntensity(altitude, score, lowCloud, wet) {
  const fade = x => Math.max(0, Math.min(1, x));
  const window = fade((altitude + 10) / 7) * fade((9 - altitude) / 8);
  return window * (.14 + .86 * score) * (1 - .85 * fade(lowCloud)) * (wet ? .12 : 1);
}

// Build the bands of twilight once per minute. High clouds catch the last warm light.
function twilightSky(dawn, highCloud, progress, heroWidth, skyWidth, left = (skyWidth - heroWidth) / 2) {
  const layer = document.createElement('canvas');
  layer.width = 800;
  layer.height = 360;
  const sky = layer.getContext('2d');
  const wash = sky.createLinearGradient(0, 0, 0, 360);
  const stops = dawn
    ? ['#43578b', '#877fa5', '#dd968e', '#ffbf80', '#c17f8397', '#9378a400']
    : ['#263864', '#6d5685', '#d96168', '#ff944f', '#af5967aa', '#65488a00'];
  [0, .23, .39, .49, .63, 1].forEach((offset, i) => wash.addColorStop(offset, stops[i]));
  sky.fillStyle = wash;
  sky.fillRect(0, 0, 800, 360);
  // The track may share the hero with the left column of weather readings.
  const sunX = layer.width * (left + trackX(progress) * heroWidth) / skyWidth;
  sky.translate(sunX, 173);
  sky.scale(Math.min(1, 720 / skyWidth), .34);
  const light = sky.createRadialGradient(0, 0, 0, 0, 0, 340);
  light.addColorStop(0, '#ffdf9cca');
  light.addColorStop(.48, '#ffab6b66');
  light.addColorStop(1, '#ff945000');
  sky.fillStyle = light;
  sky.fillRect(-340, -340, 680, 680);
  sky.resetTransform();
  // Stable overlapping wisps avoid flicker when resizing or returning to the page.
  for (let i = 0; i < 72; i++) {
    const x = (i * 307) % 880 - 40, y = 62 + (i * 47) % 157;
    const w = 58 + 45 * Math.sin(i * 1.7), h = 2.8 + 2 * Math.cos(i * .82);
    sky.save();
    sky.translate(x, y + 9 * Math.sin(x / 145));
    sky.rotate((dawn ? 1 : -1) * (.04 + .035 * Math.cos(i / 5)));
    sky.scale(w, h);
    const tint = sky.createRadialGradient(0, 0, 0, 0, 0, 1);
    tint.addColorStop(0, i % 3 ? '#ffdcaa' : '#684676');
    tint.addColorStop(1, i % 3 ? '#ffb58000' : '#68467600');
    sky.globalAlpha = (.1 + .48 * highCloud) * (1 - Math.abs(y - 145) / 130);
    sky.fillStyle = tint;
    sky.fillRect(-1, -1, 2, 2);
    sky.restore();
  }
  return layer;
}

function drawOrb(ctx, radius, fill) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function smoothSkyFade(value, from, to) {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

// Layer percentages overlap. Use the reported total where possible and
// assume random overlap only for rendering when the total is missing.
function skyCloudCover(total, low, mid, high, fallback = 0) {
  const fraction = v => Math.max(0, Math.min(1, v / 100));
  if (Number.isFinite(total)) return fraction(total);
  const layers = [low, mid, high].filter(Number.isFinite);
  return layers.length ? 1 - layers.reduce((clear, v) => clear * (1 - fraction(v)), 1) : fraction(fallback);
}

// Total cover spans the whole sky. Even a full deck of high cloud can
// transmit moonlight. Opaque low clouds and overlapping decks block more.
function skyClarity(cover, low, mid, high, wet) {
  const unclassified = Math.max(0, cover - low - mid - high);
  const shade = .1 * cover + .94 * low + .65 * mid + .22 * high + .8 * unclassified;
  return Math.max(0, 1 - shade) * (wet ? .3 : 1);
}

function skyLight({ sun, moon, illumination }, solar, clarity, visibility) {
  const altitude = solar ? sun.altitude : moon.altitude;
  const daylight = smoothSkyFade(sun.altitude * 180 / Math.PI, -6, 9);
  const haze = 1 - smoothSkyFade(visibility, 1000, 24000);
  // Approximate the longer optical path near the horizon. Blue light is
  // attenuated faster than green. These RGB values are a visual estimate.
  const path = 1 / (.025 + .975 * Math.max(0, Math.sin(altitude)));
  // Daylight scattered in front of the Moon washes out the warm tint.
  // Keep the Sun's stronger extinction and a soft amber Moon in twilight.
  const reddening = (path - 1) * (1 + .65 * haze) * (solar ? 1 : .44 * (1 - daylight) + .025 * daylight);
  const base = solar ? [255, 255, 252] : [249 - 20 * daylight, 246 - 5 * daylight, 236 + 19 * daylight];
  const rgb = base.map((channel, i) => Math.round(channel * Math.exp(-[0, .024, .071][i] * reddening)));
  const phase = solar ? 1 : smoothSkyFade(illumination.fraction, .008, .065);
  const contrast = solar ? 1 : (1 - .39 * daylight) * (.68 + .32 * Math.sqrt(illumination.fraction));
  const air = smoothSkyFade(visibility, 400, 4000) * Math.exp(-.044 * haze * (path - 1));
  // Lift partially obscured discs locally, preserving fog and lunar phase.
  const opacity = clarity ** .75 * phase * contrast * air;
  const glow = solar ? 1 : (1 - daylight) * illumination.fraction;
  return { rgb, opacity: opacity < .055 ? 0 : opacity, glow, haze };
}

// Keep the Moon's scattered light concentrated around the illuminated limb.
function drawMoonGlow(ctx, radius, { rgb, glow, haze, opacity }, rotation, fraction) {
  if (!glow) return;
  const tint = [193, 207, 226];
  const color = rgb.map((v, i) => Math.round(v * .42 + tint[i] * .58)).join(',');
  const extent = radius * (4.2 + haze);
  const offset = radius * (1 - fraction) * .82;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.translate(offset * Math.cos(rotation), offset * Math.sin(rotation));
  const gradient = ctx.createRadialGradient(0, 0, radius * .1, 0, 0, extent);
  const strength = glow * .28 * (1 + .35 * haze) * Math.sqrt(opacity);
  for (const [at, weight] of [[0, 1], [.08, .72], [.22, .39], [.45, .15], [.72, .035], [1, 0]]) {
    gradient.addColorStop(at, `rgba(${color},${weight * strength})`);
  }
  drawOrb(ctx, extent, gradient);
  ctx.restore();
}

// Small lens reflections follow the optical axis, never the Moon's track.
function drawLensFlare(ctx, bodies, width, height) {
  const sun = bodies.find(body => body.solar);
  if (!sun) return;
  const { center, radius, light } = sun;
  const dx = width * .44 - center.x, dy = height * .64 - center.y;
  const distance = Math.hypot(dx, dy);
  const strength = smoothSkyFade(light.opacity, .48, .96) * (1 - .8 * light.haze) *
    smoothSkyFade(distance, radius * 1.8, radius * 5);
  if (!strength) return;
  const span = Math.min(distance, radius * 7.5);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (const [position, size, color, alpha] of [
    [.43, .28, '255,226,166', .25],
    [.7, .56, '137,243,241', .17],
    [1.08, .19, '177,228,255', .27]
  ]) {
    const x = center.x + span * position * dx / distance, y = center.y + span * position * dy / distance;
    const r = radius * size;
    if (bodies.some(b => Math.hypot(x - b.center.x, y - b.center.y) < r + b.radius + 3)) continue;
    const spot = ctx.createRadialGradient(x, y, 0, x, y, r);
    for (const [offset, gain] of [[0, .7], [.56, .8], [.73, 1], [1, 0]]) {
      spot.addColorStop(offset, `rgba(${color},${gain * strength * alpha})`);
    }
    ctx.fillStyle = spot;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.restore();
}

// Continuous falloff from the photosphere into the sky: avoid a dark outline
// between the bright disc and the glow. Only clear, direct sunlight has glints.
function drawSolarDisc(ctx, radius, { rgb, haze, opacity }, { extent = 6, glintScale = 1 } = {}) {
  const clear = smoothSkyFade(opacity, .35, .96) * (1 - .82 * haze);
  const high = smoothSkyFade(rgb[2], 65, 225);
  const white = rgb.map(c => Math.round(c + (255 - c) * (.26 + .68 * high)));
  const warm = [255, Math.round(rgb[1] * .91), Math.round(rgb[2] * .66)];
  const outer = [255, Math.round(rgb[1] * .96), Math.round(rgb[2] * (.78 + .22 * high))];
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, extent * radius);
  // The card keeps the same photosphere, but compresses the atmospheric tail.
  const stop = (r, color, alpha) => {
    const at = r <= 1 ? r : 1 + (r - 1) * (extent - 1) / 5;
    glow.addColorStop(at / extent, `rgba(${color.join(',')},${alpha})`);
  };
  stop(0, white, 1);
  stop(.55 + .22 * high, white, 1);
  stop(.93, rgb, .99);
  stop(1, rgb, .97);
  stop(1.08, warm, .76);
  stop(1.23, warm, .51);
  stop(1.54, warm, .29);
  stop(2, outer, .15 + .055 * haze);
  stop(2.8, outer, .076 + .04 * haze);
  stop(4, outer, .025 + .02 * haze);
  stop(6, outer, 0);
  drawOrb(ctx, extent * radius, glow);
  if (!clear) return;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha *= clear * (.38 + .62 * high);
  // The bright core masks the roots of the soft, tapered diffraction streaks.
  for (const [axis, length, width, gain] of [
    [.28, 4.7, .21, .66], [1.85, 3.65, .17, .53], [1.06, 3.1, .23, .42], [-.5, 2.95, .22, .37]
  ]) {
    ctx.save();
    ctx.rotate(axis);
    ctx.scale(radius * length * glintScale, radius * width);
    const ray = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [d, a] of [[0, 1], [.25, .65], [.5, .21], [.75, .045], [1, 0]]) {
      ray.addColorStop(d, `rgba(${white.join(',')},${a * gain})`);
    }
    drawOrb(ctx, 1, ray);
    ctx.restore();
  }
  ctx.restore();
}

// One sunlit outline for both the Canvas sky and the SVG forecast.
function lunarDiscPath(fraction, radius, cx = 0, cy = 0) {
  const terminator = radius * (1 - 2 * fraction);
  const edge = Math.abs(terminator) < .01 ? 'L' : `A${Math.abs(terminator)} ${radius} 0 0 ${terminator < 0 ? 1 : 0}`;
  return `M${cx} ${cy - radius} A${radius} ${radius} 0 0 1 ${cx} ${cy + radius} ${edge} ${cx} ${cy - radius}Z`;
}

// NASA SVS CGI Moon Kit, LROC WAC color mosaic, centered on 0° longitude.
// Only load it when the Moon is visible. Keep the vector phase if it fails.
let lunarMap, lunarMapRequest;
function loadLunarMap() {
  if (!lunarMapRequest) lunarMapRequest = new Promise(resolve => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      try {
        ctx.drawImage(image, 0, 0);
        lunarMap = ctx.getImageData(0, 0, canvas.width, canvas.height);
      } catch { /* A local file preview may not allow canvas pixel reads. */ }
      resolve(lunarMap);
    };
    image.onerror = () => resolve(null);
    image.src = '/vendor/lroc_color_poles_1k.jpg';
  });
  return lunarMapRequest;
}

// Project the lunar pole onto the observer's screen independently of the bright limb.
// Astronomy Engine's local axes point north, west and up.
function lunarView(now, observer, { azimuth, airlessAltitude: altitude }) {
  const axis = Astronomy.RotationAxis('Moon', now).north;
  const pole = Astronomy.RotateVector(Astronomy.Rotation_EQJ_HOR(now, observer), axis);
  const right = pole.x * Math.sin(azimuth) + pole.y * Math.cos(azimuth);
  const up = pole.z * Math.cos(altitude) + Math.sin(altitude) * (pole.x * Math.cos(azimuth) - pole.y * Math.sin(azimuth));
  const { elat, elon } = Astronomy.Libration(now);
  return { tilt: Math.atan2(right, up), lat: elat * Math.PI / 180, lon: elon * Math.PI / 180 };
}

// Inverse orthographic projection with bilinear sampling. Rebuild only on a new sky calculation.
function lunarSurface(map, { tilt, lat, lon }, rotation, fraction, rgb, size = 256) {
  const layer = document.createElement('canvas');
  layer.width = layer.height = size;
  const ctx = layer.getContext('2d');
  const pixels = ctx.createImageData(size, size);
  const sin = Math.sin(tilt - rotation), cos = Math.cos(tilt - rotation);
  const b = Math.sin(lat), c = Math.cos(lat);
  const sunZ = 2 * fraction - 1, sunX = Math.sqrt(1 - sunZ * sunZ);
  const mw = map.width, mh = map.height, mdata = map.data;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (2 * i + 1) / size - 1, y = (2 * j + 1) / size - 1;
    const r2 = x * x + y * y;
    if (r2 > 1.04) continue;
    const z = Math.sqrt(Math.max(0, 1 - r2));
    const east = x * cos + y * sin, north = x * sin - y * cos;
    const longitude = lon + Math.atan2(east, z * c - north * b);
    const latitude = Math.asin(Math.max(-1, Math.min(1, north * c + z * b)));
    const fx = ((1.5 + longitude / (2 * Math.PI)) % 1) * mw - .5;
    const fy = Math.max(0, Math.min(mh - 1.001, (.5 - latitude / Math.PI) * mh - .5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const wx = fx - x0, wy = fy - y0;
    const x0w = (x0 + mw) % mw, x1w = (x0w + 1) % mw;
    const y1 = Math.min(mh - 1, y0 + 1);
    const p00 = (y0 * mw + x0w) * 4, p10 = (y0 * mw + x1w) * 4;
    const p01 = (y1 * mw + x0w) * 4, p11 = (y1 * mw + x1w) * 4;
    const dest = (j * size + i) * 4;
    const incidence = Math.max(0, x * sunX + z * sunZ);
    const light = (.56 + .44 * smoothSkyFade(incidence, 0, .33)) * (.84 + .16 * Math.sqrt(z));
    for (let k = 0; k < 3; k++) {
      const top = mdata[p00 + k] * (1 - wx) + mdata[p10 + k] * wx;
      const bot = mdata[p01 + k] * (1 - wx) + mdata[p11 + k] * wx;
      const sample = top * (1 - wy) + bot * wy;
      const albedo = Math.min(1.18, .28 + sample / 212);
      pixels.data[dest + k] = rgb[k] * light * albedo * 1.1;
    }
    pixels.data[dest + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fill(new Path2D(lunarDiscPath(fraction, size / 2, size / 2, size / 2)));
  return layer;
}

// Pre-project one full unclipped lunar sphere per libration bucket so scrubbing
// across hours only composites a GPU-friendly masked/rotated drawImage (<0.1ms).
const lunarSphereCache = new Map();
let lunarScratchCanvas = null;

function lunarSphereLayer(map, lat, lon, size = 96) {
  const key = `${size}/${Math.round(lat * 40)}/${Math.round(lon * 40)}`;
  const cached = lunarSphereCache.get(key);
  if (cached) return cached;
  const layer = document.createElement('canvas');
  layer.width = layer.height = size;
  const ctx = layer.getContext('2d');
  const pixels = ctx.createImageData(size, size);
  const b = Math.sin(lat), c = Math.cos(lat);
  const mw = map.width, mh = map.height, mdata = map.data;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (2 * i + 1) / size - 1, y = (2 * j + 1) / size - 1;
    const r2 = x * x + y * y;
    if (r2 > 1.04) continue;
    const z = Math.sqrt(Math.max(0, 1 - r2));
    const east = x, north = -y;
    const longitude = lon + Math.atan2(east, z * c - north * b);
    const latitude = Math.asin(Math.max(-1, Math.min(1, north * c + z * b)));
    const fx = ((1.5 + longitude / (2 * Math.PI)) % 1) * mw - .5;
    const fy = Math.max(0, Math.min(mh - 1.001, (.5 - latitude / Math.PI) * mh - .5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const wx = fx - x0, wy = fy - y0;
    const x0w = (x0 + mw) % mw, x1w = (x0w + 1) % mw;
    const y1 = Math.min(mh - 1, y0 + 1);
    const p00 = (y0 * mw + x0w) * 4, p10 = (y0 * mw + x1w) * 4;
    const p01 = (y1 * mw + x0w) * 4, p11 = (y1 * mw + x1w) * 4;
    const dest = (j * size + i) * 4;
    const limb = .84 + .16 * Math.sqrt(z);
    for (let k = 0; k < 3; k++) {
      const top = mdata[p00 + k] * (1 - wx) + mdata[p10 + k] * wx;
      const bot = mdata[p01 + k] * (1 - wx) + mdata[p11 + k] * wx;
      const sample = top * (1 - wy) + bot * wy;
      const albedo = Math.min(1.18, .28 + sample / 212);
      pixels.data[dest + k] = Math.min(255, 255 * limb * albedo * 1.1);
    }
    pixels.data[dest + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  if (lunarSphereCache.size >= 12) lunarSphereCache.clear();
  lunarSphereCache.set(key, layer);
  return layer;
}

// Fixed logical canvas size for hourly celestial icons.
// Never derive backing-store size from canvas.clientWidth: if CSS sizing is
// delayed or missing, reading clientWidth after writing canvas.width creates a
// positive feedback loop (width *= dpr on every hover) that grows unboundedly.
function prepareHourlyCelestialCanvas(canvas, defaultSize = 40) {
  const raw = Number(canvas.dataset.size);
  const cssSize = Number.isFinite(raw) && raw >= 24 && raw <= 64 ? raw : defaultSize;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const px = Math.round(cssSize * dpr);
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  return { ctx, cssSize, dpr };
}

// Render the Hero-consistent Solar disc (photosphere + atmospheric reddening + diffraction rays)
// on a fixed transparent canvas; compact glow leaves room for a readable disc.
function drawHourlySunIcon(canvas, date, latitude, longitude, cacheEntry) {
  if (!canvas || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  let appearance = cacheEntry?.appearance;
  if (!appearance) {
    appearance = lunarAppearance(date, latitude, longitude);
    if (cacheEntry) cacheEntry.appearance = appearance;
  }
  const target = prepareHourlyCelestialCanvas(canvas, 40);
  if (!target) return appearance;
  const { ctx, cssSize } = target;
  const half = cssSize / 2;
  const sunUp = appearance.sun.clearance >= 0;
  const r = hourlyCelestialRadii(appearance, cssSize).solar;
  ctx.save();
  ctx.translate(half, half);
  if (sunUp) {
    const light = skyLight(appearance, true, 1, 24000);
    // Keep the true scaled photosphere radius matching the Moon's angular scale,
    // fitting the compact glow cleanly inside the fixed canvas.
    const extent = Math.min(2.1, (half - 1.5) / r);
    drawSolarDisc(ctx, r, { ...light, opacity: Math.max(.88, light.opacity) }, { extent, glintScale: .42 });
  } else {
    // Below horizon: clean, understated recessed ring matching the true angular radius
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(18, 42, 68, 0.36)';
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = 'rgba(176, 210, 240, 0.56)';
    ctx.stroke();
  }
  ctx.restore();
  return appearance;
}

// Render an accurate textured Moon phase consistent with the Hero Moon.
function drawHourlyMoonIcon(canvas, date, latitude, longitude, cacheEntry) {
  if (!canvas || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  let appearance = cacheEntry?.appearance;
  let view = cacheEntry?.view;
  if (!appearance || !view) {
    const observer = new Astronomy.Observer(latitude, longitude, 0);
    appearance = lunarAppearance(date, latitude, longitude);
    view = lunarView(date, observer, appearance.moon);
    if (cacheEntry) {
      cacheEntry.appearance = appearance;
      cacheEntry.view = view;
    }
  }
  const target = prepareHourlyCelestialCanvas(canvas, 40);
  if (!target) return appearance;
  const { ctx, cssSize, dpr } = target;
  const half = cssSize / 2;
  const { moon, illumination, rotation } = appearance;
  const light = skyLight(appearance, false, 1, 24000);
  const moonUp = moon.clearance >= 0;
  const rgb = moonUp ? light.rgb : [206, 220, 238];
  const r = hourlyCelestialRadii(appearance, cssSize).lunar;
  ctx.save();
  ctx.translate(half, half);
  if (moonUp && light.glow > 0) {
    // Keep offset + extent strictly inside (half - 1.5px) so lunar glow never clips to a square.
    const maxGlowSpan = half - 1.5;
    const spanFactor = (4.2 + light.haze) + (1 - illumination.fraction) * .82;
    const glowRadius = Math.min(r * .56, maxGlowSpan / Math.max(4.2, spanFactor));
    drawMoonGlow(ctx, glowRadius, { ...light, opacity: Math.max(.78, light.opacity) }, rotation, illumination.fraction);
  }
  // Subtle earthshine silhouette so crescents and dark limb stay legible
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = moonUp ? 'rgba(130, 162, 198, 0.14)' : 'rgba(18, 42, 68, 0.34)';
  ctx.fill();
  ctx.lineWidth = .75;
  ctx.strokeStyle = moonUp ? 'rgba(202, 228, 252, 0.24)' : 'rgba(176, 210, 240, 0.34)';
  ctx.stroke();
  if (illumination.fraction > .004) {
    if (lunarMap) {
      const bufSize = 96;
      if (!lunarScratchCanvas) {
        lunarScratchCanvas = document.createElement('canvas');
        lunarScratchCanvas.width = lunarScratchCanvas.height = bufSize;
      }
      const sctx = lunarScratchCanvas.getContext('2d');
      const bufHalf = bufSize / 2;
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.globalCompositeOperation = 'source-over';
      sctx.clearRect(0, 0, bufSize, bufSize);
      // Draw full pre-projected lunar texture rotated by the lunar pole tilt
      const sphere = lunarSphereLayer(lunarMap, view.lat, view.lon, bufSize);
      sctx.save();
      sctx.translate(bufHalf, bufHalf);
      sctx.rotate(view.tilt);
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(sphere, -bufHalf, -bufHalf, bufSize, bufSize);
      sctx.restore();
      // Soft terminator shading along the phase direction
      sctx.save();
      sctx.translate(bufHalf, bufHalf);
      sctx.rotate(rotation);
      const termX = bufHalf * (1 - 2 * illumination.fraction);
      const grad = sctx.createLinearGradient(termX - bufHalf * .22, 0, termX + bufHalf * .65, 0);
      grad.addColorStop(0, 'rgba(255,255,255,0.52)');
      grad.addColorStop(.45, 'rgba(255,255,255,0.88)');
      grad.addColorStop(1, 'rgba(255,255,255,1)');
      sctx.globalCompositeOperation = 'multiply';
      sctx.fillStyle = grad;
      sctx.fillRect(-bufHalf, -bufHalf, bufSize, bufSize);
      // Tint with atmospheric RGB (warm near horizon, silvery high up)
      if (rgb[0] < 252 || rgb[1] < 252 || rgb[2] < 252) {
        sctx.fillStyle = `rgb(${rgb.join(',')})`;
        sctx.fillRect(-bufHalf, -bufHalf, bufSize, bufSize);
      }
      // Clip to exact lit phase silhouette
      sctx.globalCompositeOperation = 'destination-in';
      sctx.fill(new Path2D(lunarDiscPath(illumination.fraction, bufHalf, 0, 0)));
      sctx.restore();
      if (moonUp) {
        ctx.shadowBlur = Math.min(3.2, r * .3) * dpr;
        ctx.shadowColor = `rgba(202,225,255,${.52 * Math.sqrt(Math.max(.18, light.glow))})`;
      } else {
        ctx.globalAlpha = .64;
      }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(lunarScratchCanvas, -r, -r, 2 * r, 2 * r);
    } else {
      ctx.rotate(rotation);
      if (moonUp) {
        ctx.shadowBlur = Math.min(3.2, r * .3) * dpr;
        ctx.shadowColor = `rgba(202,225,255,${.52 * Math.sqrt(Math.max(.18, light.glow))})`;
      } else {
        ctx.globalAlpha = .64;
      }
      ctx.fillStyle = `rgb(${rgb.join(',')})`;
      ctx.fill(new Path2D(lunarDiscPath(illumination.fraction, r)));
    }
  }
  ctx.restore();
  return appearance;
}

function drawLunarDisc(ctx, sky, radius, { rgb, glow }) {
  const { rotation, illumination: { fraction } } = sky;
  ctx.rotate(rotation);
  const transform = ctx.getTransform();
  const scale = Math.hypot(transform.a, transform.b);
  ctx.shadowBlur = radius * .54 * scale;
  ctx.shadowColor = `rgba(202,225,255,${.54 * Math.sqrt(glow)})`;
  if (lunarMap && sky.view) {
    const targetSize = Math.max(64, Math.min(128, Math.ceil(radius * 2 * Math.max(1, scale) * 1.25 / 16) * 16));
    if (!sky.surface || sky.surface.width < targetSize) {
      sky.surface = lunarSurface(lunarMap, sky.view, rotation, fraction, rgb, targetSize);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sky.surface, -radius, -radius, 2 * radius, 2 * radius);
  } else {
    ctx.fillStyle = `rgb(${rgb.join(',')})`;
    ctx.fill(new Path2D(lunarDiscPath(fraction, radius)));
  }
}

function drawSkyBodies(ctx, sky, bodies, height) {
  const { rotation, illumination } = sky;
  const horizonY = Number.isFinite(height) ? height - 21 : Infinity;
  let anyNearHorizon = false;
  for (const { center, solar, radius, light } of bodies) {
    if (!light.opacity) continue;
    if (center.y + radius * 1.15 > horizonY) anyNearHorizon = true;
    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.globalAlpha = light.opacity;
    if (solar) drawSolarDisc(ctx, radius, light);
    else {
      drawMoonGlow(ctx, radius, light, rotation, illumination.fraction);
      drawLunarDisc(ctx, sky, radius, light);
    }
    ctx.restore();
  }
  // Softly fade the lower limb below the horizon when a body is rising or setting,
  // leaving upper atmospheric glow and the horizon track intact.
  if (anyNearHorizon && typeof ctx.createLinearGradient === 'function' && typeof ctx.fillRect === 'function') {
    for (const { center, radius, light } of bodies) {
      if (!light.opacity || center.y + radius * 1.15 <= horizonY) continue;
      ctx.save();
      const maskTop = horizonY + 1;
      const maskBottom = horizonY + radius * 1.35;
      const extent = radius * 6.2;
      const veil = ctx.createLinearGradient(0, maskTop, 0, maskBottom);
      veil.addColorStop(0, 'rgba(0,0,0,0)');
      veil.addColorStop(.38, 'rgba(0,0,0,.64)');
      veil.addColorStop(.78, 'rgba(0,0,0,.88)');
      veil.addColorStop(1, 'rgba(0,0,0,.95)');
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.fillStyle = veil;
      ctx.fillRect(center.x - extent, maskTop, extent * 2, extent);
      ctx.restore();
    }
  }
}

// Cache the sun shafts between sky updates. Their origin follows the projected Sun.
function clearingRays(width, height, x, y, light) {
  if (height - y < 42 || !width) return null;
  const layer = document.createElement('canvas');
  layer.width = Math.min(720,width);
  layer.height = Math.min(480,height);
  const ctx = layer.getContext('2d');
  ctx.scale(layer.width/width, layer.height/height);
  ctx.translate(x,y);
  const length = height-y;
  for (const [angle,spread] of [[-.38,.13],[-.13,.035],[.09,.086],[.36,.04]]) {
    ctx.save();
    ctx.rotate(angle);
    const glow = ctx.createLinearGradient(0,0,0,length);
    glow.addColorStop(0,'#fff8de00');
    glow.addColorStop(.34,'rgba(255,241,197,' + .17*light + ')');
    glow.addColorStop(1,'#fff8de00');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.moveTo(0,0);
    ctx.lineTo(-length*spread,length);
    ctx.lineTo(length*spread,length);
    ctx.fill();
    ctx.restore();
  }
  return layer;
}

const starTints = ['224,238,255', '238,244,255', '255,241,218', '207,228,255'];

function updateSky(current, location, forecast) {
  const weather = skyWeather(current, forecast.hourly);
  const { mode, rain, snow, storm, wet, low, mid, high, cover, haze, visibility, clarity, sunlight, wind, drift, strength } = weather;
  const canvas = document.getElementById('sky');
  const { latitude, longitude } = location;
  const twilightEvents = solarEvents(forecast.daily).map(({ kind, time }) => ({
    kind, date: Date.parse(time + 'Z') - (forecast.utc_offset_seconds || 0) * 1000,
    score: twilightQuality(forecast.hourly, time)
  }));
  const key = [latitude, longitude, ...Object.values(weather),
    ...twilightEvents.flatMap(event => [event.date, event.score])].join('/');
  if (canvas.dataset.weather === key) return;
  canvas.dataset.weather = key;
  canvas.stop?.();
  const ctx = canvas.getContext('2d');
  const celestialCanvas = document.getElementById('celestial-sky');
  const celestialFrame = celestialCanvas.parentElement;
  const celestialContext = celestialCanvas.getContext('2d');
  if (!ctx || !celestialContext) return;
  let skin = document.documentElement.dataset.skin;
  let tone = document.documentElement.dataset.tone;
  const countdown = document.getElementById('solar-countdown');
  let scenery, frameLeft, reflection, mistStrip, moonHalo;
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const particles = Array.from({ length: 260 }, (_, idx) => ({
    x: Math.random(),
    y: Math.random(),
    z: .25 + Math.random() * .75,
    tintIdx: idx % 7 === 0 ? 2 : idx % 5 === 0 ? 3 : idx % 2,
    phase: idx * 1.37
  }));
  const highAmount = Math.max(high, .24 * mid);
  const lowAmount = Math.max(low, .77 * mid, cover - high - mid, wet ? .72 : 0);
  const cloudKey = `${Math.round(highAmount * 50)}/${Math.round(lowAmount * 50)}`;
  let clouds;
  if (canvas._cloudCache?.key === cloudKey) {
    clouds = canvas._cloudCache.clouds;
  } else {
    clouds = [
      cloudBank(highAmount, true, 739),
      cloudBank(lowAmount, false, 294)
    ].filter(Boolean);
    canvas._cloudCache = { key: cloudKey, clouds };
  }
  let frame, minuteTimer, width, height, last = 0, stopped = false, pausedUntil = 0;
  let scrolledPastHero = window.scrollY > 360;
  const ambientMotion = () => !scrolledPastHero && (skin === 'jade' ||
    (skin === 'sea' && (wind > 0 || reflection)) || (skin === 'iris' && palette?.stars > .02));
  const staticSky = () => motion.matches ||
    (!wet && (!clouds.length || !drift) && !ambientMotion());
  const frameInterval = () => {
    if (wet || storm) return scrolledPastHero ? 66 : 33;
    if (!clouds.length || !drift) return skin === 'sea' ? 80 : 125;
    return scrolledPastHero ? 140 : 66;
  };
  const starBuckets = Array.from({ length: starTints.length * 4 }, () => []);
  const rainBuckets = [[], [], []];
  const snowBuckets = [[], [], []];
  canvas.pauseBriefly = (ms = 220) => {
    pausedUntil = Math.max(pausedUntil, performance.now() + ms);
  };
  const degrees = radians => radians * 180 / Math.PI;
  let astronomy, astronomyMinute, twilight, twilightLayer, palette, waitingForMap = false;
  let dawn, sunProgress, lastSolarSpan = .78;
  let celestialWidth = 0, celestialHeight = 0, celestialScale = 0;
  let sideMargin = 0;

  function resizeCelestial() {
    const w = celestialFrame.clientWidth, h = celestialFrame.clientHeight;
    if (!w || !h) return;
    const rect = celestialFrame.getBoundingClientRect();
    frameLeft = rect.left;
    const {side, bottom} = skyCanvasMargins(rect, document.documentElement.clientWidth);
    const scale = Math.min(devicePixelRatio, 3);
    if (w !== celestialWidth || h !== celestialHeight || side !== sideMargin || scale !== celestialScale) {
      celestialWidth = w;
      celestialHeight = h;
      celestialScale = scale;
      sideMargin = side;
      const canvasWidth = w + 2 * side, canvasHeight = h + bottom;
      celestialCanvas.style.setProperty('--halo-margin', bottom + 'px');
      celestialCanvas.style.left = -side + 'px';
      celestialCanvas.style.width = canvasWidth + 'px';
      celestialCanvas.style.height = canvasHeight + 'px';
      celestialCanvas.width = Math.round(canvasWidth * scale);
      celestialCanvas.height = Math.round(canvasHeight * scale);
      celestialContext.setTransform(scale, 0, 0, scale, side * scale, 0);
    }
    if (astronomy && palette) drawSunAndMoon(astronomy);
  }

  function drawCelestialSky(tSec) {
    const now = new Date();
    const minute = Math.floor(now.getTime() / 60000);
    if (minute !== astronomyMinute || !palette) {
      if (minute !== astronomyMinute) {
        astronomyMinute = minute;
        astronomy = skyBodies(now, latitude, longitude);
        celestialCanvas.astronomy = astronomy;
        celestialCanvas.dispatchEvent(new Event('skychange'));
      }
      const { sun, noon } = astronomy;
      const sunAltitude = degrees(sun.altitude);
      const nearest = twilightEvents.reduce((best, event) =>
        !best || Math.abs(event.date - now.getTime()) < Math.abs(best.date - now.getTime()) ? event : best, null);
      const event = nearest && Math.abs(nearest.date - now.getTime()) < 2 * 3600000 ? nearest : null;
      dawn = event ? event.kind === 'sunrise' : now < noon;
      const sunSample = astronomy.solar?.samples[astronomy.solar.index];
      if (astronomy.solar?.spanScale) lastSolarSpan = astronomy.solar.spanScale;
      else if (twilightEvents.length >= 2) {
        const sr = twilightEvents.find(e => e.kind === 'sunrise');
        const ss = sr && twilightEvents.find(e => e.kind === 'sunset' && e.date > sr.date && e.date - sr.date < 86400000);
        if (ss) lastSolarSpan = skyPassageSpanScale(ss.date - sr.date, latitude);
      }
      sunProgress = sunSample ? (Number.isFinite(sunSample.horizon) ? sunSample.horizon : sunSample.progress)
        : (.5 + (dawn ? -.5 : .5) * lastSolarSpan);
      const fallback = (1 - low) ** 1.4 * (1 - .55 * mid) * (.55 + .45 * high);
      twilight = twilightIntensity(sunAltitude, event?.score ?? fallback, low, wet) *
        (1 - .85 * haze) * (.25 + .75 * smoothSkyFade(sunAltitude, -8, -1));
      const moonlight = clarity * astronomy.illumination.fraction * Math.max(0, Math.sin(astronomy.moon.altitude));
      palette = skyPalette(weather, sunAltitude, moonlight, dawn, twilight);
      if (skin) palette = skinPalette(skin, palette, weather, sunAltitude, tone);
      countdown.textContent = skin === 'obsidian' ? nextSolarLabel(twilightEvents, now) : '';
      document.body.classList.toggle('light-sky', useDarkSkyText(skin, palette, twilight));
      document.body.dataset.sky = sunAltitude < -3 ? 'night' : mode;
      document.body.style.setProperty('--sky-day', palette.daylight);
      document.body.style.setProperty('--sky-opacity', 1 - palette.daylight * (snow ? .33 : .15));
      if (themeMeta) themeMeta.content = `rgb(${palette.top.join(',')})`;
      canvas.style.background = skyBackground(palette, [], 0);
      const moonSample = astronomy.lunar?.samples[astronomy.lunar.index];
      const moonProgress = moonSample ? (Number.isFinite(moonSample.horizon) ? moonSample.horizon : moonSample.progress) : .5;
      const nightDirection = .5 + (moonProgress - .5) * moonlight;
      const lightProgress = nightDirection + (sunProgress - nightDirection) * smoothSkyFade(sunAltitude, -12, -3);
      for (const bank of clouds) bank.light(palette, lightProgress, sunAltitude, haze);
      drawSunAndMoon(astronomy);
    }
    if (twilightLayer) {
      ctx.save();
      ctx.globalAlpha = Math.pow(twilight, .8) * (skin === 'obsidian' ? .28 : 1);
      const extent = (celestialHeight - 21) * twilightLayer.height / 173;
      ctx.drawImage(twilightLayer, 0, 0, width, extent);
      ctx.restore();
    }
    if (palette.stars > .02) {
      const horizon = Math.min(height * .45, 410);
      const animateTwinkle = !motion.matches && !staticSky();
      // Reuse pre-allocated buckets by tint and alpha level to avoid per-frame allocations.
      for (let i = 0; i < starBuckets.length; i++) starBuckets[i].length = 0;
      for (const star of particles) {
        const extinction = 1 - smoothSkyFade(star.y, .52, 1);
        const twinkle = animateTwinkle ? .88 + .12 * Math.sin(tSec * 1.15 + star.phase) : 1;
        const alpha = palette.stars * star.z * .88 * extinction * twinkle;
        if (alpha < .025) continue;
        if (skin === 'iris' && star.z > .84 && animateTwinkle) {
          ctx.globalAlpha = alpha * (.72 + .28 * Math.sin(tSec * (1 + star.z) + star.phase));
          ctx.fillStyle = '#fff7e8';
          ctx.fillRect(star.x * width, star.y * horizon, 1.55, 1.55);
          ctx.globalAlpha = 1;
          continue;
        }
        const level = Math.min(3, Math.floor(alpha * 4));
        starBuckets[star.tintIdx * 4 + level].push(star);
      }
      const levelAlpha = [.15, .37, .62, .86];
      for (let t = 0; t < starTints.length; t++) {
        for (let lv = 0; lv < 4; lv++) {
          const group = starBuckets[t * 4 + lv];
          if (!group.length) continue;
          ctx.fillStyle = `rgba(${starTints[t]},${levelAlpha[lv]})`;
          ctx.beginPath();
          for (const star of group) {
            const sx = star.x * width, sy = star.y * horizon;
            if (star.z > .72) {
              const r = star.z * .92;
              ctx.moveTo(sx + r, sy);
              ctx.arc(sx, sy, r, 0, Math.PI * 2);
            } else {
              const s = star.z * 1.25;
              ctx.rect(sx, sy, s, s);
            }
          }
          ctx.fill();
        }
      }
    }
  }

  let rays;
  function drawSunAndMoon(astronomy) {
    const disc = celestialContext, width = celestialWidth, height = celestialHeight;
    if (!width || !height) return;
    disc.clearRect(-sideMargin, 0, celestialCanvas.width / celestialScale, celestialCanvas.height / celestialScale);
    const top = skin ? Math.max(height - 122, height - 21 - width * .66) : 28;
    const bodies = skyLayout(astronomy, width, height, clarity, visibility, sunlight, top);
    // Landscape skins reserve the left of the hero for local weather. Translate
    // the projected light into viewport coordinates for the full-width sky.
    const skyWidth = canvas.clientWidth;
    const offset = skin ? frameLeft : (skyWidth - width) / 2;
    const sun = bodies.find(body => body.solar);
    const moon = bodies.find(body => !body.solar);
    const source = sun?.light.opacity ? sun : moon;
    reflection = skin === 'sea' && !wet && source?.light.opacity && source.light.glow
      ? {x: source.center.x + offset, solar: source.solar, strength: source.light.opacity * source.light.glow}
      : null;
    if (skin === 'jade' && !mistStrip) mistStrip = valleyMist(tone);
    moonHalo = skin === 'iris' ? irisMoonHalo(ctx, moon, offset) : null;
    scenery = skin ? skinLandscape(skin, weather, palette, skyWidth, reflection, tone) : null;
    rays = weather.clearing && sun && sunlight > .14 && cover > .06
      ? clearingRays(skyWidth, height, sun.center.x + offset,
          sun.center.y, sunlight * (1 - haze)) : null;
    twilightLayer = twilight > .015 && canvas.clientWidth
      ? twilightSky(dawn, high, sunProgress, width, skyWidth, offset) : null;
    const lights = skin ? bodies.map(({center, light, solar}) =>
      ({center:{x:center.x + offset, y:center.y}, light, solar})) : bodies;
    canvas.style.background = skyBackground(palette, lights, skin ? skyWidth : width, height);
    if (!lunarMap && !waitingForMap && bodies.some(body => !body.solar && body.light.opacity)) {
      waitingForMap = true;
      loadLunarMap().then(map => {
        if (map && !stopped) resizeCelestial();
      });
    }
    disc.save();
    if (skin === 'obsidian') {
      disc.shadowColor = tone === 'silver' ? '#c6e3ffb0' : '#ffba62ad';
      disc.shadowBlur = 4 * celestialScale;
    }
    drawSkyTracks(disc, bodies, width, height, document.body.classList.contains('light-sky'));
    disc.restore();
    if (skin === 'obsidian') {
      for (const {center, light, radius} of bodies) {
        if (!light.opacity) continue;
        const r = radius * 2.6;
        const halo = disc.createRadialGradient(center.x,center.y,0,center.x,center.y,r);
        halo.addColorStop(0, tone === 'silver' ? '#c6e3ff55' : '#ffba6255');
        halo.addColorStop(1, 'transparent');
        disc.save();
        disc.globalAlpha = light.opacity * light.glow;
        disc.fillStyle = halo;
        disc.fillRect(center.x-r, center.y-r, 2*r, 2*r);
        disc.restore();
      }
    }
    drawLensFlare(disc, bodies, width, height);
    drawSkyBodies(disc, astronomy, bodies, height);
  }

  function paint(time) {
    const t = time / 1000;
    ctx.clearRect(0, 0, width, height);
    drawCelestialSky(t);
    let transmission = 1;
    for (const bank of clouds) {
      transmission *= 1 - bank.draw(ctx, width, height, t, drift * Math.min(7, .6 + .55 * wind), moonHalo);
    }
    if (moonHalo) {
      ctx.save();
      ctx.globalAlpha = .42 * transmission * moonHalo.strength;
      ctx.fillStyle = moonHalo.glow;
      ctx.fillRect(moonHalo.x - 68, moonHalo.y - 68, 136, 136);
      ctx.restore();
    }
    if (rays) ctx.drawImage(rays, 0, 0, width, celestialHeight);
    if (scenery) ctx.drawImage(scenery, 0, celestialHeight - 191, width, 260);
    if (mistStrip) drawValleyMist(ctx, mistStrip, width, celestialHeight - 21, t, weather, palette.daylight);
    if (skin === 'sea' && scenery && (wind > 0 || reflection) && !scrolledPastHero) {
      drawSeaRipples(ctx, width, celestialHeight - 21, t, wind, drift, palette.daylight, reflection);
    }
    if (storm && !motion.matches) {
      // Brief, localized illumination inside the cloud deck.
      const phase = t % 12;
      if (phase < .8) {
        const x = width * (.5 + .3 * Math.cos(Math.floor(t / 12) * 2.4));
        const flash = ctx.createRadialGradient(x, 35, 0, x, 35, Math.min(370, width * .78));
        flash.addColorStop(0, '#d8e4ff65');
        flash.addColorStop(.38, '#a5c1ff37');
        flash.addColorStop(1, '#93acff00');
        ctx.save();
        ctx.globalAlpha = smoothSkyFade(phase, 0, .12) * (1 - smoothSkyFade(phase, .12, .8));
        ctx.fillStyle = flash;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
    }
    if (wet) {
      const count = Math.min(particles.length, Math.ceil((25 + strength * (snow ? 245 : 160)) * width / 425));
      const slant = drift * Math.min(.55, wind * .045);
      // Reuse 3 depth buckets to cut per-frame array allocations and style/stroke calls.
      for (let b = 0; b < 3; b++) { rainBuckets[b].length = 0; snowBuckets[b].length = 0; }
      for (let i = 0; i < count; i++) {
        const p = particles[i];
        const flake = snow && (!rain || p.z < .65);
        const y = (p.y * height + t * (flake ? 32 : 230 + strength * 190) * p.z) % height;
        const dx = y * slant + (flake ? 12 * Math.sin(t + p.y * 40) : 0);
        const x = ((p.x * width + dx) % width + width) % width;
        const b = p.z < .5 ? 0 : p.z < .75 ? 1 : 2;
        if (flake) snowBuckets[b].push(x, y, p.z * 2.45);
        else rainBuckets[b].push(x, y, (7 + strength * 12) * p.z);
      }
      const snowStyles = ['rgba(247,251,255,0.32)', 'rgba(247,251,255,0.54)', 'rgba(247,251,255,0.78)'];
      const rainStyles = ['rgba(203,233,255,0.18)', 'rgba(203,233,255,0.31)', 'rgba(203,233,255,0.44)'];
      for (let b = 0; b < 3; b++) {
        const sb = snowBuckets[b];
        if (sb.length) {
          ctx.fillStyle = snowStyles[b];
          ctx.beginPath();
          for (let j = 0; j < sb.length; j += 3) {
            const x = sb[j], y = sb[j + 1], r = sb[j + 2];
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        const rb = rainBuckets[b];
        if (rb.length) {
          ctx.strokeStyle = rainStyles[b];
          ctx.beginPath();
          for (let j = 0; j < rb.length; j += 3) {
            const x = rb[j], y = rb[j + 1], length = rb[j + 2];
            ctx.moveTo(x, y);
            ctx.lineTo(x + slant * length, y + length);
          }
          ctx.stroke();
        }
      }
    }
  }

  function animate(time) {
    if (time >= pausedUntil && time - last >= frameInterval()) {
      paint(time);
      last = time;
      if (staticSky()) return scheduleMinute();
    }
    frame = requestAnimationFrame(animate);
  }

  function resizeSky() {
    resizeCelestial();
    const scale = Math.min(devicePixelRatio, window.innerWidth <= 540 ? 1.5 : 2);
    const nextW = canvas.clientWidth, nextH = canvas.clientHeight;
    const pxW = Math.round(nextW * scale), pxH = Math.round(nextH * scale);
    if (width === nextW && height === nextH && canvas.width === pxW && canvas.height === pxH) return;
    width = nextW;
    height = nextH;
    canvas.width = pxW;
    canvas.height = pxH;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    paint(motion.matches ? 1000 : performance.now());
  }

  const updateScrollThrottle = () => {
    const wasStatic = staticSky();
    scrolledPastHero = window.scrollY > 360;
    if (wasStatic !== staticSky()) updatePlayback();
  };
  function scheduleMinute() {
    minuteTimer = setTimeout(updatePlayback, 60000 - Date.now() % 60000);
  }

  function updatePlayback() {
    cancelAnimationFrame(frame);
    clearTimeout(minuteTimer);
    if (document.hidden) return;
    // A minute tick can bring out the first stars or start a reflection.
    if (staticSky()) {
      paint(1000);
      if (staticSky()) return scheduleMinute();
    }
    frame = requestAnimationFrame(animate);
  }

  const heroObserver = new ResizeObserver(() => {
    resizeCelestial();
    if (staticSky()) paint(1000);
  });
  heroObserver.observe(celestialFrame);
  canvas.refreshSkin = () => {
    mistStrip = null;
    skin = document.documentElement.dataset.skin;
    tone = document.documentElement.dataset.tone;
    palette = null;
    resizeCelestial();
    if (!staticSky()) paint(performance.now());
    updatePlayback();
  };
  window.addEventListener('resize', resizeSky);
  window.addEventListener('scroll', updateScrollThrottle, { passive: true });
  document.addEventListener('visibilitychange', updatePlayback);
  motion.addEventListener('change', updatePlayback);
  canvas.stop = () => {
    stopped = true;
    heroObserver.disconnect();
    clearTimeout(minuteTimer);
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', resizeSky);
    window.removeEventListener('scroll', updateScrollThrottle);
    document.removeEventListener('visibilitychange', updatePlayback);
    motion.removeEventListener('change', updatePlayback);
  };
  resizeSky();
  updatePlayback();
}
