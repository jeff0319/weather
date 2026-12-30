const $ = id => document.getElementById(id);

let windUnit = 'm/s';
try {
  windUnit = localStorage.getItem('weather-wind-unit') === 'km/h' ? 'km/h' : 'm/s';
} catch {}
const windFactor = () => windUnit === 'km/h' ? 3.6 : 1;

let data, requestId = 0, searchId = 0;
let place = { name: '南京', admin1: '江苏', country: '中国', latitude: 32.06167, longitude: 118.77778 };
try {
  const saved = JSON.parse(localStorage.getItem('weather-place'));
  if (saved && Number.isFinite(saved.latitude) && Number.isFinite(saved.longitude)) place = saved;
} catch {}
if (place.name === '我的位置' && !place.autoLocated) {
  place.autoLocated = true;
  place.admin1 = '';
}

const RECENT_PLACES_KEY = 'weather-recent-places';
function loadRecentPlaces() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_PLACES_KEY));
    if (!Array.isArray(list)) return [];
    return list.filter(p => p && p.name && Number.isFinite(p.latitude) && Number.isFinite(p.longitude)).slice(0, 5);
  } catch { return []; }
}
function saveRecentPlaces(list) {
  try { localStorage.setItem(RECENT_PLACES_KEY, JSON.stringify(list.slice(0, 5))); } catch {}
}
function placeKey(p) {
  return `${Number(p.latitude).toFixed(3)},${Number(p.longitude).toFixed(3)}`;
}
function recordRecentPlace(p) {
  if (!p || !p.name || p.name === '我的位置') return;
  const entry = {
    name: p.name,
    admin1: p.admin1 || '',
    country: p.country || '',
    latitude: p.latitude,
    longitude: p.longitude,
    adcode: p.adcode || '',
    district: p.district || '',
    street: p.street || '',
  };
  const key = placeKey(entry);
  const next = [entry, ...loadRecentPlaces().filter(item => placeKey(item) !== key)].slice(0, 5);
  saveRecentPlaces(next);
}
function renderRecentPlaces() {
  const box = $('results');
  if ($('search').hidden || $('city-input').value.trim()) return;
  const list = loadRecentPlaces();
  box.replaceChildren();
  if (!list.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'recent-places';
  const title = document.createElement('div');
  title.className = 'recent-places-title';
  title.textContent = '最近查看';
  const chips = document.createElement('div');
  chips.className = 'recent-places-list';
  const currentKey = placeKey(place);
  for (const item of list) {
    const chip = document.createElement('div');
    chip.className = 'recent-place-chip';
    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'recent-place-select';
    selectBtn.textContent = item.name;
    selectBtn.title = [item.name, item.admin1, item.country].filter(Boolean).join(' · ');
    if (placeKey(item) === currentKey) selectBtn.setAttribute('aria-current', 'true');
    selectBtn.onclick = () => {
      $('results').replaceChildren();
      $('city-input').value = '';
      closeLocationSearch();
      load(item);
    };
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'recent-place-remove';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', `从最近查看移除 ${item.name}`);
    removeBtn.onclick = e => {
      e.stopPropagation();
      const filtered = loadRecentPlaces().filter(p => placeKey(p) !== placeKey(item));
      saveRecentPlaces(filtered);
      renderRecentPlaces();
    };
    chip.append(selectBtn, removeBtn);
    chips.append(chip);
  }
  wrap.append(title, chips);
  box.append(wrap);
}

const num = (v, digits = 0) => {
  if (!Number.isFinite(v)) return '—';
  const text = v.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
};
const fmt = (v, digits = 0, unit = '') => Number.isFinite(v) ? num(v, digits) + unit : '—';

const weather = code =>
  !Number.isFinite(code) ? ['—', '暂无数据'] :
  code === 0 ? ['☀️', '晴'] :
  code <= 2 ? ['🌤️', '晴间多云'] :
  code === 3 ? ['☁️', '阴'] :
  code <= 48 ? ['🌫️', '雾'] :
  code <= 57 ? ['🌦️', '毛毛雨'] :
  code <= 67 ? ['🌧️', '雨'] :
  code <= 77 ? ['🌨️', '雪'] :
  code <= 82 ? ['🌧️', '阵雨'] :
  code <= 86 ? ['🌨️', '阵雪'] :
  ['⛈️', '雷暴'];

const todayIndex = () => Math.max(0, data.daily.time.indexOf(data.current.time.slice(0, 10)));

function currentHourPosition(times, time) {
  const hour = time.slice(0, 13);
  const index = times.findIndex(t => t.slice(0, 13) === hour);
  return index < 0 ? null : index + Number(time.slice(14, 16)) / 60;
}

function aqiLabel(value) {
  if (!Number.isFinite(value)) return '暂无数据';
  return value <= 50 ? '优' : value <= 100 ? '良' : value <= 150 ? '轻度污染' :
    value <= 200 ? '中度污染' : value <= 300 ? '重度污染' : '严重污染';
}

const statusTimers = new Map();
function status(message, error = false, target = 'status') {
  clearTimeout(statusTimers.get(target));
  const notice = $(target);
  delete notice.dataset?.search;
  notice.textContent = message;
  notice.classList.toggle('error', error);
  if (error && message) {
    statusTimers.set(target, setTimeout(() => status('', false, target), 3000));
  }
}

async function api(url, { signal, timeout = 25000 } = {}) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const onAbort = () => controller?.abort();
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = controller && timeout > 0 && !signal?.aborted
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeout)
    : null;
  let response;
  try {
    try {
      response = await fetch(url, controller ? { signal: controller.signal } : undefined);
    } catch (e) {
      if (signal?.aborted) throw e;
      if (timedOut || e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        throw Error('网络连接超时，请检查网络后重试');
      }
      throw Error('网络连接失败，请稍后重试');
    }
    let body = null;
    try {
      body = await response.json();
    } catch (e) {
      if (signal?.aborted) throw e;
      if (timedOut) throw Error('网络连接超时，请检查网络后重试');
      throw Error(response.ok ? '服务响应格式异常，请稍后重试' : '天气服务暂时不可用，请稍后重试');
    }
    if (!response.ok) throw Error(body?.error || '请求失败');
    return body;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function mergeAir(weatherData, air) {
  const timeline = new Map((air?.hourly?.time || []).map((time, i) => [time, i]));
  for (const key of ['cn_aqi', 'pm10', 'pm2_5']) {
    weatherData.hourly[key] = weatherData.hourly.time.map(time => {
      const i = timeline.get(time);
      return i === undefined ? null : air.hourly[key]?.[i] ?? null;
    });
  }
  weatherData.air = air;
}

function airQuery(location, timezone) {
  const params = new URLSearchParams({ lat: location.latitude, lon: location.longitude });
  if (location.country) params.set('country', location.country);
  if (location.adcode) params.set('adcode', location.adcode);
  if (location.name && location.name !== '我的位置') params.set('city', location.name);
  if (timezone) params.set('timezone', timezone);
  return params.toString();
}

const SNAPSHOT_KEY = 'weather-snapshot';
function preferredSource() {
  return typeof forecastOptions === 'undefined' ? 'auto' : forecastOptions.source;
}
const SNAPSHOT_TTL = 15 * 60 * 1000;
function snapshotKeyFor(loc) {
  return loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)
    ? `${Number(loc.latitude).toFixed(3)},${Number(loc.longitude).toFixed(3)}/${preferredSource()}` : '';
}
function readWeatherSnapshot(loc) {
  try {
    const raw = JSON.parse(localStorage.getItem(SNAPSHOT_KEY));
    if (!raw || raw.key !== snapshotKeyFor(loc) || !Number.isFinite(raw.savedAt)) return null;
    if (Date.now() - raw.savedAt > SNAPSHOT_TTL) return null;
    if (!raw.data?.hourly?.time?.length || !raw.data?.daily?.time?.length) return null;
    if (preferredSource() !== 'auto' && !raw.data.auto_hourly) return null;
    return raw;
  } catch { return null; }
}
function saveWeatherSnapshot(loc, forecast, air) {
  try {
    const key = snapshotKeyFor(loc);
    if (!key || forecast?.fallback_from || !forecast?.hourly?.time?.length) return;
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ key, savedAt: Date.now(), data: forecast, air: air || null }));
  } catch {}
}

const REFRESH_INTERVAL = 15 * 60 * 1000;
let lastWeatherCheck = 0, activeLoadController = null;
let locateAttempt = 0, failedPlace = null;

function setRetryPlace(target) {
  failedPlace = target;
  const label = target ? `重试获取${target.name}天气` : '刷新天气';
  $('refresh').title = label;
  $('refresh').setAttribute('aria-label', label);
}

function refreshWeather() {
  const target = failedPlace || place;
  return load(target, false, target === place);
}

function deferRefresh() {
  return document.hidden || !navigator.onLine || !$('search').hidden ||
    $('locate').disabled || $('composite')._interacting?.();
}

function refreshIfDue() {
  if (Date.now() - lastWeatherCheck < REFRESH_INTERVAL || $('refresh').disabled || deferRefresh()) return;
  load(place, Boolean(data));
}

async function load(next = place, background = false, keepView = false) {
  if (!background) {
    // A location chosen while the browser is finding GPS takes precedence.
    locateAttempt++;
    if ($('locate').disabled) {
      $('locate').disabled = false;
      status('', false, 'locate-status');
    }
    if (failedPlace) setRetryPlace(null);
  }
  lastWeatherCheck = Date.now();
  const id = ++requestId;
  activeLoadController?.abort();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  activeLoadController = controller;
  const reqOpts = controller ? { signal: controller.signal } : undefined;
  let hydrated = false;
  if (!data) {
    const cached = readWeatherSnapshot(next);
    if (cached) {
      hydrated = true;
      place = next;
      data = cached.data;
      mergeAir(data, cached.air);
      render();
      $('weather').hidden = false;
      $('updated').textContent = `缓存于 ${new Date(cached.savedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    }
  }
  if (!background) status(hydrated ? '正在更新天气…' : '正在获取天气…');
  $('refresh').disabled = true;
  if (!background) $('weather').classList.add('is-refreshing');
  try {
    const coord = `lat=${next.latitude}&lon=${next.longitude}`;
    const hasAddress = next.addressProvider === 'amap' ||
      (next.addressProvider === 'geoapify' && next.addressVersion === 2);
    const needsReverse = Boolean(!background && next.autoLocated && !hasAddress);
    const airEarly = needsReverse ? null : api('/api/air?' + airQuery(next), reqOpts).catch(() => null);
    const [forecast, address] = await Promise.allSettled([
      api(`/api/weather?${coord}&source=${preferredSource()}`, reqOpts),
      needsReverse ? api(`/api/reverse?${coord}`, reqOpts) : Promise.resolve(null)
    ]);
    // Swap both sets of readings together during a silent refresh. First loads
    // still show the forecast immediately even if the air service is slow.
    const backgroundAir = background ? await airEarly : null;
    if (id !== requestId) return;
    // An interaction may have started while the network was in flight.
    if (background && deferRefresh()) {
      lastWeatherCheck = 0;
      return;
    }
    if (forecast.status === 'rejected') throw forecast.reason;
    const result = forecast.value;
    if (!result.hourly?.time?.length || !result.daily?.time?.length || !result.current?.time) {
      throw Error('天气数据不完整，请重试');
    }
    place = address.status === 'fulfilled' && address.value
      ? { ...next, ...address.value, addressResolved: true }
      : next;
    if (!background) {
      try { localStorage.setItem('weather-place', JSON.stringify(place)); } catch {}
      recordRecentPlace(place);
    }
    const notices = [];
    if (address.status === 'rejected') {
      notices.push(address.reason?.message || '地址解析暂不可用，已保留定位坐标');
    }
    if (!background) status(notices.join(' · '), notices.length > 0);
    // Show weather immediately. A slow observation must not block the chart or replace a newer location.
    const view = background || keepView ? $('composite')._viewState?.() : null;
    data = result;
    mergeAir(data, backgroundAir);
    render(view);
    $('weather').hidden = false;
    $('weather').classList.remove('is-refreshing');
    $('updated').textContent = `更新于 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    saveWeatherSnapshot(place, data, backgroundAir);
    if (background) return;
    const air = await (airEarly || api('/api/air?' + airQuery(place, data.timezone), reqOpts).catch(() => null));
    if (id !== requestId) return;
    mergeAir(data, air);
    renderAir();
    saveWeatherSnapshot(place, data, air);
    if (!air) status(['空气质量暂时不可用', ...notices].join(' · '), true);
  } catch (e) {
    if (id !== requestId) return;
    if (background) {
      lastWeatherCheck = Date.now() - REFRESH_INTERVAL + 3 * 60000;
      const updated = $('updated');
      updated.textContent = updated.textContent.split(' · ')[0] + ' · 更新失败，稍后重试';
    } else {
      if (next !== place) setRetryPlace(next);
      status(`${e.message || '获取天气失败'}。点击刷新重试${next.name}天气。`, true);
    }
  } finally {
    if (id === requestId) {
      $('refresh').disabled = false;
      $('weather').classList.remove('is-refreshing');
    }
  }
}

$('search').addEventListener('submit', e => {
  e.preventDefault();
  return searchCities(e.submitter?.value === 'global');
});

function searchStatus(message, error = false) {
  status(message, error);
  $('status').dataset.search = 'true';
}

function setSearchPending(scope) {
  for (const button of $('search').querySelectorAll('button')) {
    button.disabled = button.value === scope;
  }
}

async function searchCities(globalOnly = false) {
  const q = $('city-input').value.trim();
  if (q.length < 2) return;
  const id = ++searchId;
  const results = $('results');
  setSearchPending(globalOnly ? 'global' : 'auto');
  searchStatus(globalOnly ? '正在搜索全球地点…' : '正在搜索城市…');
  results.replaceChildren();
  try {
    const result = await api(`/api/search?name=${encodeURIComponent(q)}${globalOnly ? '&scope=global' : ''}`);
    if (id !== searchId) return;
    if (!result.results?.length) {
      searchStatus('未找到地点，请尝试完整城市名或英文名。');
      return;
    }
    searchStatus('请选择城市');
    for (const item of result.results) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.label || [item.name, item.admin1, item.country].filter(Boolean).join(' · ');
      b.onclick = () => {
        $('results').replaceChildren();
        $('city-input').value = '';
        closeLocationSearch();
        load(item);
      };
      results.append(b);
    }
    results.scrollTop = 0;
  } catch (e) {
    if (id === searchId) searchStatus(e.message || '城市搜索失败', true);
  } finally {
    if (id === searchId) setSearchPending();
  }
}

function clearLocationResults() {
  searchId++;
  setSearchPending();
  if ($('status').dataset.search) status('');
  $('results').replaceChildren();
}

function closeLocationSearch() {
  if ($('search').hidden) return;
  clearLocationResults();
  $('search').hidden = true;
  $('toggle-search').setAttribute('aria-expanded', 'false');
}

$('toggle-search').onclick = () => {
  if (!$('search').hidden) return closeLocationSearch();
  $('search').hidden = false;
  $('toggle-search').setAttribute('aria-expanded', 'true');
  renderRecentPlaces();
  $('city-input').focus();
};

$('city-input').addEventListener('input', () => {
  clearLocationResults();
  if (!$('city-input').value.trim()) renderRecentPlaces();
});

document.addEventListener('click', e => {
  // A search action can remove its own button before the click reaches document.
  if (!e.composedPath().includes(document.querySelector('.toolbar'))) closeLocationSearch();
});

$('search').addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeLocationSearch();
    $('toggle-search').focus();
  }
});

$('refresh').onclick = refreshWeather;
$('toggle-stats').onclick = () => {
  const expanded = $('today-stats').classList.toggle('is-expanded');
  $('toggle-stats').setAttribute('aria-expanded', String(expanded));
};

const floatingActions = document.querySelector('.floating-weather-actions');
let scrollRest;
function fadeActions() {
  floatingActions.classList.add('is-scrolling');
  clearTimeout(scrollRest);
  scrollRest = setTimeout(() => floatingActions.classList.remove('is-scrolling'), 420);
}

// Only dim the floating bar during vertical page/list scrolling so panning the
// horizontal trend chart never makes the "back to today / refresh" pill flicker.
document.addEventListener('scroll', e => {
  if (e.target === document || e.target.matches?.('.hourly-timeline-rows')) fadeActions();
}, { capture: true, passive: true });

$('locate').onclick = () => {
  closeLocationSearch();
  const button = $('locate');
  const locateStatus = (message, error) => status(message, error, 'locate-status');
  if (window.isSecureContext === false) return locateStatus('需 HTTPS 才能定位', true);
  if (!navigator.geolocation) return locateStatus('无法定位', true);
  locateStatus('定位中…');
  const attempt = ++locateAttempt;
  button.disabled = true;
  navigator.geolocation.getCurrentPosition(p => {
    if (attempt !== locateAttempt) return;
    button.disabled = false;
    locateStatus('');
    load({ name: '我的位置', autoLocated: true, latitude: p.coords.latitude, longitude: p.coords.longitude });
  }, err => {
    if (attempt !== locateAttempt) return;
    button.disabled = false;
    const message = err?.code === 1 ? '未授予位置权限'
      : err?.code === 3 ? '定位超时，请重试'
      : '无法获取位置';
    locateStatus(message, true);
  }, { timeout: 12000, maximumAge: 300000 });
};

$('choose-skin')?.addEventListener('click', closeLocationSearch);

const sunRays = Array.from({ length: 8 }, (_, k) => {
  const a = k * Math.PI / 4;
  const c = Math.cos(a), s = Math.sin(a);
  return `M${(24 + 15.2 * c).toFixed(2)} ${(23 + 15.2 * s).toFixed(2)}L${(24 + 19.2 * c).toFixed(2)} ${(23 + 19.2 * s).toFixed(2)}`;
}).join('');

function weatherGlyph(code, day, id) {
  if (!Number.isFinite(code)) return '';
  const clear = code === 0;
  const snow = (code >= 71 && code <= 77) || code === 85 || code === 86;
  const storm = code >= 95;
  const fog = code === 45 || code === 48;
  const showers = code >= 80 && code <= 82;
  const light = day
    ? `<circle cx="24" cy="23" r="11.5" fill="url(#${id}-sun)"/>
       <path d="${sunRays}" stroke="#ffda79" stroke-width="2.6" fill="none"/>`
    : '<path d="M30 6a17 17 0 1 0 10 29A20 20 0 0 1 30 6" fill="#fff0bf"/>';
  let drops = '';
  if (storm) {
    drops = '<path d="M24 30h8.5l-6.5 8h4.8L18.2 48l3.8-9h-4.8Z" fill="#ffcf56" stroke="#ffcf56" stroke-width=".6" stroke-linejoin="round"/>';
  } else if (fog) {
    drops = '<path d="M7 38h25m-17 5h25" stroke="#cfdeed" stroke-opacity=".88" stroke-width="2.8"/>';
  } else if (snow) {
    drops = [14, 25, 36].map(x => `<path transform="translate(${x} 40)" d="M0-4v8M-3.5-2l7 4m-7 0 7-4" stroke="#f5faff" stroke-width="1.8"/>`).join('');
  } else if (code >= 51) {
    drops = `<path d="M15 37l-2.8 6m12.8-6-3.8 8.8m13.8-8.8-2.8 6" stroke="url(#${id}-rain)" stroke-width="3.2"/>`;
  }
  const peekLight = clear ? light : (code <= 2 || showers)
    ? `<g transform="translate(${code === 2 ? 14 : 16} -1) scale(.66)" opacity="${code === 2 ? .84 : 1}">${light}</g>`
    : '';
  const backCloud = code === 2 || code === 3
    ? `<path transform="translate(-4 ${drops ? -2 : 2}) scale(.86)" d="M14 32a8.5 8.5 0 0 1 0-17 11 11 0 0 1 21 2 7.5 7.5 0 0 1 0 15Z" fill="#a8c3dc" opacity="${code === 3 ? .55 : .42}"/>`
    : '';
  return `<svg viewBox="0 0 48 48" aria-hidden="true" stroke-linecap="round">
    <defs>
      <linearGradient id="${id}-sun" x2="0" y2="1"><stop stop-color="#fff39a"/><stop offset="1" stop-color="#ffad30"/></linearGradient>
      <linearGradient id="${id}-cloud" x2=".3" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="${code === 3 ? '#aec7de' : '#c3daed'}"/></linearGradient>
      <linearGradient id="${id}-rain" x2="0" y2="1"><stop stop-color="#8be7ff"/><stop offset="1" stop-color="#3dbef5"/></linearGradient>
    </defs>
    ${peekLight}
    ${backCloud}
    ${clear ? '' : `<path transform="translate(0 ${drops ? 0 : 5})" d="M12 34a10 10 0 0 1-1-20 13 13 0 0 1 25 2 9 9 0 0 1 0 18Z" fill="url(#${id}-cloud)"/>`}
    <g class="weather-drops">${drops}</g>
  </svg>`;
}

function renderAir() {
  const air = data?.air;
  if (!air) return;
  const measured = air.source === 'cnemc';
  const { cn_aqi: aqi, pm2_5: pm, time } = air.current || {};
  const stats = $('today-stats');
  const particle = stats.querySelector('[data-metric="PM2.5"]');
  if (particle) {
    const amount = particle.querySelector('strong');
    const unitEl = amount.querySelector('small');
    if (Number.isFinite(pm)) {
      const suffix = unitEl || Object.assign(document.createElement('small'), { textContent: ' µg/m³' });
      amount.replaceChildren(pm.toFixed(measured ? 0 : 1), suffix);
    } else {
      amount.replaceChildren('—');
    }
  }
  const row = stats.querySelector('.stat-aqi');
  if (!row) return;
  row.querySelectorAll('.aqi-badge, .air-note').forEach(el => el.remove());
  row.querySelector('strong').textContent = num(aqi);
  const aqiColors = ['#a2f4c7', '#ffe085', '#ffae75', '#ff8986', '#e6abff', '#ff9cb5'];
  const aqiColor = Number.isFinite(aqi)
    ? aqiColors[[50, 100, 150, 200, 300, Infinity].findIndex(limit => aqi <= limit)]
    : null;
  if (Number.isFinite(aqi)) {
    const grade = document.createElement('span');
    grade.className = 'aqi-badge';
    grade.textContent = aqiLabel(aqi);
    grade.style.color = aqiColor;
    row.append(grade);
  }
  const source = $('air-source');
  source.textContent = measured ? '中国环境监测总站' : 'CAMS';
  source.href = measured ? 'https://air.cnemc.cn:18007/' : 'https://atmosphere.copernicus.eu/';
  $('air-credit').hidden = false;
  const cleanTime = typeof time === 'string' ? time : '';
  const detail = measured ? `${air.city || ''}${cleanTime ? ' · ' + cleanTime.replace('T', ' ') : ''}` : '模型估算';
  $('air-detail').textContent = '（' + detail + '）';
  if (particle) particle.title = source.textContent + ' · ' + detail;
  row.title = source.textContent + ' · ' + detail;
  const note = document.createElement('small');
  note.className = 'air-note';
  note.textContent = measured ? `${cleanTime.slice(11, 16)}${cleanTime ? ' · ' : ''}${air.city || ''}` : '估算';
  row.append(note);

  const inlineAqi = $('feels')?.querySelector('.feels-aqi');
  if (inlineAqi) {
    if (Number.isFinite(aqi)) {
      const valueEl = document.createElement('strong');
      valueEl.textContent = num(aqi);
      const gradeEl = document.createElement('span');
      gradeEl.className = 'aqi-badge';
      gradeEl.textContent = aqiLabel(aqi);
      gradeEl.style.color = aqiColor;
      inlineAqi.replaceChildren('AQI', valueEl, gradeEl);
      inlineAqi.title = source.textContent + ' · ' + detail;
      inlineAqi.hidden = false;
    } else {
      inlineAqi.replaceChildren();
      inlineAqi.title = '';
      inlineAqi.hidden = true;
    }
  }
}

function render(view = null) {
  const forecast = solarForecast(data, place);
  const c = forecast.current, d = forecast.daily;
  const today = todayIndex();
  updateSky(c, place, forecast);

  const low = d.temperature_2m_min?.[today], high = d.temperature_2m_max?.[today];
  const hasRange = Number.isFinite(low) && Number.isFinite(high);
  $('today-range').hidden = !hasRange;
  const dailyCondition = typeof aggregateDailyWeatherCode === 'function'
    ? aggregateDailyWeatherCode(forecast.hourly, d, today)
    : d.weather_code?.[today];
  const dayLabel = d.polar?.[today] || '今日';
  $('today-icon').innerHTML = weatherGlyph(dailyCondition, dayLabel !== '极夜', 'daily');
  $('today-condition').textContent = Number.isFinite(dailyCondition) ? `${dayLabel} ${weather(dailyCondition)[1]}` : dayLabel;
  $('today-range-value').textContent = hasRange ? `${num(low)}–${num(high)}°C` : '';

  const nextHour = data.hourly.time.findIndex(time => time > c.time);
  const currentRain = Number.isFinite(c.rain) && Number.isFinite(c.showers) ? c.rain + c.showers : null;
  const [, label] = weather(c.weather_code);

  $('city').textContent = place.name;
  if (place.autoLocated) {
    const marker = document.createElement('span');
    marker.className = 'location-marker';
    marker.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.7 3.3a1 1 0 0 1 .2 1.1l-7 16a1 1 0 0 1-1.9-.2l-1.4-6.8-6.8-1.4a1 1 0 0 1-.2-1.9l16-7a1 1 0 0 1 1.1.2Z"/></svg>';
    marker.title = '自动定位';
    marker.setAttribute('aria-label', '自动定位');
    $('city').prepend(marker);
  }
  $('address-detail').textContent = [place.district, place.street].filter(Boolean).join(' · ');
  $('coordinates').hidden = !place.autoLocated;
  $('coordinates').textContent = place.autoLocated
    ? `${Math.abs(place.latitude).toFixed(4)}°${place.latitude < 0 ? 'S' : 'N'}  ${Math.abs(place.longitude).toFixed(4)}°${place.longitude < 0 ? 'W' : 'E'}`
    : '';
  $('region').textContent = [place.admin1, place.country].filter(Boolean).join(' · ');
  $('local-time').dateTime = c.time;
  $('local-time').textContent = c.time.slice(5, 16).replace('-', '/').replace('T', ' ');
  $('temperature').textContent = fmt(c.temperature_2m, 0, '°');
  $('condition').textContent = label;

  const hour = Math.max(0, (nextHour < 0 ? data.hourly.time.length : nextHour) - 1);
  const pressure = c.pressure_msl ?? data.hourly.pressure_msl?.[hour];
  const probability = data.hourly.precipitation_probability?.[nextHour];
  const precipitation = [['降水', fmt(probability, 0, '%')]];
  if (currentRain > 0) precipitation.push(['雨', `${num(currentRain, currentRain < .05 ? 2 : 1)} mm`]);
  if (c.snowfall > 0) precipitation.push(['雪', `${num(c.snowfall, c.snowfall < .05 ? 2 : 1)} cm`]);

  const feelsEl = $('feels');
  const s1 = document.createElement('span');
  s1.textContent = `体感 ${fmt(c.apparent_temperature, 0, '°')}`;
  const inlineAqi = document.createElement('span');
  inlineAqi.className = 'feels-aqi';
  inlineAqi.hidden = true;
  const s2 = document.createElement('span');
  s2.className = 'feels-wind';
  const windBtn = document.createElement('button');
  windBtn.type = 'button';
  windBtn.className = 'wind-unit-toggle';
  function syncHeroWind() {
    windBtn.textContent = '风速 ' + windReading(c.wind_speed_10m, c.wind_gusts_10m);
    windBtn.title = `点击切换风速单位（当前 ${windUnit}）`;
    windBtn.setAttribute('aria-label', windBtn.textContent + '，点击切换单位');
  }
  syncHeroWind();
  windBtn.onclick = () => {
    windUnit = windUnit === 'm/s' ? 'km/h' : 'm/s';
    try { localStorage.setItem('weather-wind-unit', windUnit); } catch {}
    syncHeroWind();
    $('composite')._refreshWindUnit?.();
  };
  s2.append(windBtn);
  const feelsChildren = [s1, inlineAqi, s2];
  const showSkinPrecip = currentRain > 0 || c.snowfall > 0 || (Number.isFinite(probability) && probability >= 20);
  if (showSkinPrecip) {
    const precipSpan = document.createElement('span');
    precipSpan.className = 'feels-precip';
    precipSpan.title = '本小时降水概率与当前雨雪量';
    for (const [metricLabel, value] of precipitation) {
      if (metricLabel === '降水' && !Number.isFinite(probability)) continue;
      const item = document.createElement('span');
      const strong = document.createElement('strong');
      strong.textContent = value;
      item.append(metricLabel + ' ', strong);
      precipSpan.append(item);
    }
    if (precipSpan.childElementCount) feelsChildren.push(precipSpan);
  }
  feelsEl.replaceChildren(...feelsChildren);

  const stats = $('today-stats');
  stats.replaceChildren();
  function reading(metricLabel, value) {
    const row = document.createElement('div');
    row.className = 'stat';
    row.dataset.metric = metricLabel;
    const name = document.createElement('span'), amount = document.createElement('strong');
    name.textContent = metricLabel;
    const unit = value.match(/ (hPa|µg\/m³|mm|cm)$/);
    amount.textContent = unit ? value.slice(0, -unit[0].length) : value;
    if (unit) {
      const suffix = document.createElement('small');
      suffix.textContent = ' ' + unit[1];
      amount.append(suffix);
    }
    row.append(name, amount);
    return row;
  }

  const currentUv = data.hourly.uv_index?.[hour];
  for (const [metricLabel, value] of [
    ['气压', fmt(pressure, 0, ' hPa')],
    ['PM2.5', '—'],
    ['UV', num(currentUv, 1)],
    ['湿度', fmt(c.relative_humidity_2m, 0, '%')],
    ['云量', fmt(c.cloud_cover, 0, '%')],
  ]) {
    const cell = reading(metricLabel, value);
    if (metricLabel === 'UV' && Number.isFinite(currentUv) && typeof uvBands !== 'undefined') {
      const band = uvBands.find(b => currentUv < b.max) || uvBands.at(-1);
      if (band) {
        const strong = cell.querySelector('strong');
        strong.style.color = band.color;
        cell.title = `紫外线指数 ${currentUv.toFixed(1)} · ${band.label}`;
      }
    }
    stats.append(cell);
  }

  const precipitationRow = document.createElement('div');
  precipitationRow.className = 'stat-precipitation';
  precipitationRow.title = '本小时降水概率与当前雨雪量';
  for (const [metricLabel, value] of precipitation) {
    const cell = reading(metricLabel, value);
    cell.style.gridColumn = String(['降水', '雨', '雪'].indexOf(metricLabel) + 1);
    precipitationRow.append(cell);
  }
  stats.append(precipitationRow);

  const airQuality = reading('AQI', '—');
  airQuality.classList.add('stat-aqi');
  stats.append(airQuality);

  // Reserved interface: dailyTwilightSummary(data.hourly, d, today) stays available for future Hero use.
  const SHOW_HERO_TWILIGHT = false;
  if (SHOW_HERO_TWILIGHT && typeof dailyTwilightSummary === 'function') {
    const todayTwilights = dailyTwilightSummary(data.hourly, d, today);
    if (todayTwilights.length) {
      const twilightRow = document.createElement('div');
      twilightRow.className = 'stat-twilight';
      twilightRow.title = '今日朝霞与晚霞预报（满分 100）';
      for (const item of todayTwilights) {
        const cell = document.createElement('div');
        cell.className = 'stat';
        cell.dataset.metric = item.label;
        cell.title = `今日${item.label}（${item.clock}）· 评分 ${item.pct}/100（${item.grade}）`;
        const name = document.createElement('span');
        name.textContent = item.label;
        const amount = document.createElement('strong');
        amount.style.color = item.color;
        amount.textContent = `${item.pct}`;
        const note = document.createElement('small');
        note.textContent = ` ${item.clock}`;
        amount.append(note);
        cell.append(name, amount);
        twilightRow.append(cell);
      }
      stats.append(twilightRow);
    }
  }

  $('air-credit').hidden = true;
  showWeatherCredits(data.qweather_credits);
  if (data.air) renderAir();

  $('weather').hidden = false;
  renderComposite(forecast, place, view);
  if (view) window.scrollTo({ top: view.scrollY, behavior: 'instant' });
}

$('back-today').onclick = () => {
  if (data) $('composite').querySelector('[data-now]')?.click();
};

document.addEventListener('click', e => {
  for (const picker of document.querySelectorAll('.range-tools details[open]')) {
    if (!e.composedPath().includes(picker)) picker.open = false;
  }
});

document.addEventListener('visibilitychange', refreshIfDue);
window.addEventListener('online', refreshIfDue);
window.addEventListener('pageshow', refreshIfDue);
setInterval(refreshIfDue, 60000);
load();
