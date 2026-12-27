// The primary is a reference. Only the other selected sources enter statistics.
const autoModel = {id:'auto', name:'自动优选', color:'#79e69c', dash:'10 5'};
const qweatherModel = {id:'qweather', name:'和风', color:'#e3ee76', dash:'2.5 3.5'};
const primaryColor = '#ffc161';
const meanColor = '#59f1f1';
const allModels = [autoModel, ...forecastModels, qweatherModel];
const forecastNames = {
  auto:'自动优选', ecmwf_ifs025:'ECMWF', gfs_global:'GFS', icon_global:'ICON', qweather:'和风天气'
};
const comparisonFields = {
  temperature_2m:'气温', apparent_temperature:'体感', wind_speed_10m:'风速',
  wind_gusts_10m:'阵风', pressure_msl:'气压', precipitation:'降水量'
};
const preferenceKey = 'weather-forecast-options';
function eligibleModels(source, hasQ) {
  return allModels.filter(m=>m.id!==source && (hasQ || m.id!=='qweather'));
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
    members: members.length>=2 ? members : eligible,
    metric: typeof p?.metric==='string' && Object.hasOwn(comparisonFields,p.metric) ? p.metric : 'temperature_2m',
    mean: p?.mean !== false || !(lines || band), band, lines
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
function modelLoader(forecast, location, includeQ) {
  const timeline = forecast.hourly.time;
  return () => {
    const cached = modelRequests.get(timeline);
    if (cached?.includeQ === includeQ) return cached.request;
    const url = `/api/models?lat=${location.latitude}&lon=${location.longitude}${includeQ ? '&qweather=1' : ''}`;
    const request = api(url).then(result => {
      const incomplete = result.qweather_unavailable || !result.hourly?.time?.length || !result.daily?.time?.length;
      if (incomplete && modelRequests.get(timeline)?.request === request) modelRequests.delete(timeline);
      return result;
    }).catch(error => {
      if (modelRequests.get(timeline)?.request === request) modelRequests.delete(timeline);
      throw error;
    });
    modelRequests.set(timeline,{includeQ, request});
    return request;
  };
}

function comparisonSeries(h, currentTime, raw, settings, autoHourly) {
  const metric = settings.metric;
  const timeline = new Map((raw.time || []).map((t,i)=>[t,i]));
  const indices = h.time.map(t=>t >= currentTime ? timeline.get(t) : undefined);
  const members = eligibleModels(settings.source,settings.hasQ).filter(m=>settings.members.includes(m.id)).map(m=>{
    const column = key => {
      if (m.id==='auto') {
        const values = autoHourly?.[key] || [];
        return h.time.map((t,i)=>t>=currentTime && Number.isFinite(values[i]) ? values[i] : null);
      }
      const values = raw[key+'_'+m.id] || [];
      return indices.map(i=>Number.isFinite(values[i]) ? values[i] : null);
    };
    const showers = column('showers');
    const rain = column('rain').map((v,i)=>v===null || showers[i]===null ? null : v+showers[i]);
    return {...m, values:column(metric), codes:column('weather_code'), rain};
  });
  const stats = indices.map((_,i)=>{
    const values = members.map(m=>m.values[i]).filter(Number.isFinite);
    if (values.length<2) return null;
    const low=Math.min(...values), high=Math.max(...values);
    return {low,high,count:values.length,mean:values.reduce((a,b)=>a+b,0)/values.length};
  });
  return {members, stats, metric, primary:h[metric] || h.time.map(()=>null), settings,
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
  return v.toFixed(1);
}

function comparisonDetail(series, i) {
  const {members,metric,stats,primary}=series;
  const unit=comparisonUnit(metric);
  const fmt=v=>comparisonNumber(v,metric);
  const s=stats[i];
  const row=members.map(m=>{
    const code=m.codes[i];
    const condition=Number.isFinite(code) ? weather(code)[1] : '—';
    return `<span><b style="color:${m.color}">${m.name}</b> ${fmt(m.values[i])} · ${condition}</span>`;
  }).join('');
  const summary = s ? `${s.count} 项均值 ${fmt(s.mean)} · ${fmt(s.low)}～${fmt(s.high)} · 相差 ${fmt(s.high-s.low)}` : '有效预报不足两项';
  return `<b>${comparisonFields[metric]} (${unit}) · 主预报 ${fmt(primary[i])}</b>
    <div>${summary}</div><div class="compare-values">${row}</div>`;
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
  if (votes.length<2) return '';
  const count=votes.filter(Boolean).length;
  if (!count) return `${votes.length} 项预报均无雨。`;
  let text=count===votes.length ? `${count} 项预报均有雨` :
    `${votes.length} 项预报中有 ${count} 项报雨`;
  if (endTimes.length>=2 && endTimes.length===count && endTimes.every(t=>t>=times[latestStart])) {
    endTimes.sort();
    const clock=t=>(t.slice(0,10)===times[now].slice(0,10)?'':'明天 ')+t.slice(11,16);
    const lo=clock(endTimes[0]), hi=clock(endTimes.at(-1));
    text+='，预计 '+lo+(lo===hi?' 前后':' 至 '+hi+' 之间')+'雨停';
  }
  return text+'。';
}

// Use straight segments for each bound and member. Identical interpolation
// keeps the mean inside the band, including when individual models cross.
function comparisonPlot(series, tx, step, base, mini) {
  const {metric,members,stats,primary,settings}=series;
  const bars=metric==='precipitation';
  const showLines=settings.lines && !bars && !mini;
  const rowHeight=showLines ? 28 : 19;
  const values=[...primary,...members.flatMap(m=>m.values)].filter(Number.isFinite);
  const top=mini?8:24, bottom=base-(mini?8:members.length*rowHeight+35);
  const factor=isWindMetric(metric)?windFactor():1;
  const minimum=bars||isWindMetric(metric)?0:Math.min(...values)*factor;
  const maximum=Math.max(minimum+(bars ? .1 : 1), Math.max(...values)*factor);
  const target=(maximum-minimum)/4;
  const scale=10**Math.floor(Math.log10(target));
  const interval=([1,2,2.5,5].find(n=>n*scale>=target) || 10)*scale;
  const first=Math.floor(minimum/interval);
  const last=Math.ceil(maximum/interval);
  const low=first*interval/factor, high=last*interval/factor;
  const ty=v=>bottom-(v-low)/(high-low)*(bottom-top);
  const point=(i,v)=>tx(i).toFixed(2)+' '+ty(v).toFixed(2);
  let svg='<g data-comparison="'+metric+'">';
  const labels=[];
  for (let k=first;k<=last;k++) {
    const v=k*interval/factor;
    const value=String(Number((k*interval).toFixed(3)));
    if (!mini) {
      svg+=`<path d="M0 ${ty(v)}H${step*primary.length}" stroke="#c7e3ff" stroke-opacity=".17" stroke-dasharray="3 4"/>`;
      labels.push({value,y:ty(v)});
    }
  }
  const drawLine=(a,color,width,{dash='none',id,outline}={})=>{
    const d=a.map((v,i)=>Number.isFinite(v)?(Number.isFinite(a[i-1])?'L':'M')+point(i,v):'').join('');
    const stroke=(ink,size)=>`<path ${id ? `data-curve="${id}"` : ''} fill="none" d="${d}" stroke="${ink}" stroke-width="${size}" stroke-dasharray="${dash}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
    return (outline && !mini ? stroke('#0b223a',width+2.4) : '') + stroke(color,mini ? 1.1 : width);
  };
  if (bars) {
    const group=[{values:primary,color:primaryColor},...members];
    const width=step*.88/group.length;
    group.forEach((m,j)=>{
      m.values.forEach((v,i)=>{
        if (v>0) svg+=`<rect x="${tx(i)+(j-group.length/2)*width}" y="${ty(v)}" width="${width*.92}" height="${bottom-ty(v)}" fill="${m.color}"/>`;
      });
    });
  } else {
    if (settings.band) {
      for(let i=0;i<stats.length;) {
        if (!stats[i]) { i++; continue; }
        const start=i;
        let up='',down='';
        while(stats[i]) {
          up+=(i===start?'M':'L')+point(i,stats[i].high);
          down='L'+point(i,stats[i].low)+down;
          i++;
        }
        svg+=`<path data-spread d="${up+down}Z" fill="#54ead9" fill-opacity=".24"/>`;
      }
    }
    if (showLines) {
      svg+='<g data-curves>';
      for (const m of members) svg+=drawLine(m.values,m.color,1.85,m);
    }
    if(settings.mean) svg+=drawLine(stats.map(s=>s?.mean),meanColor,2.15);
    // Keep the reference legible above coincident members and the mean.
    svg+=drawLine(primary,primaryColor,2.65,{outline:true});
    if (!mini) {
      const every=[1,2,3,6,12,24].find(n=>n*step>=52) || 48;
      primary.forEach((v,i)=>{
        if (i%every || !Number.isFinite(v)) return;
        svg+=`<circle cx="${tx(i)}" cy="${ty(v)}" r="3.6" fill="#102a41" stroke="${primaryColor}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
      });
    }
    if (showLines) svg+='</g>';
  }
  if(!mini) labels.push({value:'降雨时段',y:bottom+19});
  if(!mini) members.forEach((m,j)=>{
    const y=bottom+19+(j+1)*rowHeight;
    labels.push({value:m.name,y,color:m.color,model:showLines ? m : null});
    svg+=`<path d="M0 ${y}H${step*primary.length}" stroke="#b8dcfa" stroke-opacity=".08"/>`;
    m.rain.forEach((v,i)=>{
      if (!Number.isFinite(v)) return;
      svg+=`<rect x="${tx(i-1)}" y="${y-5}" width="${step}" height="10" fill="${m.color}" opacity="${v>0 ? .88 : .095}"/>`;
    });
  });
  const ratios=arr=>arr.map(v=>Number.isFinite(v)?ty(v)/(mini?144:405):null);
  return {svg:svg+'</g>',labels, airRatios:ratios(primary),
    feelsRatios:settings.mean&&!bars?ratios(stats.map(s=>s?.mean)):null};
}

// Raise a copy of the chosen path so even identical forecasts can be inspected.
// The original draw order and the values used for statistics stay intact.
function bindComparisonAxis(axis,scroll) {
  let selected='';
  function highlight(id) {
    const curves=scroll.querySelector('[data-curves]');
    const line=id && curves?.querySelector(`[data-curve="${id}"]`);
    selected=line ? id : '';
    scroll.querySelector('[data-highlight]')?.remove();
    if (curves) curves.setAttribute('opacity',line ? '.28' : '1');
    if (line) {
      const top=line.cloneNode();
      top.removeAttribute('data-curve');
      top.setAttribute('data-highlight',id);
      top.setAttribute('stroke-width','2.8');
      curves.after(top);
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
    axis.innerHTML=labels.map(({value,y,color,model})=>{
      const style=`top:${100*y/405}%;color:${color || '#c4dcf1'}`;
      if (!model) return `<span aria-hidden="true" style="${style}">${value}</span>`;
      return `<button type="button" data-model="${model.id}" style="${style}" title="突出显示${value}曲线" aria-label="突出显示${value}曲线">${modelLineKey(model.dash)}${value}</button>`;
    }).join('');
    if (labels.length) highlight(selected);
    else selected='';
  };
}

function mountForecastTools(root,forecast,location,now,onChange) {
  const range=root.querySelector('.range-tools');
  const layer=range.querySelector('.composite-layer-picker');
  const source=forecast.source || 'auto';
  const settings=validateForecastOptions(switchPrimary(forecastOptions,source), !!forecast.qweather_enabled);
  const includeQ=settings.enabled ? settings.members.includes('qweather') : source==='qweather';
  const readModels=modelLoader(forecast,location,includeQ);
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
        <legend>参与统计的预报 · 至少两项</legend>
        <div class="forecast-checks" data-members></div>
        <div class="forecast-checks forecast-layers">${[['mean','均值线'],['band','分歧带'],['lines','分线']].map(([key,label])=>
          `<label><input type="checkbox" name="${key}" ${checked(settings[key])}>${label}</label>`).join('')}</div>
        <small>主预报仅作参照，分歧带从最低值到最高值。</small>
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
    if (next.enabled && (next.members.length<2 || !(next.lines||next.mean||next.band))) {
      error.textContent=next.members.length<2?'请至少选择两个预报来源':'请至少保留一种显示方式';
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
  const state={picker,readModels,series:null,brief:'',paint:()=>{}};
  if (!settings.enabled) return state;
  state.members=allModels.filter(m=>settings.members.includes(m.id));

  root.querySelector('.trend-title h2').textContent='多模型对比';
  range.classList.add('is-comparing');
  range.style.setProperty('--primary-line',primaryColor);
  layer.hidden=true;
  const controls=document.createElement('div');
  controls.className='compare-controls';
  controls.innerHTML=`${metricPicker(comparisonFields,'主图对比指标','')}
    <button type="button" data-lines title="单独显示各来源的预报曲线">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.4" aria-hidden="true"><path d="m1.5 6 4-3 5 4 4-4M1.5 12l4-3 5 4 4-4"/></svg>分线
    </button>
    <button type="button" data-exit aria-label="退出对比" title="退出对比">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>
    </button>`;
  range.append(controls);
  const bar=document.createElement('div');
  bar.className='compare-bar';
  bar.innerHTML=`<div class="compare-meta"><div class="compare-legend"></div></div>
    <div class="compare-status" role="status"></div>`;
  bar.querySelector('.compare-meta').prepend(range.querySelector('.composite-readout'));
  range.after(bar);
  const lineBtn=controls.querySelector('[data-lines]');
  const info=bar.querySelector('.compare-status');
  const legend=bar.querySelector('.compare-legend');
  let result;
  function paint() {
    lineBtn.setAttribute('aria-pressed',String(settings.lines));
    lineBtn.hidden=settings.metric==='precipitation';
    range.classList.toggle('is-bars',lineBtn.hidden);
    if (!result) return;
    const s=comparisonSeries(forecast.hourly,forecast.current.time,result.hourly,settings,forecast.auto_hourly);
    const bars=s.metric==='precipitation';
    const usable=s.stats.some(Boolean);
    state.series=usable?s:null;
    state.brief=usable?comparisonBrief(s,forecast.hourly.time,now):'';
    const key=(color,name,type='')=>`<span><i class="${type}" style="--ink:${color}"></i>${name}</span>`;
    legend.hidden=!usable;
    legend.innerHTML=`<b>${comparisonUnit(s.metric)}</b>`+
      (!bars&&settings.mean?key(meanColor,'均值'):'')+(!bars&&settings.band?key('#54ead9','分歧带','block'):'');
    info.textContent=!usable?'有效预报不足两项，暂时显示常规趋势。':
      result.qweather_unavailable?'和风天气暂不可用，统计仅含可用预报。':'';
    if (result.qweather_unavailable) info.insertAdjacentHTML('beforeend',' <button type="button" data-retry>重试</button>');
  }
  function saveDisplay(enabled) {
    // Keep the requested source for the next refresh after a temporary fallback.
    const {metric,lines,mean}=settings;
    const preferences=forecast.fallback_from ? forecastOptions : settings;
    saveForecastOptions({...preferences,enabled,metric,lines,mean});
  }
  function update() {
    saveDisplay(true);
    form.elements.lines.defaultChecked=settings.lines;
    form.elements.mean.defaultChecked=settings.mean;
    paint();
    onChange();
  }
  state.paint=paint;
  bindMetricPicker(controls,settings.metric,value=>{settings.metric=value;update()});
  lineBtn.onclick=()=>{
    settings.lines=!settings.lines;
    if (!settings.lines&&!settings.band) settings.mean=true;
    update();
  };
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
    } catch {
      if (!bar.isConnected) return;
      info.innerHTML='暂时无法对比，保留常规趋势。 <button type="button" data-retry>重试</button>';
    }
  }
  info.onclick=e=>{if(e.target.closest('[data-retry]')) start()};
  paint();
  start();
  return state;
}
