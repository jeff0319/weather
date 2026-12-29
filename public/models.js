// Compare the same local calendar day across models. A blank value is not a zero.
const forecastModels = [
  { id: 'ecmwf_ifs025', name: 'ECMWF', color: '#78bdfc', dash: '4.5 2.5' },
  { id: 'gfs_global', name: 'GFS', color: '#ff9b85', dash: '1.2 2.6' },
  { id: 'icon_global', name: 'ICON', color: '#c4a7ff', dash: '5.5 2.4 1.2 2.4' },
];
const comparisonMetrics = {
  temperature_2m_max: '最高温', temperature_2m_min: '最低温',
  precipitation_sum: '降水量', wind_gusts_10m_max: '最大阵风'
};

function modelLineKey(dash, solid = false) {
  const dashAttr = solid || !dash || dash === 'none' ? '' : ` stroke-dasharray="${dash}"`;
  const width = solid ? '2.1' : '1.75';
  return `<svg aria-hidden="true" width="20" height="8" viewBox="0 0 20 8"><path d="M1.5 4H18.5" stroke="currentColor" stroke-linecap="round" stroke-width="${width}"${dashAttr}/></svg>`;
}

// A model can report negative precipitation. Keep it distinct from a dry interval.
function modelPrecipitation(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function modelRows(daily, days, models = forecastModels, autoDaily, primaryId = null, primaryDaily = null) {
  return models.map(model => {
    const isPrimary = model.id === primaryId;
    const data = isPrimary && primaryDaily ? primaryDaily : model.id === 'auto' ? autoDaily : daily;
    const useDirect = (isPrimary && primaryDaily) || model.id === 'auto';
    const indices = days.map(date => data?.time?.indexOf(date) ?? -1);
    const row = { ...model, isPrimary };
    for (const metric of Object.keys(comparisonMetrics)) {
      const values = data?.[useDirect ? metric : metric + '_' + model.id];
      row[metric] = indices.map(i => {
        const value = values?.[i];
        if (metric === 'precipitation_sum') return modelPrecipitation(value);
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
  const text = value.toFixed(1);
  return Number(text) === 0 ? '0.0' : text;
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
    const color = row.isPrimary && typeof primaryColor === 'string' ? primaryColor : row.color;
    const dashAttr = row.isPrimary ? '' : ` stroke-dasharray="${row.dash}"`;
    const width = row.isPrimary ? '2.15' : '1.7';
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}"${dashAttr} stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
  }).join('');
  const buttons = days.map((day, i) => {
    const points = rows.map(row => {
      const v = row[metric][i];
      const color = row.isPrimary && typeof primaryColor === 'string' ? primaryColor : row.color;
      return Number.isFinite(v) ? `<i style="top:${y(v)}px;background:${color}"></i>` : '';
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
      const color = row.isPrimary && typeof primaryColor === 'string' ? primaryColor : row.color;
      const badge = row.isPrimary ? '<em class="model-primary-badge">主</em>' : '';
      return `<tr${row.isPrimary ? ' class="is-primary"' : ''}><th scope="row" style="color:${color}">${modelLineKey(row.dash, row.isPrimary)}${row.name}${badge}</th>
        <td>${value('temperature_2m_min')} / ${value('temperature_2m_max')}</td>
        <td>${value('precipitation_sum')}</td><td>${value('wind_gusts_10m_max')}</td></tr>`;
    }).join('')}</tbody>
  </table>`;
}

function mountModelPanel(list, comparison, dates, previous) {
  const days = dates.filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day));
  const panel = document.createElement('div');
  panel.className = 'model-content';
  panel.hidden = true;
  list.append(panel);
  let metric = previous?.metric || 'temperature_2m_max';
  let index = Math.max(0, days.indexOf(previous?.date));
  let rows = null, loading = false;
  // Reserve the panel's space during an automatic refresh so that a reader
  // at the bottom of the page is not scrolled back up while data loads.
  if (previous?.height) panel.style.minHeight = previous.height + 'px';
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
    if (panel.hidden || rows || loading) return;
    loading = true;
    panel.innerHTML = '<p role="status">正在获取各模型预报…</p>';
    try {
      const result = await comparison.readModels();
      if (!panel.isConnected) return;
      const models = comparison.members || (result.daily?.temperature_2m_max_qweather
        ? [...forecastModels, qweatherModel] : forecastModels);
      const next = modelRows(result.daily, days, models, result.auto_daily, comparison.primaryId, comparison.primaryDaily);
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
  return {
    show(visible) {
      panel.hidden = !visible;
      if (visible) loadModels();
    },
    paint,
    state: () => ({ metric, date: days[index], height: panel.offsetHeight })
  };
}
