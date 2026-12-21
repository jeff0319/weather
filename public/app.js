const $ = id => document.getElementById(id);
let viewMode = matchMedia('(max-width: 600px)').matches ? 'overview' : 'detail';
try { const savedView = localStorage.getItem('weather-view'); if (['overview','detail'].includes(savedView)) viewMode = savedView; } catch {}
const hourWidth = () => viewMode === 'overview' ? 6.25 : 15;
let windUnit = 'm/s';
try { windUnit = localStorage.getItem('weather-wind-unit') === 'km/h' ? 'km/h' : 'm/s'; } catch {}
const windFactor = () => windUnit === 'km/h' ? 3.6 : 1;
let detailOpen=false;
let data, selected = 0, selectedHour = null, requestId = 0, searchId = 0;
let place = {name:'南京', admin1:'江苏', country:'中国', latitude:32.06167, longitude:118.77778};
try { const saved = JSON.parse(localStorage.getItem('weather-place')); if(saved && Number.isFinite(saved.latitude) && Number.isFinite(saved.longitude)) place=saved; } catch {}
if(place.name==='我的位置'&&!place.autoLocated){place.autoLocated=true;place.admin1='';}
const num = (v, digits=0) => Number.isFinite(v) ? v.toFixed(digits) : '—';
const weather = code => !Number.isFinite(code)?['—','暂无数据']:code===0?['☀️','晴']:code<=2?['🌤️','晴间多云']:code===3?['☁️','阴']:code<=48?['🌫️','雾']:code<=57?['🌦️','毛毛雨']:code<=67?['🌧️','雨']:code<=77?['🌨️','雪']:code<=82?['🌧️','阵雨']:code<=86?['🌨️','阵雪']:['⛈️','雷暴'];
const dateObj = day => new Date(`${day}T12:00:00`);
const todayIndex = () => Math.max(0,data.daily.time.indexOf(data.current.time.slice(0,10)));
const dateLabel = (day,i) => {const diff=i-todayIndex();return diff===0?'今天':diff===1?'明天':diff===-1?'昨天':diff===-2?'前天':dateObj(day).toLocaleDateString('zh-CN',{weekday:'long'});};
function dayClass(day){const today=data.current.time.slice(0,10);const index=data.daily.time.indexOf(day);return `${day<today?'past-day':day===today?'today-day':'future-day'} ${index%2?'alternate-day':''}`;}
function currentHourPosition(times,time){const hour=time.slice(0,13);const index=times.findIndex(t=>t.slice(0,13)===hour);return index<0?null:index+Number(time.slice(14,16))/60;}
function scrollToNow(){const position=currentHourPosition(data.hourly.time,data.current.time);if(position===null)return;const scroll=$('chart-scroll');const anchor=L+Math.max(0,scroll.clientWidth-L)*.2;scroll.scrollLeft=Math.max(0,L+(position+.5)*hourWidth()-anchor);}

const iconStat = (icon,label,value) => `<span class="icon-stat" title="${label}" aria-label="${label} ${value}"><i aria-hidden="true">${icon}</i><b>${value}</b></span>`;

function aqiLabel(value){if(!Number.isFinite(value))return '暂无数据';return value<=50?'优':value<=100?'良':value<=150?'轻度污染':value<=200?'中度污染':value<=300?'重度污染':'严重污染';}
const statusTimers=new Map();
function status(message,error=false,target='status'){
  clearTimeout(statusTimers.get(target));
  const notice=$(target);
  notice.textContent=message;
  notice.classList.toggle('error',error);
  if(error&&message)statusTimers.set(target,setTimeout(()=>status('',false,target),3000));
}
async function api(url){const response=await fetch(url,{signal:AbortSignal.timeout(25000)});const body=await response.json();if(!response.ok)throw Error(body.error || '请求失败');return body;}
function mergeAir(weatherData,air){
  const timeline=new Map((air?.hourly?.time||[]).map((time,i)=>[time,i]));
  for(const key of ['cn_aqi','pm10','pm2_5'])weatherData.hourly[key]=weatherData.hourly.time.map(time=>{
    const i=timeline.get(time);
    return i===undefined?null:air.hourly[key]?.[i]??null;
  });
  weatherData.air=air;
}
function airQuery(location,timezone){
  const params=new URLSearchParams({lat:location.latitude,lon:location.longitude});
  if(location.country)params.set('country',location.country);
  if(location.adcode)params.set('adcode',location.adcode);
  if(location.name && location.name!=='我的位置')params.set('city',location.name);
  if(timezone)params.set('timezone',timezone);
  return params.toString();
}
async function load(next=place){
  const id=++requestId;
  status('正在获取天气…');
  $('refresh').disabled=true;
  try{
    const coord=`lat=${next.latitude}&lon=${next.longitude}`;
    const [forecast,address]=await Promise.allSettled([
      api(`/api/weather?${coord}`),
      next.autoLocated&&next.addressProvider!=='amap'?api(`/api/reverse?${coord}`):Promise.resolve(null)
    ]);
    if(id!==requestId)return;
    if(forecast.status==='rejected')throw forecast.reason;
    const result=forecast.value;
    if(!result.hourly?.time?.length||!result.daily?.time?.length)throw Error('天气数据不完整，请重试');
    place=address.status==='fulfilled'&&address.value?{...next,...address.value,addressResolved:true}:next;
    try{localStorage.setItem('weather-place',JSON.stringify(place));}catch{}
    const notices=[];
    if(address.status==='rejected')notices.push(address.reason?.message||'地址解析暂不可用，已保留定位坐标');
    status(notices.join(' · '),notices.length>0);
    // Show weather immediately. A slow observation must not block the chart or replace a newer location.
    data=result;
    mergeAir(data,null);
    selected=0;selectedHour=null;
    render();
    $('weather').hidden=false;
    scrollToNow();
    $('updated').textContent=`更新于 ${new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}`;
    const air=await api('/api/air?'+airQuery(place,data.timezone)).catch(()=>null);
    if(id!==requestId)return;
    mergeAir(data,air);
    renderAir();
    if(!$('weather-details').hidden)renderDay();
    if(!air)status(['空气质量暂时不可用',...notices].join(' · '),true);
  }catch(e){if(id===requestId)status(`${e.message}。可点击刷新重试。`,true);}
  finally{if(id===requestId)$('refresh').disabled=false;}
}
$('search').addEventListener('submit',async e=>{e.preventDefault();const q=$('city-input').value.trim();if(q.length<2)return;const id=++searchId;const button=e.submitter||$('search').querySelector('button');button.disabled=true;status('正在搜索城市…');$('results').replaceChildren();try{const result=await api(`/api/search?name=${encodeURIComponent(q)}`);if(id!==searchId)return;if(!result.results?.length){status('没有找到地点，请尝试省、市或区县的完整名称。');return;}status('请选择城市');for(const item of result.results){const b=document.createElement('button');b.type='button';b.textContent=item.label||[item.name,item.admin1,item.country].filter(Boolean).join(' · ');b.onclick=()=>{$('results').replaceChildren();$('city-input').value='';closeLocationSearch();load(item);};$('results').append(b);}}catch(e){status(e.message,true);}finally{button.disabled=false;}});
function closeLocationSearch() {
  if ($('search').hidden) return;
  searchId++;
  $('search').hidden = true;
  $('toggle-search').setAttribute('aria-expanded','false');
  $('results').replaceChildren();
}
$('toggle-search').onclick = () => {
  if (!$('search').hidden) return closeLocationSearch();
  $('search').hidden = false;
  $('toggle-search').setAttribute('aria-expanded','true');
  $('city-input').focus();
};
document.addEventListener('click',e=>{if(!e.target.closest('.toolbar'))closeLocationSearch();});
$('search').addEventListener('keydown',e=>{
  if(e.key==='Escape'){closeLocationSearch();$('toggle-search').focus();}
});
$('refresh').onclick=()=>load();
const floatingActions = document.querySelector('.floating-weather-actions');
let scrollRest;
function fadeActions() {
  floatingActions.classList.add('is-scrolling');
  clearTimeout(scrollRest);
  scrollRest = setTimeout(()=>floatingActions.classList.remove('is-scrolling'),420);
}
document.addEventListener('scroll',e=>{
  if (e.target === document || e.target.matches?.('.hourly-timeline-rows,.composite-scroll')) fadeActions();
},{capture:true,passive:true});
$('locate').onclick=()=>{
  const button=$('locate');
  const locateStatus=(message,error)=>status(message,error,'locate-status');
  if(!navigator.geolocation)return locateStatus('无法定位',true);
  locateStatus('定位中…');
  button.disabled=true;
  navigator.geolocation.getCurrentPosition(p=>{
    button.disabled=false;
    locateStatus('');
    load({name:'我的位置',autoLocated:true,latitude:p.coords.latitude,longitude:p.coords.longitude});
  },()=>{
    button.disabled=false;
    locateStatus('定位失败',true);
  },{timeout:12000,maximumAge:300000});
};
function weatherGlyph(code, day, id) {
  if (!Number.isFinite(code)) return '';
  const clear = code === 0;
  const snow = (code >= 71 && code <= 77) || code === 85 || code === 86;
  const storm = code >= 95;
  const fog = code === 45 || code === 48;
  const light = day
    ? `<circle cx="24" cy="23" r="13" fill="url(#${id}-sun)"/>
       <circle cx="24" cy="23" r="18" stroke="#ffda79" stroke-width="4" stroke-dasharray="2 12.14" fill="none"/>`
    : '<path d="M30 6a17 17 0 1 0 10 29A20 20 0 0 1 30 6" fill="#fff0bf"/>';
  let drops = '';
  if (storm) drops = '<path d="M24 30h9l-7 8h5L18 48l4-9h-5Z" fill="#ffcf56"/>';
  else if (fog) drops = '<path d="M7 38h25m-17 5h25" stroke="#cfdeed" stroke-width="3"/>';
  else if (snow) drops = [14,25,36].map(x => `<path transform="translate(${x} 40)" d="M0-4v8M-3.5-2l7 4m-7 0 7-4" stroke="white" stroke-width="1.8"/>`).join('');
  else if (code >= 51) drops = '<path d="M15 37l-3 6m13-6-4 9m14-9-3 6" stroke="#64dafa" stroke-width="3.4"/>';
  return `<svg viewBox="0 0 48 48" aria-hidden="true" stroke-linecap="round">
    <defs>
      <linearGradient id="${id}-sun" x2="0" y2="1"><stop stop-color="#fff08b"/><stop offset="1" stop-color="#ffad30"/></linearGradient>
      <linearGradient id="${id}-cloud" x2=".3" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#bcd4e8"/></linearGradient>
    </defs>
    ${clear ? light : code <= 2 || code === 80 ? `<g transform="translate(16 -1) scale(.68)">${light}</g>` : ''}
    ${clear ? '' : `<path transform="translate(0 ${drops ? 0 : 5})" d="M12 34a10 10 0 0 1-1-20 13 13 0 0 1 25 2 9 9 0 0 1 0 18Z" fill="url(#${id}-cloud)"/>`}
    <g class="weather-drops">${drops}</g>
  </svg>`;
}

function renderAir(){
  const air=data.air;
  const measured=air?.source==='cnemc';
  if(!air)return;
  const {cn_aqi:aqi,pm2_5:pm,time}=air.current||{};
  const stats=$('today-stats');
  const particle=stats.querySelector('[data-metric="PM2.5"]');
  const amount=particle.querySelector('strong');
  amount.replaceChildren(num(pm,measured?0:1),amount.querySelector('small'));
  const row=stats.querySelector('.stat-aqi');
  row.querySelector('strong').textContent=num(aqi);
  if(Number.isFinite(aqi)){
    const grade=document.createElement('span');
    grade.textContent=aqiLabel(aqi);
    const colors=['#a2f4c7','#ffe085','#ffae75','#ff8986','#e6abff','#ff9cb5'];
    grade.style.color=colors[[50,100,150,200,300,Infinity].findIndex(limit=>aqi<=limit)];
    row.append(grade);
  }
  const source=$('air-source');
  source.textContent=measured?'中国环境监测总站':'CAMS';
  source.href=measured?'https://air.cnemc.cn:18007/':'https://atmosphere.copernicus.eu/';
  $('air-credit').hidden=false;
  const detail=measured?`${air.city} · ${time.replace('T',' ')}`:'模型估算';
  $('air-detail').textContent='（'+detail+'）';
  particle.title=row.title=source.textContent+' · '+detail;
  const note=document.createElement('small');
  note.className='air-note';
  note.textContent=measured?`${time.slice(11,16)} · ${air.city}`:'估算';
  row.append(note);
}

function render(){const c=data.current,d=data.daily;const today=todayIndex();
updateSky(c,place,data);
const low=d.temperature_2m_min?.[today],high=d.temperature_2m_max?.[today];const hasRange=Number.isFinite(low)&&Number.isFinite(high);$('today-range').hidden=!hasRange;const dailyCondition=d.weather_code?.[today];$('today-icon').innerHTML=weatherGlyph(dailyCondition,true,'daily');$('today-condition').textContent=Number.isFinite(dailyCondition)?`今日 ${weather(dailyCondition)[1]}`:'今日';$('today-range-value').textContent=hasRange?`${num(low)}–${num(high)}°C`:'';const nextHour=data.hourly.time.findIndex(time=>time>c.time);const currentRain=Number.isFinite(c.rain)&&Number.isFinite(c.showers)?c.rain+c.showers:null;const [,label]=weather(c.weather_code);$('city').textContent=place.name;if(place.autoLocated){const marker=document.createElement('span');marker.className='location-marker';marker.innerHTML='<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.7 3.3a1 1 0 0 1 .2 1.1l-7 16a1 1 0 0 1-1.9-.2l-1.4-6.8-6.8-1.4a1 1 0 0 1-.2-1.9l16-7a1 1 0 0 1 1.1.2Z"/></svg>';marker.title='自动定位';marker.setAttribute('aria-label','自动定位');$('city').prepend(marker);}$('address-detail').textContent=[place.district,place.street].filter(Boolean).join(' · ');$('coordinates').hidden=!place.autoLocated;$('coordinates').textContent=place.autoLocated?`${Math.abs(place.latitude).toFixed(4)}°${place.latitude<0?'S':'N'}  ${Math.abs(place.longitude).toFixed(4)}°${place.longitude<0?'W':'E'}`:'';$('region').textContent=[place.admin1,place.country].filter(Boolean).join(' · ');$('local-time').dateTime=c.time;$('local-time').textContent=c.time.slice(5,16).replace('-','/').replace('T',' ');$('temperature').textContent=`${num(c.temperature_2m)}°`;$('condition').textContent=label;$('feels').innerHTML = `<span>体感 ${num(c.apparent_temperature)}°</span><span>风速 ${num(c.wind_speed_10m*windFactor(),1)} ${windUnit}</span>`;const hour=Math.max(0,(nextHour<0?data.hourly.time.length:nextHour)-1);const pressure=c.pressure_msl??data.hourly.pressure_msl?.[hour];
const probability=data.hourly.precipitation_probability?.[nextHour];
const precipitation = [['降水',Number.isFinite(probability)?`${num(probability)}%`:'—']];
if (currentRain > 0) precipitation.push(['雨',`${num(currentRain,currentRain < .05 ? 2 : 1)} mm`]);
if (c.snowfall > 0) precipitation.push(['雪',`${num(c.snowfall,c.snowfall < .05 ? 2 : 1)} cm`]);
const stats = $('today-stats');
stats.replaceChildren();
function reading(label,value) {
  const row = document.createElement('div');
  row.className = 'stat';
  row.dataset.metric = label;
  const name = document.createElement('span'), amount = document.createElement('strong');
  name.textContent = label;
  const unit = value.match(/ (hPa|µg\/m³|mm|cm)$/);
  amount.textContent = unit ? value.slice(0,-unit[0].length) : value;
  if (unit) {
    const suffix = document.createElement('small');
    suffix.textContent = ' '+unit[1];
    amount.append(suffix);
  }
  row.append(name,amount);
  return row;
}
for (const [label,value] of [
  ['气压',Number.isFinite(pressure)?`${num(pressure)} hPa`:'—'],
  ['PM2.5','— µg/m³'],
  ['UV',num(data.hourly.uv_index?.[hour],1)],
  ['湿度',`${num(c.relative_humidity_2m)}%`],
  ['云量',`${num(c.cloud_cover)}%`],
]) stats.append(reading(label,value));
const precipitationRow = document.createElement('div');
precipitationRow.className = 'stat-precipitation';
precipitationRow.title = '本小时降水概率与当前雨雪量';
for (const [label,value] of precipitation) {
  const cell = reading(label,value);
  cell.style.gridColumn = String(['降水','雨','雪'].indexOf(label)+1);
  precipitationRow.append(cell);
}
stats.append(precipitationRow);
const airQuality=reading('AQI','—');
airQuality.classList.add('stat-aqi');
stats.append(airQuality);
$('air-credit').hidden=true;
if(data.air)renderAir();
$('days').replaceChildren();d.time.forEach((day,i)=>{const b=document.createElement('button');b.className='day';b.setAttribute('aria-pressed',String(i===selected));b.innerHTML=`<span>${dateLabel(day,i)}</span><span class="date">${day.slice(5).replace('-',' / ')}</span><span class="icon">${weather(d.weather_code[i])[0]}</span><span class="range">${num(d.temperature_2m_max[i])}° <small>${num(d.temperature_2m_min[i])}°</small></span><span class="rain">降水 ${num(d.precipitation_probability_max[i])}%</span>`;b.onclick=()=>{selected=i;selectedHour=null;renderDay();b.scrollIntoView({behavior:'smooth',block:'nearest',inline:'nearest'});};$('days').append(b);});renderDay();$('weather').hidden=false;renderComposite(data,place);}
let W=1000;
const L=44,R=48,TOP=16,BOTTOM=130;
let indices=[];
function renderDay(){if($('weather-details').hidden)return;const d=data.daily;
indices=data.hourly.time.map((_,i)=>i);W=L+R+indices.length*hourWidth();
$('selected-date').textContent='小时天气 · 过去与未来';const offset=(data.utc_offset_seconds||0)/3600;const offsetHours=Math.floor(Math.abs(offset)),offsetMinutes=Math.round((Math.abs(offset)-offsetHours)*60);$('timezone').textContent=`${place.name} · 当地时间 ${data.current.time.slice(11,16)} · UTC${offset<0?'-':'+'}${offsetHours}${offsetMinutes?':'+String(offsetMinutes).padStart(2,'0'):''}`;$('timezone').title=data.timezone;

$('charts').classList.toggle('overview',viewMode==='overview');
$('view-overview').setAttribute('aria-pressed',String(viewMode==='overview'));
$('view-detail').setAttribute('aria-pressed',String(viewMode==='detail'));
$('unit-ms').setAttribute('aria-pressed',String(windUnit==='m/s'));
$('unit-kmh').setAttribute('aria-pressed',String(windUnit==='km/h'));
const headers=d.time.map((day,i)=>{const count=indices.filter(j=>data.hourly.time[j].startsWith(day)).length;return `<div class="timeline-day ${dayClass(day)}" style="width:${count*hourWidth()}px"><strong>${dateLabel(day,i)} <span>${day.slice(5).replace('-',' / ')}</span></strong><div>${weather(d.weather_code[i])[0]} <b>${num(d.temperature_2m_max[i])}°</b> <span>${num(d.temperature_2m_min[i])}°</span><small>降水 ${num(d.precipitation_probability_max[i])}% · ${num(d.precipitation_sum[i],1)} mm</small></div></div>`;}).join('');
data.hourly.liquid_rain = data.hourly.time.map((_, i) => compositeRain(data.hourly, i));
const vals=key=>indices.map(i=>data.hourly[key]?.[i]);const temp=[...vals('temperature_2m'),...vals('apparent_temperature')].filter(Number.isFinite);let min=Math.floor(Math.min(...temp)-1),max=Math.ceil(Math.max(...temp)+1);
$('charts').style.width=`${W}px`;
$('charts').innerHTML=`<div class="timeline-days" style="padding-left:${L}px;padding-right:${R}px">${headers}</div>`+chart('气温与体感',[{key:'temperature_2m',name:'气温',color:'#f6db75'},{key:'apparent_temperature',name:'体感',color:'#70ebf3',dash:true}],min,max,'°C')+chart('降雨与降水概率',[{key:'liquid_rain',name:'降雨 · mm',color:'#26c9f5',bar:true},{key:'precipitation_probability',name:'概率 · %',color:'#b7a9f1',right:true}],0,barMax(vals('liquid_rain'),0.1),'mm')+chart('降雪',[{key:'snowfall',name:'降雪 · cm',color:'#f5f9ff',bar:true}],0,barMax(vals('snowfall'),0.1),'cm')+chart('日照与云量',[{key:'sunshine_duration',name:'日照 · 分钟/小时',color:'#f6ce7d',bar:true,convert:v=>v/60},{key:'cloud_cover',name:'云量 · %',color:'#a1b4cb',right:true}],0,barMax(vals('sunshine_duration').map(v=>Number.isFinite(v)?v/60:null),1),'min')+chart('风速与阵风',[{key:'wind_speed_10m',name:'风速',color:'#ff7773',bar:true,convert:v=>v*windFactor()},{key:'wind_gusts_10m',name:'阵风',color:'#ffb4aa',dash:true,convert:v=>v*windFactor()}],0,barMax(vals('wind_gusts_10m').map(v=>Number.isFinite(v)?v*windFactor():null),0.5),windUnit)+chart('海平面气压',[{key:'pressure_msl',name:'气压',color:'#e8a8d4'}],...bounds(vals('pressure_msl'),0.5,1000,1030),'hPa')+chart('相对湿度',[{key:'relative_humidity_2m',name:'相对湿度',color:'#75c9ed'}],...bounds(vals('relative_humidity_2m'),1,0,100,0,100),'%')+chart(data.air?.source==='cnemc'?'空气质量 · CN AQI（实测）':'空气质量 · CN AQI（估算）',[{key:'cn_aqi',name:'CN AQI',color:'#d4c786'}],...bounds(vals('cn_aqi'),2,0,100,0),'AQI')+chart('颗粒物 · PM',[{key:'pm2_5',name:'PM2.5',color:'#f3b596'},{key:'pm10',name:'PM10',color:'#92cbe8',dash:true}],...bounds([...vals('pm2_5'),...vals('pm10')],1,0,50,0),'µg/m³');
$('charts').querySelectorAll('.plot-svg').forEach(bindChartGestures);closeDetail();}

function x(i){return L+(i+.5)*hourWidth();}
function isAccumulated(key){return ['precipitation','liquid_rain','snowfall','sunshine_duration'].includes(key);}
function barGeometry(i,key){const step=hourWidth();return {left:x(i)-step*.3,width:step*.6};}
function hourAtPosition(px,key,count){const offset=(px-L)/hourWidth();return Math.max(0,Math.min(count-1,Math.floor(offset)));}
function precedingHour(time){const end=new Date(time+'Z');const start=new Date(end.getTime()-3600000).toISOString().slice(0,16);return start.slice(0,10)===time.slice(0,10)?`${start.slice(11,16)}–${time.slice(11,16)}`:`${start.slice(5).replace('T',' ')}–${time.slice(5).replace('T',' ')}`;}

function bounds(values,padding,fallbackMin,fallbackMax,limitMin=-Infinity,limitMax=Infinity){const valid=values.filter(Number.isFinite);if(!valid.length)return [fallbackMin,fallbackMax];return [Math.max(limitMin,Math.floor(Math.min(...valid)-padding)),Math.min(limitMax,Math.ceil(Math.max(...valid)+padding))];}
function barMax(values,floor){const valid=values.filter(Number.isFinite);return Math.max(floor,valid.length?Math.ceil(Math.max(...valid)*1.05*10)/10:floor);}

function dayStats(key){const d=data.daily,h=data.hourly;return `<div class="daily-stats" style="padding-left:${L}px;padding-right:${R}px">`+d.time.map((day,i)=>{const hours=indices.filter(j=>h.time[j].startsWith(day));const size=hours.length*hourWidth();const range=k=>{const v=hours.map(j=>h[k]?.[j]).filter(Number.isFinite);return v.length?`${num(Math.min(...v))}–${num(Math.max(...v))}`:'—';};let content='';
if(key==='temperature_2m'){const feels=hours.map(j=>h.apparent_temperature[j]).filter(Number.isFinite);content=`<span>气温 <b>${num(d.temperature_2m_min[i],1)}°–${num(d.temperature_2m_max[i],1)}°</b></span><span>体感 <b>${num(feels.length?Math.min(...feels):null,1)}°–${num(feels.length?Math.max(...feels):null,1)}°</b></span>`;}
if(key==='snowfall' || key==='liquid_rain'){
  const values=hours.map(j=>h[key]?.[j]);
  const sum=values.length && values.every(Number.isFinite) ? values.reduce((a,b)=>a+b,0) : null;
  content=`<span>${key==='snowfall'?'降雪':'降雨'} <b>${num(sum,1)} ${key==='snowfall'?'cm':'mm'}</b></span>`;
}
if(key==='precipitation') content=`<div class="rain-pair"><b class="rain-total" title="总降水量">${num(d.precipitation_sum[i],1)} mm</b><b class="rain-probability" title="最高降水概率">${num(d.precipitation_probability_max[i])}%</b></div>`;
if(key==='sunshine_duration') content=iconStat(sunIcon('full'),'日照时长',`${num(d.sunshine_duration?.[i]/3600,1)} h`)+iconStat(sunIcon('rise'),'日出',d.sunrise[i]?.slice(11,16)||'—')+iconStat(sunIcon('set'),'日落',d.sunset[i]?.slice(11,16)||'—')+iconStat('<span class="uv-label">UV</span>','最高紫外线指数',num(d.uv_index_max?.[i],1));
if(key==='wind_speed_10m'){const v=hours.map(j=>h.wind_speed_10m[j]).filter(Number.isFinite);const mean=v.length?v.reduce((a,b)=>a+b,0)/v.length:null;const dir=d.wind_direction_10m_dominant?.[i];const compass=Number.isFinite(dir)?['北','东北','东','东南','南','西南','西','西北'][Math.round(dir/45)%8]:'—';content=iconStat(Number.isFinite(dir)?`<span class="wind-arrow" style="transform:rotate(${dir+180}deg)">↑</span>`:'⌁','主导风向（箭头指向风吹去的方向）',compass)+`<span class="wind-stat">平均 <b>${num(Number.isFinite(mean)?mean*windFactor():null,1)} ${windUnit}</b></span><span class="wind-stat">最高 <b>${num(v.length?Math.max(...v)*windFactor():null,1)} ${windUnit}</b></span>`;}
if(key==='pressure_msl') content=`<span><b>${range(key)} hPa</b></span>`;
if(key==='relative_humidity_2m') content=`<span><b>${range(key)}%</b></span>`;
if(key==='cn_aqi') content=`<span>CN AQI <b>${range(key)}</b></span>`;
if(key==='pm2_5') content=`<span>PM2.5 <b>${range('pm2_5')}</b></span><span>PM10 <b>${range('pm10')} µg/m³</b></span>`;
return `<div class="daily-stat ${dayClass(day)}" style="width:${size}px"><div class="stat-date">${dateLabel(day,i)} · ${day.slice(5).replace('-','/')}</div>${content}</div>`;}).join('')+'</div>';}
function chart(title,series,min,max,unit){const isTemp=series[0].key==='temperature_2m';const BOTTOM=isTemp?176:130;const svgHeight=BOTTOM+35;const rightSeries=series.find(q=>q.right);const rightBounds=rightSeries?bounds(indices.map(i=>data.hourly[rightSeries.key]?.[i]),1,0,100,0,100):[0,100];const y=(v,right)=>BOTTOM-(v-(right?rightBounds[0]:min))/(right?rightBounds[1]-rightBounds[0]:max-min)*(BOTTOM-TOP);let s=`<svg class="plot-svg" viewBox="0 0 ${W} ${svgHeight}" style="height:${svgHeight}px" role="img" aria-label="${title}，点击查看逐小时数值">`;
data.daily.time.forEach(day=>{const first=indices.findIndex(i=>data.hourly.time[i].startsWith(day));const count=indices.filter(i=>data.hourly.time[i].startsWith(day)).length;if(first>=0)s+=`<rect class="day-band ${dayClass(day)}" x="${x(first)-hourWidth()/2}" y="0" width="${count*hourWidth()}" height="${svgHeight}"/>`;});
indices.forEach((idx,i)=>{if(!data.hourly.is_day[idx])s+=`<rect x="${x(i)-hourWidth()/2}" y="${TOP}" width="${hourWidth()}" height="${BOTTOM-TOP}" fill="#081421" opacity=".4"/>`;});
for(let i=0;i<3;i++){const v=min+(max-min)*i/2,yy=y(v);s+=`<line x1="${L}" x2="${W-R}" y1="${yy}" y2="${yy}" stroke="#314158" stroke-dasharray="3 5"/>`;if(series.some(q=>q.right))s+=`<text x="${W-R+10}" y="${yy+4}">${num(rightBounds[0]+(rightBounds[1]-rightBounds[0])*i/2)}%</text>`;}
if(isTemp && min<=0 && max>=0)s+=`<line class="zero-line" x1="${L}" x2="${W-R}" y1="${y(0)}" y2="${y(0)}" stroke="#ffffff" stroke-width=".8" stroke-opacity=".6" stroke-dasharray="3 5"/>`;

indices.forEach((idx,i)=>{if(i===0||data.hourly.time[idx].slice(0,10)!==data.hourly.time[indices[i-1]].slice(0,10)){const xx=x(i)-hourWidth()/2;s+=`<line x1="${xx}" x2="${xx}" y1="0" y2="${svgHeight}" stroke="#69829a" stroke-width="1.5" opacity=".7"/>`;}});

indices.forEach((idx,i)=>{if(Number(data.hourly.time[idx].slice(11,13))%6===0)s+=`<text x="${x(i)}" y="${BOTTOM+23}" text-anchor="middle">${viewMode==='overview'?data.hourly.time[idx].slice(11,13):data.hourly.time[idx].slice(11,16)}</text>`;});
for(const q of series){let path='',open=false;indices.forEach((idx,i)=>{let v=data.hourly[q.key]?.[idx];if(!Number.isFinite(v)){open=false;return;}if(q.convert)v=q.convert(v);const yy=y(v,q.right);if(q.bar){const bar=barGeometry(i,q.key);s+=`<rect class="${isAccumulated(q.key)?'interval-bar':'value-bar'}" x="${bar.left}" y="${yy}" width="${bar.width}" height="${Math.max(0,BOTTOM-yy)}" rx="${Math.min(3,bar.width/2)}" fill="${q.color}" opacity=".75"/>`;}else{path+=`${open?'L':'M'}${x(i)},${yy} `;open=true;}});if(!q.bar)s+=`<path d="${path}" stroke="${q.color}" fill="none" stroke-width="2.5" ${q.dash?'stroke-dasharray="6 5"':''}/>`;}
const nowPosition=currentHourPosition(data.hourly.time,data.current.time);if(nowPosition!==null){const nowX=L+(nowPosition+.5)*hourWidth();s+=`<line class="now-line" x1="${nowX}" x2="${nowX}" y1="12" y2="${BOTTOM+3}" stroke="#a7ead6" stroke-width="1.5" stroke-dasharray="3 4"/><rect x="${nowX-33}" y="0" width="66" height="16" rx="4" fill="#24443d"/><text x="${nowX}" y="11" text-anchor="middle" style="fill:#b9f3de;font-size:10px">现在 ${data.current.time.slice(11,16)}</text>`;}
s+=`<line class="cursor" y1="12" y2="${BOTTOM+3}" stroke="#edf8ff" stroke-dasharray="3 3" visibility="hidden"/></svg>`;return `<div class="chart-row" data-metric="${series[0].key}"><div class="chart-heading"><h3>${title}</h3>${series.map(q=>`<span class="legend"><i style="background:${q.color}"></i>${q.name}</span>`).join('')}</div><div class="plot-wrap">${fixedAxis(min,max,unit,BOTTOM,svgHeight)}${s}</div>${hourStrip(series[0].key)}${dayStats(series[0].key)}</div>`;}
function sunIcon(part){const top=part!=='set',bottom=part!=='rise';return `<svg class="small-sun" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${top?'<path d="M5 10a5 5 0 0 1 10 0M10 1v2M3.6 3.6 5 5M1 10h2M15 5l1.4-1.4M17 10h2"/>':''}${bottom?'<path d="M5 10a5 5 0 0 0 10 0M10 17v2M3.6 16.4 5 15M1 10h2M15 15l1.4 1.4M17 10h2"/>':''}${part!=='full'?'<path d="M2 10h16"/>':''}</svg>`;}
function hourStrip(key){if(viewMode!=='detail')return '';const h=data.hourly;let content='';for(let j=0;j<indices.length;j+=3){const i=indices[j],time=h.time[i].slice(11,16);let values='';if(key==='temperature_2m')values=`<span title="${weather(h.weather_code[i])[1]}">${weather(h.weather_code[i])[0]}</span><b>${num(h.temperature_2m[i])}°</b><small>${num(h.apparent_temperature[i])}°</small>`;
if(key==='snowfall') values=`<b>${num(h.snowfall?.[i],1)} cm</b>`;
if(key==='liquid_rain') values=`<b style="color:#26c9f5">${num(h.liquid_rain?.[i],1)} mm</b><small>${num(h.precipitation_probability?.[i])}%</small>`;
if(key==='precipitation')values=`<b style="color:#78b9fb">${num(h.precipitation[i],1)}</b><small style="color:#b6a6f8">${num(h.precipitation_probability[i])}%</small>`;
if(key==='sunshine_duration')values=`<b style="color:#f6ce7d">${num(h.sunshine_duration[i]/60)}m</b><small>☁ ${num(h.cloud_cover[i])}%</small>`;
if(key==='wind_speed_10m'){const dir=h.wind_direction_10m?.[i];values=`<span title="风吹去的方向" class="wind-arrow" style="transform:rotate(${Number.isFinite(dir)?dir+180:0}deg)">${Number.isFinite(dir)?'↑':'—'}</span><b>${num(h.wind_speed_10m[i]*windFactor(),1)}</b><small>${num(h.wind_gusts_10m[i]*windFactor(),1)}</small>`;}
if(key==='pressure_msl')values=`<b>${num(h.pressure_msl?.[i])}</b>`;
if(key==='cn_aqi')values=`<b>${num(h.cn_aqi?.[i])}</b>`;
if(key==='pm2_5')values=`<b>${num(h.pm2_5?.[i],1)}</b><small>${num(h.pm10?.[i],1)}</small>`;
if(key==='relative_humidity_2m')values=`<b>${num(h.relative_humidity_2m?.[i])}%</b>`;
content+=`<div class="hour-cell ${dayClass(h.time[i].slice(0,10))}" style="width:${Math.min(3,indices.length-j)*hourWidth()}px"><time>${time}</time>${values}</div>`;}
const labels={temperature_2m:'天气 / 气温 / 体感',precipitation:'前一小时降水 mm / 概率',liquid_rain:'前一小时降雨 mm / 降水概率',snowfall:'前一小时降雪 cm',sunshine_duration:'前一小时日照分钟 / 此刻云量',wind_speed_10m:`风向 / 风速 / 阵风 · ${windUnit}`,pressure_msl:'气压 · hPa',relative_humidity_2m:'相对湿度',cn_aqi:'CN AQI',pm2_5:'PM2.5 / PM10 · µg/m³'};
return `<div class="strip-label">每 3 小时 · ${labels[key]}</div><div class="hour-strip" style="padding-left:${L}px;padding-right:${R}px">${content}</div>`;}
function fixedAxis(min,max,unit,bottom,height){let html=`<div class="fixed-axis" style="height:${height}px;margin-bottom:-${height}px" aria-label="纵轴 ${unit}"><span class="axis-unit">${unit}</span>`;for(let i=0;i<3;i++){const v=min+(max-min)*i/2;html+=`<span class="axis-tick" style="top:${bottom-i*(bottom-TOP)/2}px">${num(v,v%1?1:0)}</span>`;}return html+'</div>';}
function bindChartGestures(svg){let touchGesture=null,suppressClick=false;
// Touch events keep the original touch target through a drag. Cancel only horizontal
// inspection moves; leave vertical gestures and closed-detail panning to the browser.
svg.addEventListener('touchstart',e=>{if(e.touches.length!==1){touchGesture=null;suppressClick=true;return;}const t=e.touches[0];touchGesture={id:t.identifier,x:t.clientX,y:t.clientY,axis:null};suppressClick=false;},{passive:true});
svg.addEventListener('touchmove',e=>{if(!touchGesture||e.touches.length!==1)return;const t=Array.from(e.touches).find(t=>t.identifier===touchGesture.id);if(!t)return;const dx=t.clientX-touchGesture.x,dy=t.clientY-touchGesture.y;if(!touchGesture.axis&&Math.max(Math.abs(dx),Math.abs(dy))>4){touchGesture.axis=Math.abs(dx)>Math.abs(dy)?'x':'y';suppressClick=true;}if(detailOpen&&touchGesture.axis==='x'){if(e.cancelable)e.preventDefault();trackHour(svg,t);}},{passive:false});
svg.addEventListener('touchend',()=>{touchGesture=null;},{passive:true});
svg.addEventListener('touchcancel',()=>{touchGesture=null;suppressClick=true;},{passive:true});
svg.addEventListener('pointermove',e=>{if(e.pointerType==='mouse'||e.pointerType==='pen')trackHour(svg,e);});
svg.addEventListener('pointerleave',e=>{if(e.pointerType!=='touch'&&!detailOpen)hideCursor();});
svg.addEventListener('click',e=>{if(suppressClick){suppressClick=false;return;}detailOpen=!detailOpen;trackHour(svg,e);});}
function hideCursor(){$('charts').querySelectorAll('.cursor').forEach(line=>line.setAttribute('visibility','hidden'));}
function trackHour(svg,e){const previousHour=selectedHour;const rect=svg.getBoundingClientRect();const px=(e.clientX-rect.left)/rect.width*W;selectedHour=hourAtPosition(px,svg.closest?.('.chart-row')?.dataset.metric,indices.length);const i=indices[selectedHour],h=data.hourly;
$('charts').querySelectorAll('.cursor').forEach(line=>{line.setAttribute('x1',x(selectedHour));line.setAttribute('x2',x(selectedHour));line.setAttribute('visibility','visible');});
const popup=$('hour-detail'),wasHidden=popup.hidden;popup.hidden=!detailOpen;if(!detailOpen)return;const chartKey=svg.closest?.('.chart-row')?.dataset.metric||'';if(!wasHidden&&previousHour===selectedHour&&popup.dataset.chart===chartKey)return;popup.dataset.chart=chartKey;
const rows=[['气温',`${num(h.temperature_2m[i],1)}°`],['体感',`${num(h.apparent_temperature[i],1)}°`],['降雨',`${num(h.liquid_rain?.[i],1)} mm`],['降雪',`${num(h.snowfall?.[i],1)} cm`],['降水概率',`${num(h.precipitation_probability[i])}%`],['风速',`${num(h.wind_speed_10m[i]*windFactor(),1)} ${windUnit}`],['阵风',`${num(h.wind_gusts_10m[i]*windFactor(),1)} ${windUnit}`],['日照',`${num(h.sunshine_duration[i]/60)} 分钟`],['云量',`${num(h.cloud_cover[i])}%`],['气压',`${num(h.pressure_msl?.[i],1)} hPa`],['湿度',`${num(h.relative_humidity_2m?.[i])}%`],['CN AQI',num(h.cn_aqi?.[i])],['PM2.5',`${num(h.pm2_5?.[i],1)} µg/m³`],['PM10',`${num(h.pm10?.[i],1)} µg/m³`]];
$('hour-content').innerHTML=`<strong>${h.time[i].slice(5).replace('T',' ')} <small>${weather(h.weather_code[i])[1]}</small></strong><div class="popup-period">降水 / 日照累计：${precedingHour(h.time[i])}</div><div class="popup-values">${rows.map(([label,value])=>`<div><span>${label}</span><b>${value}</b></div>`).join('')}</div>`;
const width=Math.min(360,innerWidth-24);popup.style.width=`${width}px`;popup.style.maxHeight='';
const height=popup.getBoundingClientRect().height;
const position=detailPosition(rect,e.clientX,width,height,innerWidth,innerHeight);
popup.dataset.side=position.side;popup.style.left=`${position.left}px`;popup.style.top=`${position.top}px`;popup.style.maxHeight=`${position.available}px`;
}
function detailPosition(rect,pointerX,width,height,viewportWidth,viewportHeight){const margin=12,gap=10;const above=Math.max(0,rect.top-gap-margin),below=Math.max(0,viewportHeight-margin-rect.bottom-gap);const side=above>=height&&below>=height?(above>=below?'above':'below'):above>=height?'above':below>=height?'below':above>=below?'above':'below';const available=side==='above'?above:below;const shown=Math.min(height,available);return {side,available,left:Math.max(margin,Math.min(viewportWidth-width-margin,pointerX-width/2)),top:side==='above'?Math.max(margin,rect.top-gap-shown):rect.bottom+gap};}

function closeDetail(){detailOpen=false;$('chart-scroll').classList.remove('scrubbing');selectedHour=null;$('hour-detail').hidden=true;hideCursor();}
document.addEventListener('click',e=>{if(!e.target.closest('.plot-svg'))closeDetail();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDetail();});
document.addEventListener('scroll',()=>{if(!detailOpen)hideCursor();$('hour-detail').hidden=true;},true);
window.addEventListener('resize',closeDetail);


for (const [id,unit] of [['unit-ms','m/s'],['unit-kmh','km/h']]) $(id).onclick=()=>{windUnit=unit;try{localStorage.setItem('weather-wind-unit',unit);}catch{}if(data){const scroll=$('chart-scroll').scrollLeft;render();$('chart-scroll').scrollLeft=scroll;}};
for (const [id,mode] of [['view-overview','overview'],['view-detail','detail']]) $(id).onclick=()=>{
  const scroll=$('chart-scroll');
  const anchorHour=Math.max(0,(scroll.scrollLeft-L)/hourWidth());
  viewMode=mode;
  try{localStorage.setItem('weather-view',mode);}catch{}
  if(data){renderDay();scroll.scrollLeft=anchorHour*hourWidth()+(anchorHour>0?L:0);}
};
$('back-today').onclick=()=>{if(data){$('composite').querySelector('[data-now]')?.click();$('chart-scroll').scrollTo({left:0,behavior:'smooth'});selectedHour=null;$('charts').querySelectorAll('.cursor').forEach(line=>line.setAttribute('visibility','hidden'));closeDetail();}};
document.addEventListener('click', e => {
  const picker = document.querySelector('.composite-layer-picker[open]');
  if (picker && !e.composedPath().includes(picker)) picker.open = false;
});
load();
