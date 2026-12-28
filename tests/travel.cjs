const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync('public/' + file + '.js','utf8');

// Exercise the browser controls with a controllable clock and no network.
const painted = [], guided = [], tasks = new Map(), elements = new Map(), handlers = {};
let serial=0;
function element(id) {
  if (!elements.has(id)) elements.set(id, {
    style:{setProperty(){}}, addEventListener(){}, setAttribute(k,v){this[k]=v;}, focus(){}
  });
  return elements.get(id);
}
element('composite')._previewHour = i=>guided.push(i);
const ctx = vm.createContext({
  document:{getElementById:element,querySelector:element,body:{classList:{toggle(){}}},
    addEventListener(name,handler){handlers[name]=handler;},documentElement:{}},
  window:{scrollY:0,scrollTo(){}}, place:{name:'酒泉'}, closeLocationSearch(){},
  performance:{now:()=>1000},
  setTimeout(fn){tasks.set(++serial,fn);return serial;},clearTimeout(id){tasks.delete(id);},
  renderHero(f,i){painted.push(i);}, windFactor:()=>1, windUnit:'m/s'
});
const app=read('app');
vm.runInContext(app.slice(app.indexOf('function currentHourPosition('),app.indexOf('function aqiLabel(')),ctx);
for (const file of ['composite','atmosphere','travel']) vm.runInContext(read(file),ctx);
const travel=vm.runInContext('skyTravel',ctx);
const time=Array.from({length:24},(_,i)=>new Date(Date.UTC(2026,11,28,18+i)).toISOString().slice(0,16));
const forecast={hourly:{time,is_day:time.map(()=>0)},current:{time:time[1]},utc_offset_seconds:28800};
travel.mount(forecast);
assert.equal(travel.active,false);
for (let i=0;i<24;i++) travel.select(i);
assert.equal(tasks.size,1);
assert.deepEqual(painted,[null]);
for (const [id,fn] of tasks) { tasks.delete(id); fn(); }
assert.equal(painted.at(-1),23);
assert.equal(element('travel-next').disabled,true);
element('sky-full').onclick();
assert.equal(element('sky-clock-time').textContent,'17:00');
assert.equal(element('composite').inert,true);
handlers.keydown({key:'Escape'});
assert.equal(element('composite').inert,false);
assert.equal(travel.time,time[23]);
const count=guided.length;
travel.select(10,true);
assert.equal(guided.length,count,'Chart-originated selections do not scroll the chart');
travel.mount({...forecast,hourly:{time:time.slice(2)}},travel.time);
assert.equal(travel.index,8,'A refresh restores by timestamp, not position');
travel.select(4);
element('travel-mode').onclick();
assert.equal(tasks.size,0);
assert.equal(painted.at(-1),null);
assert.equal(guided.at(-1),null);
travel.select(2);
travel.mount(forecast);
assert.equal(travel.active,false,'A new city drops old previews');
assert.equal(tasks.size,0);

const h={time,temperature_2m:[10,10,10,null,9,10,4,2,3,0],
  precipitation:[0,5,8,0,-.03],wind_gusts_10m:[0,0,16,14]};
const events=ctx.trendEvents(h);
assert.deepEqual([...events.keys()].sort(),[2,7]);
assert.equal(events.get(2).length,2);
assert.match(events.get(7)[0].text,/8.0°/);
assert.equal((ctx.eventMarks(events,i=>i*2,351).match(/data-event=/g)||[]).length,1);
const layers=new Set(['temperature','feels','precipitation','pressure','clouds']);
assert.deepEqual([...ctx.overviewLayers(layers)],['temperature','precipitation','clouds']);
assert.equal(layers.size,5);
assert.deepEqual([...ctx.overviewLayers(new Set(['wind']))],['wind']);
console.log('Sky preview, return to live, fullscreen fallback, chart peaks and overview passed');
