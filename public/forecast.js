// The primary forecast participates in comparison statistics and always appears first.
const autoModel = {id:'auto', name:'自动优选', color:'#7fd8a6', dash:'6.5 2.5'};
const qweatherModel = {id:'qweather', name:'和风', color:'#e8d67d', dash:'2.4 2.4'};
const primaryColor = '#f7d59c';
const meanColor = '#b4e4f7';
const bandColor = '#7ec8e3';
const allModels = [autoModel, ...forecastModels, qweatherModel];
const forecastNames = {
  auto:'自动优选', ecmwf_ifs025:'ECMWF', gfs_global:'GFS', icon_global:'ICON', qweather:'和风天气'
};
const comparisonFields = {
  temperature_2m:'气温', apparent_temperature:'体感', wind_speed_10m:'风速',
  wind_gusts_10m:'阵风', pressure_msl:'气压'
};
const preferenceKey = 'weather-forecast-options';
function eligibleModels(source, hasQ) {
  return allModels.filter(m=>m.id!==source && (hasQ || m.id!=='qweather'));
}
function findModel(id) {
  return allModels.find(m=>m.id===id) || autoModel;
}

function validateForecastOptions(p, hasQ=p?.hasQ===true) {
  const source = typeof p?.source==='string' && Object.hasOwn(forecastNames,p.source) ? p.source : 'auto';
  const eligible = eligibleModels(source,hasQ).map(m=>m.id);
  // Old preferences had no Best Match option and couldn't record whether
  // QWeather was available. Select newly offered sources once.
  const members = eligible.filter(id=>!Array.isArray(p?.members) || p.members.includes(id) ||
    (id==='auto' && p.hasQ===undefined) || (id==='qweather' && !p.hasQ));
  const lines = p?.lines === true, band = p?.band !== false;
  return {
    source, hasQ,
    enabled: p?.enabled === true,
    members: members.length>=1 ? members : eligible,
    metric: typeof p?.metric==='string' && Object.hasOwn(comparisonFields,p.metric) ? p.metric : 'temperature_2m',
    mean: p?.mean !== false, band, lines
  };
}

function switchPrimary(options, source) {
  if (source===options.source) return options;
  const selected = new Set([...options.members,options.source]);
  const members = eligibleModels(source,options.hasQ).filter(m=>selected.has(m.id)).map(m=>m.id);
  return {...options,source,members};
}
let forecastOptions = validateForecastOptions();
try { forecastOptions = validateForecastOptions(JSON.parse(localStorage.getItem(preferenceKey))); } catch {}
function saveForecastOptions(next) {
  forecastOptions = validateForecastOptions(next);
  try { localStorage.setItem(preferenceKey,JSON.stringify(forecastOptions)); } catch {}
}

function showWeatherCredits(credits) {
  const node = document.getElementById('weather-credits');
  node.replaceChildren();
  node.hidden = !credits;
  if (!credits) return;
  node.append('和风天气');
  for (const text of credits) {
    node.append(' · ');
    if (!/^https:\/\//i.test(text)) { node.append(text); continue; }
    const link = document.createElement('a');
    link.href = text;
    link.rel = 'noreferrer';
    link.target = '_blank';
    link.textContent = '数据来源与声明';
    node.append(link);
  }
}

// Share one request between the main plot and the seven-day disclosure.
// A new city or refresh always gets a new timeline and hence a fresh request.
const modelRequests = new WeakMap();
let activeModelController = null;
function modelLoader(forecast, location, includeQ, includeAuto=false) {
  const timeline = forecast.hourly.time;
  const original = forecast.auto_hourly;
  const needsAuto = includeAuto && (!forecast.auto_daily || !original ||
    [...Object.keys(comparisonFields),'precipitation','rain','showers'].some(key =>
      original[key]?.length !== timeline.length ||
      !original[key].some((v,i)=>Number.isFinite(v) && timeline[i]>=(forecast.current?.time || ''))));
  return () => {
    const cached = modelRequests.get(timeline);
    if (cached?.includeQ === includeQ && cached.needsAuto===needsAuto) return cached.request;
    activeModelController?.abort();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    activeModelController = controller;
    const reqOpts = controller ? { signal: controller.signal, timeout: 18000 } : undefined;
    const coords = `lat=${location.latitude}&lon=${location.longitude}`;
    const models = reqOpts
      ? api(`/api/models?${coords}${includeQ ? '&qweather=1' : ''}`, reqOpts)
      : api(`/api/models?${coords}${includeQ ? '&qweather=1' : ''}`);
    // Older servers may return only the overlaid primary. Never use it as Best Match.
    const best = needsAuto
      ? (reqOpts ? api(`/api/weather?${coords}&source=auto`, reqOpts) : api(`/api/weather?${coords}&source=auto`)).catch(()=>null)
      : null;
    const request = Promise.all([models,best]).then(([result,auto]) => {
      if (activeModelController === controller) activeModelController = null;
      const incomplete = !result || result.qweather_unavailable || !result.hourly?.time?.length || !result.daily?.time?.length ||
        (needsAuto && !auto?.hourly?.time?.length);
      if (incomplete && modelRequests.get(timeline)?.request === request) modelRequests.delete(timeline);
      return auto || original ? {...result,auto_hourly:auto?.hourly ?? original,auto_daily:auto?.daily ?? forecast.auto_daily} : result;
    }).catch(error => {
      if (activeModelController === controller) activeModelController = null;
      if (modelRequests.get(timeline)?.request === request) modelRequests.delete(timeline);
      throw error;
    });
    modelRequests.set(timeline,{includeQ, needsAuto, request});
    return request;
  };
}

function comparisonSeries(h, currentTime, raw, settings, autoHourly) {
  const metric = settings.metric;
  const primaryMeta = findModel(settings.source);
  function align(times) {
    const timeline = new Map(times.map((t,i)=>[t,i]));
    return h.time.map(t=>t >= currentTime ? timeline.get(t) : undefined);
  }
  const indices = align(raw.time || []);
  const primaryRain = h.time.map((t,i)=>{
    if (t < currentTime) return null;
    const r = modelPrecipitation(h.rain?.[i]), sh = modelPrecipitation(h.showers?.[i]);
    if (r !== null) return r + (sh ?? 0);
    return h.precipitation?.[i] === 0 ? 0 : null;
  });
  const primaryPrecip = h.time.map((t,i)=>{
    if (t < currentTime) return null;
    const tot = h.precipitation?.[i];
    if (Number.isFinite(tot)) return modelPrecipitation(tot);
    return primaryRain[i];
  });
  const primaryMember = {
    ...primaryMeta,
    color: primaryColor,
    dash: 'none',
    isPrimary: true,
    values: h.time.map((t,i)=>t >= currentTime && Number.isFinite(h[metric]?.[i]) ? h[metric][i] : null),
    codes: h.time.map((t,i)=>t >= currentTime && Number.isFinite(h.weather_code?.[i]) ? h.weather_code[i] : null),
    rain: primaryRain,
    precip: primaryPrecip
  };
  const otherMembers = eligibleModels(settings.source,settings.hasQ).filter(m=>settings.members.includes(m.id)).map(m=>{
    const auto=m.id==='auto';
    const positions=auto ? align(autoHourly?.time || h.time) : indices;
    const column = key => {
      const values = auto ? autoHourly?.[key] : raw[key+'_'+m.id];
      return positions.map(i=>Number.isFinite(values?.[i]) ? values[i] : null);
    };
    const showers = column('showers'), total = column('precipitation');
    const rain = column('rain').map((v,i)=>{
      const r = modelPrecipitation(v), sh = modelPrecipitation(showers[i]);
      if (r!==null && sh!==null) return r+sh;
      // Zero total precipitation also establishes a dry hour. Snow alone
      // cannot be used to infer rain when a liquid component is missing.
      return total[i]===0 ? 0 : null;
    });
    const precip = total.map((v,i)=>v!==null ? modelPrecipitation(v) : rain[i]);
    return {...m, isPrimary:false, values:column(metric), codes:column('weather_code'), rain, precip};
  });
  const members = [primaryMember, ...otherMembers];
  const stats = h.time.map((_,i)=>{
    const values = members.map(m=>m.values[i]).filter(Number.isFinite);
    if (values.length<2) return null;
    const low=Math.min(...values), high=Math.max(...values);
    return {low,high,count:values.length,mean:values.reduce((a,b)=>a+b,0)/values.length};
  });
  return {members, primaryMember, stats, metric, primary:h[metric] || h.time.map(()=>null), settings,
    first: h.time.findIndex(t=>t >= currentTime)};
}

function comparisonUnit(key) {
  if (isWindMetric(key)) return windUnit;
  if (key==='precipitation') return 'mm';
  if (key==='pressure_msl') return 'hPa';
  return '°C';
}

function comparisonNumber(v,key) {
  if (!Number.isFinite(v)) return '—';
  if (isWindMetric(key)) v *= windFactor();
  if (key==='precipitation' && v>0 && v<.05) return '<0.1';
  const text = v.toFixed(1);
  return Number(text) === 0 ? '0.0' : text;
}

function comparisonPrecipText(v) {
  if (!Number.isFinite(v) || v <= 0) return '';
  return v < .05 ? '<0.1mm' : v.toFixed(1) + 'mm';
}

function comparisonPrecipOpacity(v, isPrimary) {
  if (v >= 8) return 1;
  if (v >= 2.5) return isPrimary ? .92 : .84;
  if (v >= .5) return isPrimary ? .72 : .62;
  return isPrimary ? .44 : .36;
}

function comparisonDetail(series, i) {
  const {members,primaryMember,metric,stats,primary}=series;
  const unit=comparisonUnit(metric);
  const fmt=v=>comparisonNumber(v,metric);
  const s=stats[i];
  const anyPrecip=members.some(m=>Number.isFinite(m.precip?.[i]) && m.precip[i]>0);
  const rows=members.map(m=>{
    const code=m.codes[i];
    const condition=Number.isFinite(code) ? weather(code)[1] : '—';
    const badge=m.isPrimary ? '<em class="compare-primary-tag">主</em>' : '';
    const precip=comparisonPrecipText(m.precip?.[i]);
    const precipCell=anyPrecip ? `<small class="compare-val-rain${precip?' is-wet':''}">${precip || '—'}</small>` : '';
    return `<div class="compare-val-row${m.isPrimary ? ' is-primary' : ''}${anyPrecip ? ' has-rain' : ''}">
      <span class="compare-val-name" style="color:${m.color}">${m.name}${badge}</span>
      <strong class="compare-val-num">${fmt(m.values[i])}</strong>
      ${precipCell}
      <small class="compare-val-cond">${condition}</small>
    </div>`;
  }).join('');
  const summary = s ? `${s.count} 项均值 ${fmt(s.mean)} · 区间 ${fmt(s.low)}–${fmt(s.high)} · 差 ${fmt(s.high-s.low)}` : '有效预报不足两项';
  const primaryLabel = primaryMember ? `主预报 ${primaryMember.name}` : '主预报';
  return `<div class="compare-hour-head"><b>${comparisonFields[metric]} (${unit})</b><span>${primaryLabel} ${fmt(primary[i])}</span></div>
    <div class="compare-hour-summary">${summary}</div><div class="compare-values">${rows}</div>`;
}

// Compare simultaneous readings only. This describes spread, not forecast skill.
function spreadBrief(series, times, now) {
  const {stats, metric} = series;
  let peak = null, index;
  for (let i = now + 1; i <= now + 24 && i < times.length; i++) {
    const s = stats[i];
    if (!s || s.count < 2) continue;
    const gap = s.high - s.low;
    if (peak === null || gap > peak) {
      peak = gap;
      index = i;
    }
  }
  if (peak === null) return '';
  const time = times[index];
  const day = time.slice(0,10) === times[now].slice(0,10) ? '今天' : '明天';
  const name = comparisonFields[metric];
  const gap = comparisonNumber(peak, metric);
  const difference = gap === '0.0' ? '基本一致' : `相差 ${gap} ${comparisonUnit(metric)}`;
  return `${day} ${time.slice(11,16)}，${stats[index].count} 项${name}预报${difference}。`;
}

// Highlight the first six-hour period with a split on any precipitation.
// Each hourly total describes the interval ending at its timestamp.
function precipitationSplit(members, times, now) {
  for (let start = now; start < now + 24 && start + 6 < times.length; start += 6) {
    let wet = 0, valid = 0;
    for (const member of members) {
      const totals = member.precip.slice(start + 1, start + 7);
      if (totals.length !== 6 || !totals.every(Number.isFinite)) continue;
      valid++;
      if (totals.some(amount => amount > 0)) wet++;
    }
    if (!wet || wet === valid) continue;
    const clock = i => (times[i].slice(0,10) === times[now].slice(0,10) ? '' : '明天 ') + times[i].slice(11,16);
    const end = times[start].slice(0,10) === times[start+6].slice(0,10) ? times[start+6].slice(11,16) : clock(start+6);
    const period = start === now ? '未来 6 小时' : clock(start) + '–' + end;
    return `${period}，${valid} 项预报中有 ${wet} 项预计有降水。`;
  }
  return '';
}

function comparisonBrief(series, times, now) {
  const {members}=series;
  const endTimes=[], votes=[];
  let latestStart=now;
  for (const m of members) {
    const ahead=m.rain.slice(now+1,now+7);
    if (ahead.length!==6 || !ahead.every(Number.isFinite)) continue;
    const first=ahead.findIndex(v=>v>0);
    votes.push(first!==-1);
    if (first<0) continue;
    let last=now+1+first;
    latestStart=Math.max(latestStart,last);
    while (m.rain[last+1]>0 && last<now+24) last++;
    if (m.rain[last+1]===0) endTimes.push(times[last]);
  }
  const spread = spreadBrief(series, times, now);
  if (votes.length<2) return precipitationSplit(members, times, now) + spread;
  const count=votes.filter(Boolean).length;
  if (!count) return (precipitationSplit(members, times, now) || `${votes.length} 项预报均无雨。`) + spread;
  let text=count===votes.length ? `${count} 项预报均有雨` :
    `${votes.length} 项预报中有 ${count} 项报雨`;
  if (endTimes.length>=2 && endTimes.length===count && endTimes.every(t=>t>=times[latestStart])) {
    endTimes.sort();
    const clock=t=>(t.slice(0,10)===times[now].slice(0,10)?'':'明天 ')+t.slice(11,16);
    const lo=clock(endTimes[0]), hi=clock(endTimes.at(-1));
    text+='，预计 '+lo+(lo===hi?' 前后':' 至 '+hi+' 之间')+'雨停';
  }
  return text+'。'+spread;
}

// Use straight segments for each bound and member. Identical interpolation
// keeps the mean inside the band, including when individual models cross.
function comparisonPlot(series, tx, step, base, mini, markerX=null) {
  const {metric,members,primaryMember,stats,primary,settings}=series;
  const rowHeight=21;
  const rainHeaderGap=20;
  const values=[...primary,...members.flatMap(m=>m.values)].filter(Number.isFinite);
  if (!values.length) {
    return {svg:`<g data-comparison="${metric}"></g>`,labels:[],
      airRatios:primary.map(()=>null), feelsRatios:null};
  }
  const top=mini?8:20, bottom=Math.max(top+24, base-(mini?8:members.length*rowHeight+rainHeaderGap+12));
  const factor=isWindMetric(metric)?windFactor():1;
  let rawMin=Infinity, rawMax=-Infinity;
  for (const v of values) {
    const scaled = v * factor;
    if (scaled < rawMin) rawMin = scaled;
    if (scaled > rawMax) rawMax = scaled;
  }
  const minimum=isWindMetric(metric)?0:rawMin;
  const maximum=Math.max(minimum+1, rawMax);
  const target=Math.max(1e-6, (maximum-minimum)/4);
  const scale=10**Math.floor(Math.log10(target));
  let interval=([1,2,2.5,5].find(n=>n*scale>=target) || 10)*scale;
  if (!Number.isFinite(interval) || interval <= 0) interval = Math.max(1, (maximum - minimum) / 4);
  let first=Math.floor(minimum/interval);
  let last=Math.ceil(maximum/interval);
  // Guard against malformed extreme values causing excessive SVG grid lines or main-thread stalls.
  if (!Number.isFinite(first) || !Number.isFinite(last) || last - first > 10) {
    interval = (maximum - minimum) / 4;
    first = Math.floor(minimum / interval);
    last = Math.min(first + 10, Math.ceil(maximum / interval));
  }
  const low=first*interval/factor, high=Math.max(low+1e-6, last*interval/factor);
  const ty=v=>bottom-(v-low)/(high-low)*(bottom-top);
  const point=(i,v)=>tx(i).toFixed(2)+' '+ty(v).toFixed(2);
  const totalWidth=step*primary.length;
  let svg='<g data-comparison="'+metric+'">';
  if (!mini && Number.isFinite(markerX) && markerX > 0) {
    svg+=`<rect data-past-shade x="0" y="0" width="${markerX.toFixed(2)}" height="${base}" fill="#04101d" fill-opacity=".18"/>`;
  }
  const labels=[];
  for (let k=first;k<=last;k++) {
    const v=k*interval/factor;
    const value=String(Number((k*interval).toFixed(3)));
    if (!mini) {
      svg+=`<path d="M0 ${ty(v).toFixed(2)}H${totalWidth}" stroke="#c7e3ff" stroke-opacity=".12" stroke-dasharray="2 4"/>`;
      labels.push({value,y:ty(v)});
    }
  }
  const drawLine=(a,color,width,{dash='none',id,opacity=1,role}={})=>{
    const d=a.map((v,i)=>Number.isFinite(v)?(Number.isFinite(a[i-1])?'L':'M')+point(i,v):'').join('');
    if (!d) return '';
    const dashAttr = dash && dash !== 'none' ? ` stroke-dasharray="${dash}"` : '';
    const opacityAttr = opacity < 1 ? ` stroke-opacity="${opacity}"` : '';
    const roleAttr = role ? ` data-role="${role}"` : '';
    return `<path ${id ? `data-curve="${id}"` : ''}${roleAttr} fill="none" d="${d}" stroke="${color}" stroke-width="${mini ? 1.15 : width}"${dashAttr}${opacityAttr} stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
  };
  const otherMembers = members.filter(m=>!m.isPrimary);
  if (settings.band) {
    svg+='<g data-band-group>';
    for(let i=0;i<stats.length;) {
      if (!stats[i]) { i++; continue; }
      const start=i;
      let up='',down='';
      while(stats[i]) {
        up+=(i===start?'M':'L')+point(i,stats[i].high);
        down='L'+point(i,stats[i].low)+down;
        i++;
      }
      svg+=`<path data-spread d="${up+down}Z" fill="${bandColor}" fill-opacity="${mini ? .18 : .14}"/>`;
      if (!mini) {
        const lowPath=down.replace(/^L/,'M');
        svg+=`<path d="${up}" fill="none" stroke="${bandColor}" stroke-opacity=".28" stroke-width="0.85" vector-effect="non-scaling-stroke"/>`;
        svg+=`<path d="${lowPath}" fill="none" stroke="${bandColor}" stroke-opacity=".28" stroke-width="0.85" vector-effect="non-scaling-stroke"/>`;
      }
    }
    svg+='</g>';
  }
  if (settings.mean) {
    svg+=`<g data-mean-group>${drawLine(stats.map(s=>s?.mean),meanColor,1.55,{dash:'2.5 2.5',opacity:.82,role:'mean'})}</g>`;
  }
  // Keep every member selectable, including when overview hides individual lines.
  if (!mini) {
    svg+='<g data-curves>';
    svg+=`<g data-member-lines opacity="${settings.lines ? .86 : 0}">`;
    for (const m of otherMembers) svg+=drawLine(m.values,m.color,1.65,{dash:m.dash,id:m.id});
    svg+='</g>';
    svg+=drawLine(primary,primaryColor,2.2,{id:primaryMember?.id || settings.source,role:'primary'});
    svg+='</g>';
  } else {
    svg+=drawLine(primary,primaryColor,1.15);
  }
  if(!mini) {
    const rainTop = bottom + 11;
    svg+=`<path d="M0 ${rainTop}H${totalWidth}" stroke="#c7e3ff" stroke-opacity=".16"/>`;
    labels.push({value:'降水量',y:bottom+rainHeaderGap,kind:'section'});
    const bandH=7, halfH=bandH/2;
    const drawDry=(x0,x1,y,color)=>`<rect x="${x0.toFixed(2)}" y="${y-1}" width="${Math.max(0,x1-x0).toFixed(2)}" height="2" fill="${color}" opacity=".12"/>`;
    // Build lightweight rounded-end cell paths without per-segment SVG <clipPath> elements.
    const cellPath=(x,yTop,w,h,rL,rR)=>{
      const rl=Math.min(rL,w/2,h/2), rr=Math.min(rR,w/2,h/2);
      const x1=x+w, y1=yTop+h;
      const f=n=>n.toFixed(2);
      if (rl<=0 && rr<=0) return `<rect x="${f(x)}" y="${f(yTop)}" width="${f(w)}" height="${f(h)}"`;
      let d=`M${f(x+rl)} ${f(yTop)}H${f(x1-rr)}`;
      d+=rr>0?`Q${f(x1)} ${f(yTop)} ${f(x1)} ${f(yTop+rr)}V${f(y1-rr)}Q${f(x1)} ${f(y1)} ${f(x1-rr)} ${f(y1)}`:`V${f(y1)}`;
      d+=`H${f(x+rl)}`;
      d+=rl>0?`Q${f(x)} ${f(y1)} ${f(x)} ${f(y1-rl)}V${f(yTop+rl)}Q${f(x)} ${f(yTop)} ${f(x+rl)} ${f(yTop)}Z`:'Z';
      return `<path d="${d}"`;
    };
    const drawWetSegment=(m,start,end,y)=>{
      let out='<g data-wet-seg>';
      const yTop=y-halfH;
      for (let i=start;i<end;i++) {
        const v=m.precip[i];
        const op=comparisonPrecipOpacity(v,m.isPrimary);
        const isFirst=i===start, isLast=i===end-1;
        const rx0=tx(i-1), rw=step+(isLast?0:0.35);
        out+=`${cellPath(rx0,yTop,rw,bandH,isFirst?3.2:0,isLast?3.2:0)} fill="${m.color}" fill-opacity="${op}"/>`;
        if (v>=8) {
          const hx0=rx0+(isFirst?1.2:0), hw=Math.max(1, rw-(isFirst?1.2:0)-(isLast?1.2:0));
          out+=`<rect x="${hx0.toFixed(2)}" y="${yTop.toFixed(2)}" width="${hw.toFixed(2)}" height="1.4" rx=".7" fill="#ffffff" fill-opacity=".42"/>`;
        }
      }
      out+='</g>';
      return out;
    };
    members.forEach((m,j)=>{
      const y=bottom+rainHeaderGap+11+j*rowHeight;
      labels.push({value:m.name,y,color:m.color,model:m});
      svg+=`<g data-rain="${m.id}"${m.isPrimary ? ' data-primary-rain="true"' : ''}>`;
      svg+=`<path d="M0 ${y}H${totalWidth}" stroke="#b8dcfa" stroke-opacity="${m.isPrimary ? .14 : .08}"/>`;
      const seriesPrecip=m.precip || m.rain;
      for (let i=0;i<seriesPrecip.length;) {
        // Consume the first hour unconditionally, even for malformed or missing values.
        const start=i++;
        const v=modelPrecipitation(seriesPrecip[start]);
        if (v===null) continue;
        if (v>0) {
          while (i<seriesPrecip.length && Number.isFinite(seriesPrecip[i]) && seriesPrecip[i]>0) i++;
          svg+=drawWetSegment({...m,precip:seriesPrecip},start,i,y);
        } else {
          while (i<seriesPrecip.length && seriesPrecip[i]===0) i++;
          svg+=drawDry(tx(start-1),tx(i-1),y,m.color);
        }
      }
      svg+='</g>';
    });
  }
  const ratios=arr=>arr.map(v=>Number.isFinite(v)?ty(v)/(mini?144:405):null);
  return {svg:svg+'</g>',labels, airRatios:ratios(primary),
    feelsRatios:settings.mean?ratios(stats.map(s=>s?.mean)):null};
}

// Raise a copy of the chosen path while preserving its dash pattern and keeping the primary visible as reference.
function bindComparisonAxis(axis,scroll) {
  let selected='';
  function highlight(id) {
    const curves=scroll.querySelector('[data-curves]');
    const line=id && axis.querySelector(`[data-model="${id}"]:enabled`) && curves?.querySelector(`[data-curve="${id}"]`);
    selected=line ? id : '';
    scroll.querySelectorAll('[data-highlight]').forEach(el=>el.remove());
    const bandGroup=scroll.querySelector('[data-band-group]');
    const meanGroup=scroll.querySelector('[data-mean-group]');
    const primaryLine=curves?.querySelector('[data-role="primary"]');
    const memberGroup=curves?.querySelector('[data-member-lines]');
    const selectingPrimary=line ? line.dataset?.role==='primary' : false;
    if (curves) {
      if (!line) {
        curves.setAttribute('opacity','1');
        if (primaryLine) primaryLine.removeAttribute('opacity');
        if (memberGroup) memberGroup.removeAttribute('data-dimmed');
      } else if (selectingPrimary) {
        curves.setAttribute('opacity','1');
        if (memberGroup) memberGroup.setAttribute('data-dimmed','true');
      } else {
        curves.setAttribute('opacity','.14');
      }
    }
    if (bandGroup) bandGroup.setAttribute('opacity', line ? '.25' : '1');
    if (meanGroup) meanGroup.setAttribute('opacity', line ? '.22' : '1');
    for (const strip of scroll.querySelectorAll('[data-rain]')) {
      const keep = !selected || strip.dataset.rain===selected || strip.dataset.primaryRain==='true';
      strip.setAttribute('opacity', !selected ? '1' : strip.dataset.rain===selected ? '1' : keep ? '.55' : '.22');
    }
    if (line) {
      if (!selectingPrimary && primaryLine) {
        const refCopy=primaryLine.cloneNode(true);
        refCopy.removeAttribute('data-curve');
        refCopy.setAttribute('data-highlight','primary-ref');
        refCopy.setAttribute('opacity','.48');
        curves.parentNode.append(refCopy);
      }
      const top=line.cloneNode(true);
      top.removeAttribute('data-curve');
      top.setAttribute('data-highlight',id);
      if (top.tagName.toLowerCase()==='path') {
        const baseWidth=Number(top.getAttribute('stroke-width')) || 1.7;
        top.setAttribute('stroke-width', String(Math.min(2.8, baseWidth + 0.85)));
        top.setAttribute('stroke-opacity','1');
      } else {
        top.setAttribute('opacity','1');
      }
      curves.parentNode.append(top);
    }
    for (const button of axis.querySelectorAll('button')) {
      button.setAttribute('aria-pressed',String(button.dataset.model===selected));
    }
  }
  axis.onclick=e=>{
    const button=e.target.closest('button');
    if (button) highlight(button.dataset.model===selected ? '' : button.dataset.model);
  };
  return labels=>{
    axis.innerHTML=labels.map(({value,y,color,model,kind})=>{
      const style=`top:${100*y/405}%;color:${color || '#b8d4ec'}`;
      if (!model) return `<span class="${kind==='section'?'compare-axis-section':'compare-axis-tick'}" aria-hidden="true" style="${style}">${value}</span>`;
      const available=model.values.some(Number.isFinite);
      const label=available ? '突出显示'+value+(model.isPrimary?'（主预报）':'') : value+'暂无数据';
      const key=modelLineKey(model.dash, model.isPrimary);
      const badge=model.isPrimary ? '<em class="compare-primary-tag">主</em>' : '';
      return `<button type="button" data-model="${model.id}"${model.isPrimary?' data-primary="true"':''} style="${style}" title="${label}" aria-label="${label}" ${available?'':'disabled'}>${available?key:'— '}<span>${value}</span>${badge}</button>`;
    }).join('');
    if (labels.some(mark=>mark.model)) highlight(selected);
    else selected='';
  };
}

function mountForecastTools(root,forecast,location,now,onChange) {
  const range=root.querySelector('.range-tools');
  const layer=range.querySelector('.composite-layer-picker');
  const source=forecast.source || 'auto';
  const settings=validateForecastOptions(switchPrimary(forecastOptions,source), !!forecast.qweather_enabled);
  const includeQ=settings.enabled ? (source==='qweather' || settings.members.includes('qweather')) : source==='qweather';
  const readModels=modelLoader(forecast,location,includeQ,settings.enabled && settings.members.includes('auto'));
  const picker=document.createElement('details');
  picker.className='forecast-picker';
  const choices={...forecastNames,auto:'Open-Meteo 自动优选',ecmwf_ifs025:'ECMWF IFS'};
  if (!settings.hasQ) delete choices.qweather;
  const setupHint = {
    missing_key: '和风天气未启用。请在 .env 填写 QWEATHER_KEY，然后重启服务。',
    missing_host: '和风天气未启用。请在 .env 填写 QWEATHER_HOST，然后重启服务。',
    invalid_host: '和风天气未启用。请将 QWEATHER_HOST 改为和风控制台「设置」中的专属 API Host（以 .qweatherapi.com 结尾），然后重启服务。'
  }[forecast.qweather_issue];
  const checked=b=>b?'checked':'';
  picker.innerHTML=`<summary aria-label="主预报：${forecastNames[source]}，打开预报设置">${forecastNames[source]}</summary>
    <form class="forecast-options">
      ${metricPicker(choices,'选择主预报','主预报')}
      <label class="forecast-switch">多模型对比<input type="checkbox" role="switch" name="enabled" ${checked(settings.enabled)}></label>
      <fieldset>
        <legend>额外对比来源 · 至少选一项（主预报自动参与统计）</legend>
        <div class="forecast-checks" data-members></div>
        <div class="forecast-checks forecast-layers">${[['mean','均值线'],['band','分歧带'],['lines','分线']].map(([key,label])=>
          `<label><input type="checkbox" name="${key}" ${checked(settings[key])}>${label}</label>`).join('')}</div>
        <small>主预报自动计入均值与分歧带，分歧带覆盖所有所选来源的最低至最高值。</small>
      </fieldset>
      <span role="alert" hidden></span>
      <div class="forecast-buttons"><button type="button" data-cancel>取消</button><button type="submit">应用</button></div>
    </form>`;
  layer.before(picker);
  const form=picker.querySelector('form'), fields=form.elements;
  if (setupHint) {
    const hint=document.createElement('span');
    hint.className='source-note';
    hint.textContent=setupHint;
    form.querySelector('.forecast-switch').before(hint);
  }
  const error=form.querySelector('[role=alert]');
  const memberList=form.querySelector('[data-members]');
  let draft=settings;
  function configure() {
    form.querySelector('fieldset').hidden=!fields.enabled.checked;
    error.hidden=true;
  }
  function paintMembers() {
    memberList.innerHTML=eligibleModels(draft.source,settings.hasQ).map(m=>
      `<label><input type="checkbox" name="members" value="${m.id}" ${checked(draft.members.includes(m.id))}>
        <span style="--ink:${m.color}">${forecastNames[m.id]}</span></label>`).join('');
    configure();
  }
  const syncPrimary=bindMetricPicker(form,source,value=>{
    draft=switchPrimary(draft,value);
    paintMembers();
  });
  form.onchange=e=>{
    if (e.target.name==='members') draft={...draft,members:new FormData(form).getAll('members')};
    configure();
  };
  function resetForm() {
    form.reset();
    form.querySelector('.metric-picker').open=false;
    draft=settings;
    syncPrimary(source);
    paintMembers();
  }
  resetForm();
  const trigger=picker.querySelector('summary');
  trigger.onclick=()=>{
    if (!picker.open) {
      layer.open=false;
      resetForm();
    }
  };
  function dismiss() {
    picker.open=false;
    trigger.focus({preventScroll:true});
  }
  picker.onkeydown=e=>{if(e.key==='Escape') dismiss()};
  form.querySelector('[data-cancel]').onclick=dismiss;
  form.onsubmit=e=>{
    e.preventDefault();
    const next={...draft,enabled:fields.enabled.checked,mean:fields.mean.checked,
      band:fields.band.checked,lines:fields.lines.checked};
    if (next.enabled && next.members.length<1) {
      error.textContent='请至少选择一个额外预报来源参与对比';
      error.hidden=false;
      return;
    }
    picker.open=false;
    const reload = next.source!==source || next.source!==forecastOptions.source;
    saveForecastOptions(next);
    if (reload) load(place,false,true);
    else render(root._viewState());
  };
  if (forecast.fallback_from) {
    const notice=document.createElement('div');
    notice.className='source-note';
    notice.textContent=`${forecastNames[forecast.fallback_from]}暂不可用，已切回自动优选。`;
    range.before(notice);
  }
  const state={picker,readModels,series:null,brief:'',paint:()=>{},primaryId:source,primaryDaily:forecast.daily};
  if (!settings.enabled) return state;
  state.members=[findModel(source), ...allModels.filter(m=>m.id!==source && settings.members.includes(m.id))];

  root.querySelector('.trend-title h2').textContent='多模型对比';
  range.classList.add('is-comparing');
  range.style.setProperty('--primary-line',primaryColor);
  layer.hidden=true;
  const controls=document.createElement('div');
  controls.className='compare-controls';
  controls.innerHTML=`${metricPicker(comparisonFields,'主图对比指标','')}
    <div class="compare-toggles" role="group" aria-label="对比显示图层">
      <button type="button" data-toggle="band" title="显示或隐藏各模型最高到最低的分歧区间"><i class="is-band" style="--ink:${bandColor}"></i>分歧带</button>
      <button type="button" data-toggle="mean" title="显示或隐藏多模型均值线"><i class="is-mean" style="--ink:${meanColor}"></i>均值</button>
      <button type="button" data-toggle="lines" title="显示或隐藏各来源单独曲线"><i class="is-lines"></i>分线</button>
    </div>
    <button type="button" data-exit aria-label="退出对比" title="退出对比">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>
    </button>`;
  range.append(controls);
  const bar=document.createElement('div');
  bar.className='compare-bar';
  bar.innerHTML=`<div class="compare-meta"><div class="compare-legend"></div></div>
    <div class="compare-status" role="status"></div>`;
  bar.querySelector('.compare-meta').prepend(range.querySelector('.composite-readout'));
  range.after(bar);
  const toggleGroup=controls.querySelector('.compare-toggles');
  const toggleButtons={
    band: controls.querySelector('[data-toggle="band"]'),
    mean: controls.querySelector('[data-toggle="mean"]'),
    lines: controls.querySelector('[data-toggle="lines"]')
  };
  const info=bar.querySelector('.compare-status');
  const legend=bar.querySelector('.compare-legend');
  let result;
  function paint() {
    for (const [k,btn] of Object.entries(toggleButtons)) {
      btn.setAttribute('aria-pressed',String(settings[k]));
    }
    if (!result) return;
    const s=comparisonSeries(forecast.hourly,forecast.current.time,result.hourly,settings,result.auto_hourly);
    const usable=s.stats.some(Boolean);
    state.series=usable?s:null;
    state.brief=usable?comparisonBrief(s,forecast.hourly.time,now):'';
    legend.hidden=!usable;
    legend.innerHTML=`<span class="compare-unit">${comparisonUnit(s.metric)}</span><span class="compare-count">含主预报 ${s.members.length} 项</span><span class="compare-rain-scale" title="底部连续色带深浅表示每小时降水量（浅为小雨，深为大雨）"><span>雨量</span><i aria-hidden="true"></i></span>`;
    info.textContent=!usable?'有效预报不足两项，暂时显示常规趋势。':
      result.qweather_unavailable?'和风天气暂不可用，统计仅含可用预报。':'';
    const missingAuto=s.members.some(m=>m.id==='auto' && (!m.values.some(Number.isFinite) || !m.rain.some(Number.isFinite)));
    if (missingAuto) info.textContent+=' 自动优选数据不完整。';
    if (result.qweather_unavailable || missingAuto) info.insertAdjacentHTML('beforeend',' <button type="button" data-retry>重试</button>');
  }
  function saveDisplay(enabled) {
    // Keep the requested source for the next refresh after a temporary fallback.
    const {metric,lines,mean,band}=settings;
    const preferences=forecast.fallback_from ? forecastOptions : settings;
    saveForecastOptions({...preferences,enabled,metric,lines,mean,band});
  }
  function update() {
    saveDisplay(true);
    form.elements.lines.defaultChecked=settings.lines;
    form.elements.mean.defaultChecked=settings.mean;
    form.elements.band.defaultChecked=settings.band;
    paint();
    onChange();
  }
  state.paint=paint;
  bindMetricPicker(controls,settings.metric,value=>{settings.metric=value;update()});
  for (const [k,btn] of Object.entries(toggleButtons)) {
    btn.onclick=()=>{
      settings[k]=!settings[k];
      update();
    };
  }
  controls.querySelector('[data-exit]').onclick=()=>{
    saveDisplay(false);
    render(root._viewState());
  };
  async function start() {
    info.textContent='正在获取逐小时预报…';
    try {
      const next=await readModels();
      if (!bar.isConnected) return;
      if (!next.hourly?.time?.length) throw Error('Missing forecast');
      result=next;
      if (next.qweather_credits) showWeatherCredits(next.qweather_credits);
      paint();
      onChange();
    } catch (err) {
      if (!bar.isConnected || err?.name === 'AbortError') return;
      info.innerHTML='暂时无法对比，保留常规趋势。 <button type="button" data-retry>重试</button>';
    }
  }
  info.onclick=e=>{
    if (!e.target.closest('[data-retry]')) return;
    modelRequests.delete(forecast.hourly.time);
    start();
  };
  paint();
  start();
  return state;
}
