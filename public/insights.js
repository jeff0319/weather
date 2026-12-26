// Local forecast timestamps are wall clocks. Compare the same local minute
// yesterday even if the browser is in a different time zone.
function yesterdayComparison(current, h) {
  if (!Number.isFinite(current.temperature_2m)) return null;
  const previous = Date.parse(current.time + 'Z') - 86400000;
  if (!Number.isFinite(previous)) return null;
  const stamp = new Date(previous).toISOString().slice(0, 16);
  const i = h.time.indexOf(stamp.slice(0, 13) + ':00');
  if (i < 0) return null;
  const a = h.temperature_2m?.[i], b = h.temperature_2m?.[i + 1];
  const minute = Number(stamp.slice(14));
  let value = a;
  if (!Number.isFinite(a)) return null;
  if (minute) {
    if (!Number.isFinite(b) || Date.parse(h.time[i + 1] + 'Z') - Date.parse(h.time[i] + 'Z') !== 3600000) return null;
    value += (b - a) * minute / 60;
  }
  const diff = current.temperature_2m - value;
  return {
    text: Math.abs(diff) < .5 ? '与昨天此时相近' : `比昨天此时${diff > 0 ? '高' : '低'} ${Math.abs(diff).toFixed(1)}°`,
    title: `昨日 ${stamp.slice(11)} 约 ${value.toFixed(1)}°C（历史模型估算）`
  };
}

function windReading(speed, gust) {
  const scaled = value => (value * windFactor()).toFixed(1);
  const normal = Number.isFinite(speed) ? scaled(speed) : '—';
  const peak = Number.isFinite(gust) ? ' · 阵风\u00a0' + scaled(gust) : '';
  return `${normal}${peak}\u00a0${windUnit}`;
}

// Each amount covers the hour ending at h.time[i]. A missing sample
// cannot establish that an ongoing spell has ended.
function precipitationHours(h, now) {
  return h.time.slice(now + 1, now + 25).map((end, offset) => {
    const i = now + offset + 1;
    const rain = compositeRain(h, i), snow = h.snowfall?.[i], total = h.precipitation?.[i];
    const wet = rain > 0 || snow > 0 || total > 0;
    const dry = !wet && (total === 0 || (rain === 0 && snow === 0));
    return { start: h.time[i - 1], end, rain, snow, total, wet, dry };
  });
}

function precipSummary(hours, clock, current) {
  // Only announce starts on the visible six-hour strip, but look further
  // ahead to find the first dry interval after the spell.
  const first = hours.slice(0, 6).findIndex(hour => hour.wet);
  if (first < 0) {
    if (hours[0]?.dry && (current.rain > 0 || current.showers > 0)) return '降雨预计在本小时内结束';
    if (hours[0]?.dry && current.snowfall > 0) return '降雪预计在本小时内结束';
    return '';
  }
  let last = first;
  while (hours[last + 1]?.wet) last++;
  const spell = hours.slice(first, last + 1);
  const rain = spell.some(hour => hour.rain > 0);
  const snow = spell.some(hour => hour.snow > 0);
  const kind = rain && snow ? '雨雪' : rain ? '雨' : snow ? '雪' : '降水';
  const ongoing = first === 0 && [current.precipitation, current.rain, current.showers, current.snowfall].some(v => v > 0);
  const start = first === 0 ? '本小时' : `${clock(hours[first].start)} 起`;
  let text = ongoing ? `本轮${kind === '雨' ? '降雨' : kind === '雪' ? '降雪' : kind}` : `${start}有${kind}`;
  if (hours[last + 1]?.dry) {
    const again = hours.slice(last + 1, 6).some(hour => hour.wet);
    text += `${ongoing ? '' : '，'}预计 ${clock(hours[last].end)} 前后${again ? '暂歇' : '结束'}`;
  } else if (last > first) {
    text += `${ongoing ? '' : '，'}预计至少持续到 ${clock(hours[last].end)}`;
  } else if (ongoing) {
    text += '仍在持续';
  }
  return text;
}

function weatherBrief(h, now, current, hours) {
  const day = current.time.slice(0, 10);
  const clock = time => (time.startsWith(day) ? '' : '明天 ') + time.slice(11, 16);
  const interval = h.time.slice(now, now + 6);
  const states = interval.map((_, i) => hourlyWeather(h, now + i)[0].replace('晴夜', '晴'));
  const change = states.findIndex(value => value !== states[0] && value !== '暂无数据');
  const storm = interval.findIndex((_, i) => h.weather_code?.[now + i] >= 95);
  const gusts = hours.slice(0, 6).map((_, i) => h.wind_gusts_10m?.[now + i + 1]);
  const peak = Math.max(...gusts.filter(Number.isFinite));
  const wet = precipSummary(hours, clock, current);
  const parts = [];
  if (storm >= 0) parts.push(storm === 0 ? '有雷暴' : `${clock(interval[storm])} 前后有雷暴`);
  if (wet) parts.push(wet);
  else if (!parts.length && states[0] && states[0] !== '暂无数据') {
    if (change > 0) parts.push(`${states[0]}，预计 ${clock(interval[change])} 转${states[change]}`);
    else if (states[0] === '晴') parts.push(`未来 ${interval.length} 小时天气晴朗`);
    else parts.push(`未来 ${interval.length} 小时以${states[0]}为主`);
  }
  if (parts.length < 2) {
    const delta = Number.isFinite(h.temperature_2m?.[now + 6]) && Number.isFinite(current.temperature_2m)
      ? h.temperature_2m[now + 6] - current.temperature_2m : null;
    const probability = Math.max(...(h.precipitation_probability || []).slice(now + 1, now + 7).filter(Number.isFinite));
    const totals = hours.slice(0, 6).map(hour => hour.total);
    if (peak >= 10) {
      const slot = hours[gusts.indexOf(peak)];
      const when = slot === hours[0] ? '本小时' : `${clock(slot.start)}–${slot.end.slice(11,16)} `;
      parts.push(`${when}阵风可达 ${(peak * windFactor()).toFixed(1)} ${windUnit}`);
    } else if (wet && totals.length === 6 && totals.every(Number.isFinite)) {
      const sum = totals.reduce((a,b) => a + b, 0);
      if (sum > 0) parts.push(`6 小时累计降水 ${sum.toFixed(sum < .05 ? 2 : 1)} mm`);
    } else if (Math.abs(delta) >= 3) {
      parts.push(`到 ${clock(h.time[now + 6])} ${delta > 0 ? '升温' : '降温'}约 ${Math.round(Math.abs(delta))}°`);
    } else if (!wet && probability >= 50) {
      parts.push(`6 小时内降水概率最高 ${Math.round(probability)}%`);
    } else if (!wet && storm < 0 && hours.length >= 6 && hours.slice(0, 6).every(hour => hour.dry)) {
      parts.push('预计无降水');
    }
  }
  if (!parts.length) return '暂无短期预报';
  return parts.join('。').replace(/(预计|到) 明天/g, '$1明天') + '。';
}
