// Compare the same local calendar day across models. A blank value is not a zero.
const forecastModels = [
  { id: 'ecmwf_ifs025', name: 'ECMWF', color: '#76bbff', dash: '5 4' },
  { id: 'gfs_global', name: 'GFS', color: '#ff8fa5', dash: '0.6 4' },
  { id: 'icon_global', name: 'ICON', color: '#c5a6ff', dash: '8 4 1 4' },
];
const comparisonMetrics = {
  temperature_2m_max: '最高温', temperature_2m_min: '最低温',
  precipitation_sum: '降水量', wind_gusts_10m_max: '最大阵风'
};

function modelLineKey(dash) {
  return `<svg aria-hidden="true" width="24" height="8" viewBox="0 0 24 8"><path d="M1 4H23" stroke="currentColor" stroke-linecap="round" stroke-width="1.85" stroke-dasharray="${dash}"/></svg>`;
}

function modelRows(daily, days, models = forecastModels, autoDaily) {
  return models.map(model => {
    const data = model.id === 'auto' ? autoDaily : daily;
    const indices = days.map(date => data?.time?.indexOf(date) ?? -1);
    const row = { ...model };
    for (const metric of Object.keys(comparisonMetrics)) {
      const values = data?.[model.id === 'auto' ? metric : metric + '_' + model.id];
      row[metric] = indices.map(i => {
        const value = values?.[i];
        return Number.isFinite(value) ? value : null;
      });
    }
    return row;
  });
}

function modelNumber(value, metric) {
  if (!Number.isFinite(value)) return '—';
  if (metric === 'wind_gusts_10m_max') value *= windFactor();
  if (metric === 'precipitation_sum' && value > 0 && value < .05) return '<0.1';
  return value.toFixed(1);
}

function modelSpread(rows, index, metric) {
  const values = rows.map(row => row[metric][index]).filter(Number.isFinite);
  if (values.length < 2) return values.length ? '仅 1 个模型有数据' : '当天暂无数据';
  const unit = metric === 'precipitation_sum' ? ' mm' : metric === 'wind_gusts_10m_max' ? ' ' + windUnit : '°C';
  const gap = Math.max(...values) - Math.min(...values);
  if (metric === 'precipitation_sum' && Math.max(...values) === 0) return `${values.length} 个模型均预计无降水`;
  const text = modelNumber(gap, metric);
  const note = text === '0.0' ? '接近' : '相差 ' + text + unit;
  return `${values.length} 个模型的${comparisonMetrics[metric]}${note}`;
}

function modelChart(rows, days, selected, metric) {
  const values = rows.flatMap(row => row[metric]).filter(Number.isFinite);
  const temperature = metric.startsWith('temperature');
  const low = temperature && values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : low;
  const y = v => high === low ? (temperature ? 48 : 84) : 84 - (v - low) / (high - low) * 72;
  const x = i => (i + .5) * 100 / days.length;
  const lines = rows.map(row => {
    const path = row[metric].map((v, i, series) => !Number.isFinite(v) ? '' :
      `${Number.isFinite(series[i-1]) ? 'L' : 'M'}${x(i)} ${y(v)}`).join('');
    return `<path d="${path}" fill="none" stroke="${row.color}" stroke-width="1.8" stroke-dasharray="${row.dash}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
  }).join('');
  const buttons = days.map((day, i) => {
    const points = rows.map(row => {
      const v = row[metric][i];
      return Number.isFinite(v) ? `<i style="top:${y(v)}px;background:${row.color}"></i>` : '';
    }).join('');
    const label = i === 0 ? '今天' : i === 1 ? '明天' : '周' + shortWeekday(day);
    return `<button type="button" data-day="${i}" aria-pressed="${selected === i}">${points}${label}<small>${day.slice(5).replace('-', '/')}</small></button>`;
  }).join('');
  return `<div class="model-plot"><svg viewBox="0 0 100 96" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>${buttons}</div>`;
}

function modelTable(rows, index) {
  return `<table class="model-table" aria-label="所选日期各模型预报">
    <thead><tr><th>模型</th><th>低 / 高 °C</th><th>降水 mm</th><th>阵风 ${windUnit}</th></tr></thead>
    <tbody>${rows.map(row => {
      const value = key => modelNumber(row[key][index], key);
      return `<tr><th scope="row" style="color:${row.color}">${modelLineKey(row.dash)}${row.name}</th>
        <td>${value('temperature_2m_min')} / ${value('temperature_2m_max')}</td>
        <td>${value('precipitation_sum')}</td><td>${value('wind_gusts_10m_max')}</td></tr>`;
    }).join('')}</tbody>
  </table>`;
}

function mountModelPanel(root, comparison, dates, previous, autoDaily) {
  const days = dates.filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day));
  const details = document.createElement('details');
  details.className = 'model-comparison';
  details.innerHTML = `<summary><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 2v16h16M5 9l4-5 4 4 5-5M5 14l4-3 4 3 5-5"/></svg>多模型对比</summary>
    <div class="model-content"></div>`;
  root.querySelector('.day-actions').append(details);
  const panel = details.querySelector('.model-content');
  let metric = previous?.metric || 'temperature_2m_max';
  let index = Math.max(0, days.indexOf(previous?.date));
  let rows = null, loading = false;
  // Reserve the panel's space during an automatic refresh so that a reader
  // at the bottom of the page is not scrolled back up while data loads.
  if (previous?.open) panel.style.minHeight = previous.height + 'px';
  function paint() {
    if (!rows) return;
    const toggle = Object.entries(comparisonMetrics).map(([key,label]) =>
      `<button type="button" data-model-metric="${key}" aria-pressed="${metric === key}">${label}</button>`).join('');
    panel.innerHTML = `<div class="model-metrics" role="group" aria-label="模型对比指标">${toggle}</div>
      ${modelChart(rows, days, index, metric)}
      <p class="model-spread" aria-live="polite"></p>
      ${modelTable(rows, index)}
      <p class="model-note">按当地日期汇总。降水含雨雪，阵风取日最大值，缺测显示「—」。</p>`;
    panel.querySelector('.model-spread').textContent = days[index].slice(5).replace('-', '/') + ' · ' + modelSpread(rows, index, metric);
  }
  async function loadModels() {
    if (!details.open || rows || loading) return;
    loading = true;
    panel.innerHTML = '<p role="status">正在获取各模型预报…</p>';
    try {
      const result = await comparison.readModels();
      if (!details.isConnected) return;
      const models = comparison.members || (result.daily?.temperature_2m_max_qweather
        ? [...forecastModels, qweatherModel] : forecastModels);
      const next = modelRows(result.daily, days, models, autoDaily);
      if (!next.some(row => Object.keys(comparisonMetrics).some(key => row[key].some(Number.isFinite)))) {
        throw Error('没有可比较的预报');
      }
      rows = next;
      paint();
    } catch {
      rows = null;
      panel.innerHTML = '<p role="status">模型数据暂不可用 <button type="button" class="quiet" data-retry>重试</button></p>';
    } finally {
      panel.style.minHeight = '';
      loading = false;
    }
  }
  details.addEventListener('toggle', loadModels);
  panel.onclick = e => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-retry')) return loadModels();
    const key = button.dataset.modelMetric;
    if (key) metric = key;
    else index = Number(button.dataset.day);
    paint();
    panel.querySelector(key ? '[data-model-metric][aria-pressed=true]' : '[data-day][aria-pressed=true]').focus({preventScroll:true});
  };
  if (previous?.open) {
    details.open = true;
    loadModels();
  }
  return { paint, state: () => ({ open: details.open, metric, date: days[index], height: panel.offsetHeight }) };
}
