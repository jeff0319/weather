/* Shared hourly timeline; snow keeps its native cm scale, rain uses mm. */
function compositeRain(h,i){return Number.isFinite(h.rain?.[i])&&Number.isFinite(h.showers?.[i])?h.rain[i]+h.showers[i]:null;}
function sunshineLayer(durations, cloudCover, step, id, mini) {
  const center = mini ? 13 : 29;
  const depth = mini ? 58 : 177;
  let artwork = `<defs>
    <radialGradient id="${id}-sunfall">
      <stop stop-color="#ffdb83" stop-opacity=".82"/>
      <stop offset=".45" stop-color="#ffda82" stop-opacity=".48"/>
      <stop offset=".78" stop-color="#ffe1a1" stop-opacity=".12"/>
      <stop offset="1" stop-color="#ffebbb" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="${id}-sunhalo">
      <stop stop-color="#ffe075" stop-opacity=".98"/>
      <stop offset=".43" stop-color="#ffcf46" stop-opacity=".72"/>
      <stop offset="1" stop-color="#ffbd32" stop-opacity="0"/>
    </radialGradient></defs>`;
  let start = 0;
  while (start < durations.length) {
    if (!(Number.isFinite(durations[start]) && durations[start] > 0)) {
      start++;
      continue;
    }
    let end = start;
    const stops = [];
    while (Number.isFinite(durations[end]) && durations[end] > 0) {
      stops.push(Math.min(1, durations[end] / 3600));
      end++;
    }
    const left = start * step;
    const width = (end - start) * step;
    const name = `${id}-sun-${start}`;
    const hourStops = stops.map((opacity, i) =>
      `<stop offset="${(i + .5) / stops.length}" stop-color="white" stop-opacity="${opacity}"/>`
    ).join('');
    // Overlapping soft pools widen with distance from each sunlit hour.
    for (let hour = start; hour < end; hour++) {
      const cover = cloudCover[hour];
      const fraction = Number.isFinite(cover) ? Math.min(100, Math.max(0, cover)) / 100 : 0;
      const transmission = 1 - 0.65 * fraction * fraction;
      const strength = stops[hour - start] * transmission;
      const reach = depth * (0.72 + 0.28 * transmission);
      for (const [distance, radius, gain] of [[0.12, 0.24, 0.38], [0.32, 0.36, 0.25], [0.58, 0.44, 0.15]]) {
        const spread = step * (1.2 + distance) + reach * distance * 0.24;
        const opacity = strength * gain * step / spread;
        artwork += `<ellipse cx="${(hour + 0.5) * step}" cy="${center + reach * distance}"
          rx="${spread}" ry="${reach * radius}" opacity="${opacity}" fill="url(#${id}-sunfall)"/>`;
      }
    }
    artwork += `<defs><linearGradient id="${name}-hours">
      <stop stop-color="white" stop-opacity="0"/>${hourStops}
      <stop offset="1" stop-color="white" stop-opacity="0"/>
    </linearGradient><mask id="${name}-mask">
      <rect x="${left}" y="0" width="${width}" height="${center + depth}" fill="url(#${name}-hours)"/>
    </mask></defs><g mask="url(#${name}-mask)">
      <ellipse cx="${left + width / 2}" cy="${center}" rx="${width / 2}" ry="${mini ? 4 : 8}" fill="url(#${id}-sunhalo)"/>
      <ellipse cx="${left + width / 2}" cy="${center}" rx="${width / 2}" ry="${mini ? 2 : 3.8}" fill="url(#${id}-sunhalo)"/>
    </g>`;
    start = end;
  }
  return artwork;
}
function dottedSeries(values, x, y, color, dash, thickness) {
  let path = '';
  let connected = false;
  values.forEach((value, i) => {
    if (Number.isFinite(value)) path += `${connected ? 'L' : 'M'}${x(i)},${y(value)} `;
    connected = Number.isFinite(value);
  });
  return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${thickness}" stroke-linecap="round" stroke-dasharray="${dash}"/>`;
}

function rainOutlook(h, now) {
  // The precipitation value timestamped 17:00 covers 16:00–17:00.
  const hours = h.time.slice(now + 1, now + 7).map((end, offset) => {
    const i = now + 1 + offset;
    const amount = h.precipitation?.[i];
    const code = h.weather_code?.[i];
    const types = {61:'小雨',63:'中雨',65:'大雨',71:'小雪',73:'中雪',75:'大雪'};
    const label = !Number.isFinite(amount) ? '暂无数据' : amount === 0 ? '无降水' :
      (types[code] || (Number.isFinite(code) && code >= 51 ? weather(code)[1] : '降水'));
    return {start:h.time[i-1],end,amount,label};
  });
  if (!hours.length) return '';
  const first = hours[0];
  const changed = hours.findIndex(hour => hour.label !== first.label);
  const length = changed < 0 ? hours.length : changed;
  const intensity = first.amount > 0 ? `，小时平均 ${first.amount.toFixed(1)} mm/h` : '';
  const summary = `${first.start.slice(11,16)} 起约 ${length} 小时${first.label}${intensity}` +
    (changed < 0 ? '' : `，${hours[changed].start.slice(11,16)} 起${hours[changed].label}`);
  return `<section class="rain-outlook"><strong>未来 ${hours.length} 小时降水</strong><p>${summary}</p></section>`;
}

const uvBands = [
  {max:3, color:'#85dfa2', label:'低'},
  {max:6, color:'#ffe052', label:'中等'},
  {max:8, color:'#ffab55', label:'高'},
  {max:11, color:'#ff6767', label:'很高'},
  {max:Infinity, color:'#d4a0ff', label:'极高'},
];

function compositeSvg(h,width,mini=false,nowTime=null,startHour=0,visibleHours=h.time.length,daily=null){
  const n=h.time.length,step=width/n,height=mini?144:418,base=mini?109:294,top=mini?42:106;
  const start = Math.max(0, Math.floor(startHour));
  const end = Math.min(n, Math.ceil(startHour + visibleHours));
  const values = [h.temperature_2m, h.apparent_temperature || []]
    .flatMap(series => series.slice(start, end)).filter(Number.isFinite);
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 10;
  const padding = Math.max(0.75, (high - low) * 0.07);
  const lo = low - padding, hi = high + padding;
  const barHeight = mini ? 23 : 53;
  const temperatureBottom = base - barHeight - (mini ? 3 : 21);
  const tx = i => (i + 0.5) * step;
  const ty = value => temperatureBottom - (value - lo) / (hi - lo) * (temperatureBottom - top);
  const tickHours = [1, 2, 3, 6, 12, 24].find(hours => hours * step >= 45) || 24;
  let lastDateX = -Infinity, lastHourX = -Infinity;
  const rainMax=Math.max(1,...h.time.map((_,i)=>compositeRain(h,i)).filter(Number.isFinite));
  const snowMax=Math.max(.1,...(h.snowfall||[]).filter(Number.isFinite));
  const id=mini?'mini':'main';let s=`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="none" role="img" aria-label="${mini?'全部日期缩略图':'云量、日照、气温、雨雪与风向趋势'}"><defs><linearGradient id="${id}-temp" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffe36f"/><stop offset="1" stop-color="#90f0d0"/></linearGradient><linearGradient id="${id}-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#f6dc694d"/><stop offset="1" stop-color="#82dec908"/></linearGradient></defs>`;
  // Draw one daylight interval per date using local timestamps from the API.
  const timeIndices = new Map(h.time.map((time, i) => [time, i]));
  function daylightX(time) {
    if (!time) return null;
    const index = timeIndices.get(time.slice(0,13) + ':00');
    return index === undefined ? null : (index + Number(time.slice(14,16)) / 60 + 0.5) * step;
  }
  s += `<rect width="${width}" height="${base}" fill="#0a1934" opacity=".25"/>`;
  (daily?.time || []).forEach((_, i) => {
    const left = daylightX(daily.sunrise?.[i]);
    const right = daylightX(daily.sunset?.[i]);
    if (left === null || right === null || right <= left) return;
    const length = right - left;
    const fade = Math.min(0.45, 1.25 * step / length);
    s += `<defs><linearGradient id="${id}-day-${i}">
      <stop stop-color="#92c1ed" stop-opacity="0"/>
      <stop offset="${fade}" stop-color="#92c1ed" stop-opacity=".15"/>
      <stop offset="${1-fade}" stop-color="#92c1ed" stop-opacity=".15"/>
      <stop offset="1" stop-color="#92c1ed" stop-opacity="0"/>
    </linearGradient></defs><rect x="${left}" width="${length}" height="${base}" fill="url(#${id}-day-${i})"/>`;
  });
  h.time.forEach((t,i)=>{
    if (i === 0 || t.slice(0,10) !== h.time[i-1].slice(0,10)) {
      const x = i * step;
      s += `<path d="M${x} 0V${height}" stroke="#cee4ff" opacity=".22"/>`;
      if (x - lastDateX >= (mini ? 34 : 42)) {
        s += `<text x="${x+5}" y="${height-5}" fill="#d6e5f5" font-size="${mini?10:12}">${t.slice(5,10).replace('-','/')}</text>`;
        lastDateX = x;
      }
    }

  });
  s += sunshineLayer(h.sunshine_duration || [], h.cloud_cover || [], step, id, mini);
  const cloudCenter = mini ? 23 : 49;
  const cloudRadius = mini ? 4.5 : 10;
  let cloud = [];
  function finishCloud() {
    if (!cloud.length) return;
    const left = cloud[0] * step;
    const right = (cloud[cloud.length - 1] + 1) * step;
    const edge = (i, side) => `${tx(i)},${cloudCenter + side * cloudRadius * h.cloud_cover[i] / 100}`;
    const upper = cloud.map(i => edge(i, -1));
    const lower = cloud.slice().reverse().map(i => edge(i, 1));
    const points = [`${left},${cloudCenter}`, ...upper, `${right},${cloudCenter}`, ...lower];
    s += `<path d="M${points.join('L')}Z" fill="#f4f8ff20" stroke="#eef6ff" stroke-width="${mini ? 1 : 1.8}" stroke-linejoin="round"/>`;
    cloud = [];
  }
  h.time.forEach((_, i) => {
    const cover = h.cloud_cover?.[i];
    if (Number.isFinite(cover) && cover > 0) cloud.push(i);
    else finishCloud();
  });
  finishCloud();
  if (values.length && lo <= 0 && hi >= 0) {
    const zeroY = ty(0);
    s += `<path d="M0 ${zeroY}H${width}" stroke="#c9e5ff" stroke-opacity=".62" stroke-width=".75" stroke-dasharray="3 5"><title>0°C</title></path>`;
    if (!mini) {
      for (let x = 6; x < width - 22; x += Math.max(160, 24 * step)) {
        s += `<text x="${x}" y="${zeroY-3}" fill="#bed7ec" font-size="10">0°C</text>`;
      }
    }
  }
  const temperatureClip = id + '-temperature-clip';
  s += `<defs><clipPath id="${temperatureClip}"><rect x="0" y="${top-2}" width="${width}" height="${base-top+2}"/></clipPath></defs><g clip-path="url(#${temperatureClip})">`;
  let segment=[];const flushTemp=()=>{if(!segment.length)return;const d=segment.map(i=>`${tx(i)},${ty(h.temperature_2m[i])}`).join('L');s+=`<path d="M${tx(segment[0])},${base}L${d}L${tx(segment[segment.length-1])},${base}Z" fill="url(#${id}-fill)"/><path d="M${d}" fill="none" stroke="url(#${id}-temp)" stroke-width="${mini?2:3.5}" stroke-linejoin="round"/>`;segment=[];};
  h.time.forEach((_,i)=>{if(Number.isFinite(h.temperature_2m[i]))segment.push(i);else flushTemp();});flushTemp();
  s += dottedSeries(h.apparent_temperature || [], tx, ty, '#70ebf3', '0.5 5', mini ? 1.3 : 2) + '</g>';
  const speeds = h.wind_speed_10m || [];
  const validSpeeds = speeds.filter(Number.isFinite);
  const windMin = validSpeeds.length ? Math.min(...validSpeeds) : 0;
  const windRange = Math.max(1, Math.max(windMin, ...validSpeeds) - windMin);
  const windY = speed => (mini ? 129 : 370) - (speed - windMin) / windRange * (mini ? 14 : 58);
  s += dottedSeries(speeds, tx, windY, '#fa958d', mini ? '2 1' : '4 2', mini ? 1.1 : 1.8);
  const uvBase = base;
  const uvHeight = mini ? 19 : 41;
  const uvScale = Math.max(3, ...(h.uv_index || []).filter(Number.isFinite));
  const arms = Array.from({length:6}, (_, arm) =>
    `<path transform="rotate(${arm*60})" d="M0 0V-5M-1.5 -3.9L0 -2.6L1.5 -3.9"/>`
  ).join('');
  s += `<defs><g id="${id}-flake" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round">${arms}</g></defs>`;
  let lastIconRight = -Infinity, previousType = '';
  h.time.forEach((t,i)=>{
    const rain=compositeRain(h,i),snow=h.snowfall?.[i];
    const uv = h.uv_index?.[i];
    if (Number.isFinite(uv) && uv > 0) {
      const wet = rain > 0 || snow > 0;
      const bar = uvHeight * uv / uvScale * (wet ? 0.25 : 1);
      const uvX = wet ? tx(i) + step * 0.46 : tx(i);
      const stroke = Math.min(step * (wet ? 0.06 : 0.32), mini ? 0.72 : 1.35);
      const band = uvBands.find(band => uv < band.max);
      s += `<g><title>紫外线指数 ${uv.toFixed(1)} · ${band.label}</title>`;
      let lower = 0;
      for (const {max, color} of uvBands) {
        const upper = Math.min(max, uv);
        s += `<line x1="${uvX}" x2="${uvX}" y1="${uvBase-bar*lower/uv}" y2="${uvBase-bar*upper/uv}" stroke="${color}" stroke-width="${stroke}"/>`;
        if (upper === uv) break;
        lower = upper;
      }
      s += '</g>';
    }
    const mixed = rain > 0 && snow > 0;
    const barWidth = step * (mixed ? 0.36 : 0.78);
    function addBar(amount, maximum, offset, color) {
      if (!Number.isFinite(amount) || amount <= 0) return;
      const height = amount / maximum * barHeight;
      const x = tx(i) + offset - barWidth / 2;
      s += `<rect x="${x}" y="${base-height}" width="${barWidth}" height="${height}" rx="${Math.min(3, barWidth/2)}" fill="${color}"/>`;
    }
    addBar(rain, rainMax, mixed ? -step * 0.21 : 0, '#26c9f5');
    addBar(snow, snowMax, mixed ? step * 0.21 : 0, '#fff');
    const type = (rain > 0 ? 'rain' : '') + (snow > 0 ? 'snow' : '');
    const baseScale = mini ? 0.67 : 1;
    const size = (amount, max) => amount > 0 ? baseScale * (0.55 + 0.7 * Math.sqrt(amount / max)) : 0;
    const rainScale = size(rain, rainMax);
    const snowScale = size(snow, snowMax);
    const offset = mixed ? (4 * rainScale + 5 * snowScale + 2 * baseScale) / 2 : 0;
    const scale = Math.max(rainScale, snowScale);
    const left = tx(i) - offset - 5 * scale;
    if (type && (type !== previousType || left >= lastIconRight + 2 * scale)) {
      const y = cloudCenter + cloudRadius * (h.cloud_cover?.[i] || 0) / 100 + 7 * scale;
      if (rain > 0) s += `<path transform="translate(${tx(i)-offset} ${y}) scale(${rainScale})" d="M0 -5C-1 -3 -3.7 .2 -3.7 2A3.7 3.7 0 0 0 3.7 2C3.7 .2 1 -3 0 -5Z" fill="#43cafa"/>`;
      if (snow > 0) s += `<use href="#${id}-flake" transform="translate(${tx(i)+offset} ${y}) scale(${snowScale})"/>`;
      lastIconRight = tx(i) + offset + 5 * scale;
    }
    previousType = type;
    const arrowInterval = Math.max(mini ? 12 : 3, Math.ceil((mini ? 22 : 33) / step));
    if(i % arrowInterval === 0 && Number.isFinite(h.wind_direction_10m?.[i]) && Number.isFinite(speeds[i])) {
      s += `<path d="M0 -6L3.5 4L0 2L-3.5 4Z" transform="translate(${tx(i)} ${windY(speeds[i])}) rotate(${h.wind_direction_10m[i]+180})" fill="#ffaca2"><title>风速 ${(speeds[i]*windFactor()).toFixed(1)} ${windUnit}，风从 ${h.wind_direction_10m[i]}° 来</title></path>`;
    }
    if (!mini && Number(t.slice(11,13)) % tickHours === 0 && tx(i)-lastHourX >= 44) {
      s += `<text x="${tx(i)}" y="391" text-anchor="middle" fill="#bcd1e7" font-size="11">${t.slice(11,16)}</text>`;
      lastHourX = tx(i);
    }
  });
  if (!mini) {
    const visible = h.temperature_2m.slice(start, end).filter(Number.isFinite);
    if (visible.length) {
      const high = Math.max(...visible);
      const low = Math.min(...visible);
      const extrema = [{value: high, offset: -11, color: '#fff0ab'}];
      if (low !== high) extrema.push({value: low, offset: 19, color: '#b9e7ef'});
      for (const {value, offset, color} of extrema) {
        const i = h.temperature_2m.indexOf(value, start);
        const x = Math.max(startHour * step + 18, Math.min((startHour + visibleHours) * step - 18, tx(i)));
        s += `<text x="${x}" y="${ty(value)+offset}" text-anchor="middle" fill="${color}" font-size="14">${value.toFixed(1)}°</text>`;
      }
    }
  }
  if(nowTime){const i=h.time.findIndex(t=>t.slice(0,13)===nowTime.slice(0,13));if(i>=0){const xx=tx(i);s+=`<path d="M${xx} 0V${base+5}" stroke="#c2f4e5" stroke-dasharray="4 5"/><text x="${xx+5}" y="88" fill="#c2f4e5" font-size="11">现在</text>`;}}
  if (!mini) s += `<line data-hour-cursor visibility="hidden" y1="0" y2="${height}" stroke="#fff" stroke-opacity=".65" stroke-width="1" stroke-dasharray="3 5" vector-effect="non-scaling-stroke" pointer-events="none"/>`;
  return {svg:s+'</svg>',rainMax,snowMax};
}
function upcomingWeather(h, now) {
  const hours = h.time.slice(now, now + 6);
  const labels = hours.map((_, i) => weather(h.weather_code?.[now + i])[1]);
  const change = labels.findIndex(label => label !== labels[0]);
  const summary = change > 0 ? `${labels[0]}，预计 ${hours[change].slice(11,16)} 转为${labels[change]}` : `未来 ${hours.length} 小时 · ${labels[0]}`;
  const cells = hours.map((time, i) => {
    const code = h.weather_code?.[now + i];
    const color = Number.isFinite(code) ? (code >= 71 && code <= 77 || code >= 85 && code <= 86 ? '#dbeaf5' : code >= 51 ? '#48bcea' : code <= 1 && h.is_day?.[now+i] ? '#edc454' : '#94a7be') : '#566577';
    return `<span style="border-color:${color}" title="${labels[i]}">${time.slice(11,16)}</span>`;
  }).join('');
  return `<p class="weather-change">${summary}</p><div class="weather-hours" aria-label="未来逐小时天气">${cells}</div>`;
}
function renderComposite(forecast){
  const root=document.getElementById('composite'),h=forecast.hourly,n=h.time.length;
  root.innerHTML=`<div class="composite-heading"><div><div class="eyebrow">WEATHER TIMELINE</div><h2>天气，一眼看见变化</h2></div><div class="composite-tools" role="group" aria-label="综合图时间范围">${[24,48,96,168].map(v=>`<button type="button" data-hours="${v}" aria-pressed="${v===48}">${v/24} 天</button>`).join('')}<button type="button" data-now>现在</button><button type="button" data-zoom="in" aria-label="放大时间轴">＋</button><button type="button" data-zoom="out" aria-label="缩小时间轴">−</button><button type="button" data-expand aria-pressed="false">展开</button></div></div><div class="composite-legend"><span>☁ 云量轮廓</span><span class="sun-key">━ 日照时长</span><span class="temp-key">━ 气温 °C</span><span class="rain-key">▥ 雨 mm</span><span class="snow-key">▥ 雪 cm</span><span><i style="color:#70ebf3">···</i> 体感 °C</span><span>紫外线 UV</span><span>💧 雨 · ❄ 雪</span><span style="color:#ffaca2">↗ 风速趋势 / 箭头指向去向</span></div><div class="composite-readout" aria-live="polite">沿时间轴查看天气，点击图表查看小时数值</div><div class="composite-scroll"></div><div class="composite-mini" aria-label="拖动选区浏览全部日期"><div class="composite-window"><button type="button" data-edge="left" aria-label="调整开始时间"></button><button type="button" data-edge="right" aria-label="调整结束时间"></button></div></div><label class="composite-range">浏览日期<input type="range" min="0" step="1" value="0" aria-label="综合图起始小时"></label><p class="composite-note"></p><div class="day-actions"><a href="#selected-date">小时详情 ↗</a><details><summary>未来七天</summary><div class="day-list"></div></details></div>`;
  const scroll=root.querySelector('.composite-scroll'),mini=root.querySelector('.composite-mini'),windowBox=root.querySelector('.composite-window'),range=root.querySelector('input');let span=Math.min(48,n),position=0,drag=null;
  const now=Math.max(0,h.time.findIndex(t=>t.slice(0,13)===forecast.current.time.slice(0,13)));
  root.querySelector('.composite-legend').insertAdjacentHTML('beforebegin', upcomingWeather(h, now) + rainOutlook(h, now));
  const daily = forecast.daily;
  const today = forecast.current.time.slice(0,10);
  root.querySelector('.day-list').innerHTML = daily.time.flatMap((day,i) => day < today ? [] : [
    `<button type="button" data-day="${day}"><b>${day.slice(5)}</b><span>${weather(daily.weather_code[i]).join(' ')}</span><span>${num(daily.temperature_2m_min[i])}° ～ ${num(daily.temperature_2m_max[i])}°</span><span>${num(daily.precipitation_sum[i],1)} mm</span></button>`
  ]).join('');
  const expand = root.querySelector('[data-expand]');
  expand.onclick = () => {
    const expanded = root.classList.toggle('expanded');
    expand.textContent = expanded ? '收起' : '展开';
    expand.setAttribute('aria-pressed', String(expanded));
  };
  const sync=()=>{position=scroll.scrollLeft/Math.max(1,scroll.scrollWidth-scroll.clientWidth)*(n-span);range.value=String(Math.round(position));windowBox.style.left=`${position/n*100}%`;windowBox.style.width=`${span/n*100}%`;};
  const go=i=>{position=Math.max(0,Math.min(n-span,i));scroll.scrollLeft=position/n*scroll.scrollWidth;sync();root.querySelector('.composite-readout').textContent=`${h.time[Math.round(position)].replace('T',' ')} — ${h.time[Math.min(n-1,Math.round(position)+span-1)].replace('T',' ')} · 点击图表查看小时数值`;};
  let temperatureFrame = 0, renderedWindow = '', selectedHour = null;
  function paintCursor() {
    const svg = scroll.querySelector('svg');
    const line = svg?.querySelector('[data-hour-cursor]');
    if (!line) return;
    line.setAttribute('visibility', selectedHour === null ? 'hidden' : 'visible');
    if (selectedHour !== null) {
      const x = (selectedHour + 0.5) * Number(svg.getAttribute('width')) / n;
      line.setAttribute('x1', x);
      line.setAttribute('x2', x);
    }
  }
  function drawMain() {
    const viewport = scroll.clientWidth || root.clientWidth || 700;
    const width = Math.max(viewport, viewport * n / span);
    const key = [Math.floor(position), Math.ceil(position + span), width].join('/');
    if (key === renderedWindow) return;
    renderedWindow = key;
    scroll.innerHTML = compositeSvg(h, width, false, forecast.current.time, position, span, daily).svg;
    paintCursor();
  }
  const draw=(updateMini=true)=>{const viewport=scroll.clientWidth||700;drawMain();range.max=String(n-span);if(updateMini){const small=compositeSvg(h,mini.clientWidth||viewport,true,null,0,n,daily);mini.querySelector('svg')?.remove();mini.insertAdjacentHTML('afterbegin',small.svg);range.max=String(n-span);root.querySelector('.composite-note').textContent=`柱高分别缩放：雨 0–${small.rainMax.toFixed(1)} mm；雪 0–${small.snowMax.toFixed(1)} cm。雨、雪与日照均为此前一小时累计；彩色细柱表示 UV 趋势，雨雪时段缩短显示，点击可查看指数。`;}go(position);};
  scroll.addEventListener('scroll', () => {
    sync();
    if (!temperatureFrame) temperatureFrame = requestAnimationFrame(() => {
      temperatureFrame = 0;
      drawMain();
    });
  }, {passive:true});
  range.addEventListener('input',()=>go(Number(range.value)));
  root.querySelectorAll('[data-hours]').forEach(button=>button.onclick=()=>{span=Math.min(Number(button.dataset.hours),n);root.querySelectorAll('[data-hours]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));draw();});
  root.querySelector('[data-now]').onclick=()=>{ clearCursor(); go(now-span*.15); };
  function clearCursor() { selectedHour = null; paintCursor(); }
  const inspect=e=>{const rect=scroll.getBoundingClientRect(),i=Math.max(0,Math.min(n-1,Math.floor((e.clientX-rect.left+scroll.scrollLeft)/scroll.scrollWidth*n)));selectedHour = i;
    paintCursor();
    const fmt=(v,d=0)=>Number.isFinite(v)?v.toFixed(d):'—';root.querySelector('.composite-readout').textContent=`${h.time[i].replace('T',' ')} · ${fmt(h.temperature_2m[i])}° · 体感 ${fmt(h.apparent_temperature?.[i])}° · 云量 ${fmt(h.cloud_cover?.[i])}% · UV ${fmt(h.uv_index?.[i],1)} · 日照 ${fmt(h.sunshine_duration?.[i]/60)} 分钟 · 雨 ${fmt(compositeRain(h,i),1)} mm · 雪 ${fmt(h.snowfall?.[i],1)} cm · 风速 ${fmt(Number.isFinite(h.wind_speed_10m?.[i])?h.wind_speed_10m[i]*windFactor():null,1)} ${windUnit}`;};
  let touchReading = false;
  let touchGesture = null;
  const readout = root.querySelector('.composite-readout');
  const touchHint = document.createElement('p');
  touchHint.className = 'composite-touch-hint';
  touchHint.textContent = '轻点主图查看小时天气';
  readout.before(touchHint);
  scroll.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch') inspect(e);
  });
  scroll.addEventListener('touchstart', e => {
    const finger = e.touches[0];
    touchGesture = e.touches.length === 1 ? {x:finger.clientX, y:finger.clientY, axis:null} : null;
  }, {passive:true});
  scroll.addEventListener('touchmove', e => {
    if (e.touches.length !== 1) {
      touchGesture = null;
      return;
    }
    if (!touchGesture) return;
    const finger = e.touches[0];
    const dx = Math.abs(finger.clientX - touchGesture.x);
    const dy = Math.abs(finger.clientY - touchGesture.y);
    if (!touchGesture.axis && Math.max(dx,dy) > 6) touchGesture.axis = dx > dy ? 'x' : 'y';
    if (touchReading && touchGesture.axis === 'x' && e.cancelable) {
      e.preventDefault();
      inspect(finger);
    }
  }, {passive:false});
  scroll.addEventListener('touchend', e => {
    const tap = touchGesture && !touchGesture.axis && !e.touches.length;
    touchGesture = null;
    if (!tap) return;
    if (e.cancelable) e.preventDefault();
    touchReading = !touchReading;
    touchHint.textContent = touchReading ? '左右拖动查看小时天气，再轻点退出' : '轻点主图查看小时天气';
    if (touchReading) inspect(e.changedTouches[0]);
    else clearCursor();
  }, {passive:false});
  scroll.addEventListener('touchcancel', () => {touchGesture = null;});
  scroll.addEventListener('click', inspect);
  scroll.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') clearCursor(); });
  function setWindow(start, end) {
    position = start;
    span = end - start;
    root.querySelectorAll('[data-hours]').forEach(button => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.hours) === span));
    });
    draw(false);
  }
  root.querySelectorAll('[data-zoom]').forEach(button => button.onclick = () => {
    const next = Math.min(n, Math.max(Math.min(12,n), Math.round(span * (button.dataset.zoom === 'in' ? 0.5 : 2))));
    const start = Math.min(n-next, Math.max(0, Math.round(position + (span-next)/2)));
    setWindow(start, start + next);
  });
  root.querySelectorAll('[data-day]').forEach(button => button.onclick = () => {
    const start = h.time.findIndex(time => time.startsWith(button.dataset.day));
    if (start >= 0) setWindow(start, Math.min(n, start + 24));
    root.scrollIntoView({block:'start'});
  });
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
    if (drag || e.button !== 0) return;
    const hour = hourAt(e);
    const edge = e.target.closest('[data-edge]')?.dataset.edge;
    drag = {id:e.pointerId, edge, hour, start:Math.round(position), end:Math.round(position)+span,
      offset:windowBox.contains(e.target) ? hour-position : span/2};
    mini.setPointerCapture(e.pointerId);
    if (!edge) go(hour - drag.offset);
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
    mini.addEventListener(event, e => { if (drag?.id === e.pointerId) drag = null; });
  }
  root._compositeObserver?.disconnect();root._compositeObserver=new ResizeObserver(()=>draw());root._compositeObserver.observe(scroll);
  draw();go(now-span*.15);
}
