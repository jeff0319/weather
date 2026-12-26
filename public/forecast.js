// A provider may also be the primary forecast. Only explicitly selected
// members participate in the statistics, never Open-Meteo Best Match.
const qweatherModel = {id:'qweather', name:'和风', color:'#cae78c'};
const allModels = [...forecastModels, qweatherModel];
const forecastNames = {
  auto:'自动优选', ecmwf_ifs025:'ECMWF', gfs_global:'GFS', icon_global:'ICON', qweather:'和风天气'
};
const comparisonFields = {
  temperature_2m:'气温', apparent_temperature:'体感', wind_speed_10m:'风速',
  wind_gusts_10m:'阵风', pressure_msl:'气压', precipitation:'降水量'
};
const preferenceKey = 'weather-forecast-options';
function validateForecastOptions(p) {
  const members = allModels.filter(m => Array.isArray(p?.members) && p.members.includes(m.id));
  const lines = p?.lines === true, band = p?.band !== false;
  return {
    source: typeof p?.source==='string' && Object.hasOwn(forecastNames,p.source) ? p.source : 'auto',
    enabled: p?.enabled === true,
    members: (members.length >= 2 ? members : forecastModels).map(m=>m.id),
    metric: typeof p?.metric==='string' && Object.hasOwn(comparisonFields,p.metric) ? p.metric : 'temperature_2m',
    mean: p?.mean !== false || !(lines || band), band, lines
  };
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

function comparisonSeries(h, currentTime, raw, settings) {
  const metric = settings.metric;
  const timeline = new Map((raw.time || []).map((t,i)=>[t,i]));
  const indices = h.time.map(t=>t >= currentTime ? timeline.get(t) : undefined);
  const members = allModels.filter(m=>settings.members.includes(m.id)).map(m=>{
    const column = key => {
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
  if (!count) return `${votes.length} 个来源均预计未来 6 小时无雨。`;
  let text=count===votes.length ? `${count} 个来源均预计未来 6 小时有雨` :
    `未来 6 小时，${votes.length} 个来源中有 ${count} 个预计会下雨`;
  if (endTimes.length>=2 && endTimes.length===count && endTimes.every(t=>t>=times[latestStart])) {
    endTimes.sort();
    const clock=t=>(t.slice(0,10)===times[now].slice(0,10)?'':'明天 ')+t.slice(11,16);
    const lo=clock(endTimes[0]), hi=clock(endTimes.at(-1));
    text+='，首轮雨预计在 '+lo+(lo===hi?' 前后':' 至 '+hi+' 之间')+'结束';
  }
  return text+'。';
}

// Use straight segments for each bound and member. Identical interpolation
// keeps the mean inside the band, including when individual models cross.
function comparisonPlot(series, tx, step, base, mini) {
  const {metric,members,stats,primary,settings}=series;
  const bars=metric==='precipitation';
  const values=[...primary,...members.flatMap(m=>m.values)].filter(Number.isFinite);
  const top=mini?8:24, bottom=base-(mini?8:members.length*17+23);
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
  const drawLine=(a,color,width,dash='none')=>{
    const d=a.map((v,i)=>Number.isFinite(v)?(Number.isFinite(a[i-1])?'L':'M')+point(i,v):'').join('');
    return `<path fill="none" d="${d}" stroke="${color}" stroke-width="${mini ? .95 : width}" stroke-dasharray="${dash}" stroke-linejoin="round" stroke-linecap="round"/>`;
  };
  if (bars) {
    const group=[{values:primary,color:'#ffbd7c'},...members.filter(m=>m.id!==settings.source)];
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
    if(settings.lines && !mini) members.forEach((m,j)=>{
      if(m.id!==settings.source) svg+=drawLine(m.values,m.color,1.4,['none','6 3','2 3','8 3 2 3'][j]);
    });
    svg+=drawLine(primary,'#ffbd7c',1.8,'5 3');
    if(settings.mean) svg+=drawLine(stats.map(s=>s?.mean),'#67f7e5',2.7);
  }
  if(!mini) members.forEach((m,j)=>{
    const y=bottom+17+j*17;
    labels.push({value:m.name,y,color:m.color});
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

function mountForecastTools(root,forecast,location,now,onChange) {
  const range=root.querySelector('.range-tools');
  const layer=range.querySelector('.composite-layer-picker');
  const available=forecast.qweather_enabled ? allModels : forecastModels;
  const members=forecastOptions.members.filter(id=>available.some(m=>m.id===id));
  const settings=validateForecastOptions({...forecastOptions,members});
  if (!forecast.qweather_enabled && settings.source==='qweather') settings.source='auto';
  const source=forecast.source || 'auto';
  const includeQ=source==='qweather' || (settings.enabled && settings.members.includes('qweather'));
  const readModels=modelLoader(forecast,location,includeQ);
  const picker=document.createElement('details');
  picker.className='forecast-picker';
  const choices=['auto',...available.map(m=>m.id)];
  const setupHint = {
    missing_key: '和风天气未启用。请在 .env 填写 QWEATHER_KEY，然后重启服务。',
    missing_host: '和风天气未启用。请在 .env 填写 QWEATHER_HOST，然后重启服务。',
    invalid_host: '和风天气未启用。请将 QWEATHER_HOST 改为和风控制台「设置」中的专属 API Host（以 .qweatherapi.com 结尾），然后重启服务。'
  }[forecast.qweather_issue];
  const checked=b=>b?'checked':'';
  picker.innerHTML=`<summary aria-label="预报来源和多模型设置">${forecastNames[source]}<span aria-hidden="true">⌄</span></summary>
    <form class="forecast-options">
      <label class="forecast-field">主预报<select name="source" aria-label="选择主预报">
        ${choices.map(id=>`<option value="${id}" ${settings.source===id?'selected':''}>${id==='auto'?'Open-Meteo 自动优选':id==='ecmwf_ifs025'?'ECMWF IFS':forecastNames[id]}</option>`).join('')}
      </select></label>
      <small>当前天气、历史和缺失项沿用 Open-Meteo 自动优选。</small>
      <label class="forecast-switch"><input type="checkbox" name="enabled" ${checked(settings.enabled)}>多模型对比</label>
      <fieldset>
        <legend>参与统计的预报（至少两项）</legend>
        <div class="forecast-checks">${available.map(m=>`<label style="color:${m.color}"><input type="checkbox" name="members" value="${m.id}" ${checked(settings.members.includes(m.id))}>${m.name}</label>`).join('')}</div>
        <div class="forecast-checks">${[['mean','均值线'],['band','分歧带'],['lines','各条曲线']].map(([key,label])=>`<label><input type="checkbox" name="${key}" ${checked(settings[key])}>${label}</label>`).join('')}</div>
        <small>分歧带连接同一小时的最低和最高预报值。降水量用分组柱显示。</small>
      </fieldset>
      <span role="alert" hidden></span>
      <div class="forecast-buttons"><button type="button">取消</button><button type="submit">应用</button></div>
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
  function configure() {
    form.querySelector('fieldset').hidden=!fields.enabled.checked;
    error.hidden=true;
  }
  form.onchange=configure;
  configure();
  picker.querySelector('summary').onclick=()=>{
    if (!picker.open) {
      layer.open=false;
      form.reset();
      configure();
    }
  };
  picker.onkeydown=e=>{if(e.key==='Escape'){picker.open=false;picker.querySelector('summary').focus()}};
  form.querySelector('[type=button]').onclick=()=>{picker.open=false};
  form.onsubmit=e=>{
    e.preventDefault();
    const next={...settings,source:fields.source.value,enabled:fields.enabled.checked,
      members:new FormData(form).getAll('members'),mean:fields.mean.checked,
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
  const notice=document.createElement('div');
  notice.className='source-note';
  notice.hidden=!forecast.fallback_from;
  if (!notice.hidden) notice.textContent=`${forecastNames[forecast.fallback_from]}暂不可用，已切回自动优选。`;
  range.before(notice);
  const bar=document.createElement('div');
  bar.className='compare-bar';
  bar.hidden=!settings.enabled;
  range.after(bar);
  const state={picker,readModels,series:null,brief:'',paint:()=>{}};
  if (!settings.enabled) return state;
  bar.innerHTML=`<div class="compare-controls">
    ${metricPicker(comparisonFields,'主图对比指标','多模型')}
    <button type="button" data-lines>分线</button>
    <button type="button" data-exit>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>退出对比
    </button></div>
    <div class="compare-legend"></div><div class="compare-status" role="status"></div>`;
  const lineBtn=bar.querySelector('[data-lines]');
  const info=bar.querySelector('.compare-status');
  const legend=bar.querySelector('.compare-legend');
  let result;
  function paint() {
    lineBtn.setAttribute('aria-pressed',String(settings.lines));
    lineBtn.hidden=settings.metric==='precipitation';
    if(!result) return;
    const s=comparisonSeries(forecast.hourly,forecast.current.time,result.hourly,{...settings,source});
    const bars=s.metric==='precipitation';
    const usable=s.stats.some(Boolean);
    state.series=usable?s:null;
    state.brief=usable?comparisonBrief(s,forecast.hourly.time,now):'';
    layer.hidden=usable;
    const key=(color,name,type='')=>`<span><i class="${type}" style="--ink:${color}"></i>${name}</span>`;
    legend.hidden=!usable;
    legend.innerHTML=`<b>${comparisonUnit(s.metric)}</b>`+key('#ffbd7c',forecastNames[source],bars?'block':'dash')+
      (!bars&&settings.mean?key('#67f7e5','均值'):'')+(!bars&&settings.band?key('#54ead9','分歧带','block'):'')+
      (bars||settings.lines?s.members.filter(m=>m.id!==source).map(m=>key(m.color,m.name,bars?'block':'')).join(''):'')+
      '<span>下方亮条为降雨时段</span>';
    info.textContent=!usable?'有效预报不足两项，暂时显示常规趋势。':
      result.qweather_unavailable?'和风天气暂不可用，统计仅含可用预报。':'';
    if (result.qweather_unavailable) info.insertAdjacentHTML('beforeend',' <button type="button" data-retry>重试</button>');
  }
  function update() {
    saveForecastOptions(settings);
    form.elements.lines.defaultChecked=settings.lines;
    form.elements.mean.defaultChecked=settings.mean;
    paint();
    onChange();
  }
  state.paint=paint;
  bindMetricPicker(bar,settings.metric,value=>{settings.metric=value;update()});
  lineBtn.onclick=()=>{
    settings.lines=!settings.lines;
    if (!settings.lines&&!settings.band) settings.mean=true;
    update();
  };
  bar.querySelector('[data-exit]').onclick=()=>{
    saveForecastOptions({...settings,enabled:false});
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
  start();
  return state;
}
