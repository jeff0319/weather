// The forecast remains immutable. A null index always means live conditions.
const skyTravel = (() => {
  const $ = id => document.getElementById(id);
  let forecast, index = null, currentHour, timer, lastPaint = 0;
  let full = false, clockTimer, previousScroll = 0;
  const slider = $('travel-time');
  const mode = $('travel-mode');
  const expand = $('sky-full');
  const chart = $('composite');
  const time = () => index === null ? null : forecast.hourly.time[index];

  function clock() {
    clearTimeout(clockTimer);
    if (!full) return;
    const offset = (forecast.utc_offset_seconds || 0) * 1000;
    const local = time() || new Date(Date.now() + offset).toISOString().slice(0,16);
    $('sky-clock-time').dateTime = local;
    $('sky-clock-time').textContent = local.slice(11,16);
    $('sky-clock-city').textContent = place.name + '   ·   ' + local.slice(5,10).replace('-', '/') + (time() ? '   预览' : '');
    $('sky-clock-weather').textContent = $('temperature').textContent + '  ' + $('condition').textContent;
    if (!time()) clockTimer = setTimeout(clock, 60000 - Date.now() % 60000);
  }

  function paint() {
    timer = null;
    lastPaint = performance.now();
    renderHero(forecast, index);
    clock();
  }

  function syncControls() {
    const i = index ?? currentHour;
    slider.value = i;
    slider.setAttribute('aria-valuetext', time()?.replace('T',' ') || '现在');
    $('travel-prev').disabled = i === 0;
    $('travel-next').disabled = i === forecast.hourly.time.length - 1;
    mode.textContent = time() ? '回到现在' : '时间漫游';
    mode.setAttribute('aria-pressed', String(index !== null));
  }

  function select(next, fromChart = false) {
    if (!forecast || next === index || (next !== null && !forecast.hourly.time[next])) return;
    index = next;
    syncControls();
    if (!fromChart) chart._previewHour?.(index);
    // Coalesce rapid scrubbing, but never delay returning to live conditions.
    const wait = 90 - (performance.now() - lastPaint);
    if (next === null || wait <= 0) {
      clearTimeout(timer);
      paint();
    } else if (!timer) timer = setTimeout(paint, wait);
  }

  function mount(next, stamp) {
    clearTimeout(timer);
    forecast = next;
    const h = next.hourly;
    const restored = h.time.indexOf(stamp);
    index = restored < 0 ? null : restored;
    currentHour = Math.floor(currentHourPosition(h.time, next.current.time) ?? 0);
    slider.max = h.time.length - 1;
    // A small daylight strip uses this location's real sunrise and sunset pattern.
    const stops = [];
    let start = 0;
    for (let i = 1; i <= h.time.length; i++) {
      if (i < h.time.length && h.is_day?.[i] === h.is_day?.[start]) continue;
      const color = h.is_day?.[start] ? '#f5cc92' : '#7597c7';
      stops.push(color + ' ' + ((start+i-1)*50/Math.max(1,h.time.length-1)) + '%');
      start = i;
    }
    if (stops.length === 1) stops.push(stops[0].split(' ')[0]);
    slider.style.setProperty('--day-strip','linear-gradient(90deg,' + stops.join(',') + ')');
    syncControls();
    paint();
  }

  function immersive(enabled) {
    if (full === enabled || !forecast) return;
    full = enabled;
    if (full) previousScroll = window.scrollY;
    document.body.classList.toggle('immersive', full);
    chart.inert = full;
    $('sky-clock').hidden = !full;
    expand.title = full ? '退出沉浸天空' : '沉浸天空';
    expand.setAttribute('aria-label', expand.title);
    expand.setAttribute('aria-pressed', String(full));
    if (full) {
      closeLocationSearch();
      // On devices without the Fullscreen API the same layout fills the viewport.
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      if (document.fullscreenElement === document.documentElement) document.exitFullscreen().catch(() => {});
      window.scrollTo({top:previousScroll, behavior:'instant'});
    }
    expand.focus({preventScroll:true});
    clock();
  }

  mode.onclick = () => select(index === null ? currentHour : null);
  $('travel-prev').onclick = () => select(Number(slider.value) - 1);
  $('travel-next').onclick = () => select(Number(slider.value) + 1);
  slider.oninput = () => select(Number(slider.value));
  expand.onclick = () => immersive(!full);
  document.querySelector('.hero').addEventListener('click', event => {
    if (!event.target.closest('button, a, input') && !window.getSelection()?.toString()) immersive(!full);
  });
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) immersive(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (full) immersive(false);
    else if (index !== null) select(null);
  });
  return { mount, select, get active() { return index !== null; }, get time() { return time(); }, get index() { return index; } };
})();
