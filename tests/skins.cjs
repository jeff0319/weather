const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('public/skins.js', 'utf8');
const html = fs.readFileSync('public/index.html', 'utf8');
const options = [...html.matchAll(/<button value="(\w+)">/g)].map(m => m[1]);
assert.deepEqual(options, ['native', 'jade', 'iris', 'sea', 'obsidian']);

function boot(preference, blocked = false) {
  const buttons = options.map(value => ({
    value, setAttribute(key, state) { this[key] = state; }
  }));
  const form = {}, sky = {}, root = {dataset:{}};
  const picker = {querySelectorAll: () => buttons, querySelector: () => form};
  const elements = {'skin-picker':picker, 'choose-skin':{}, sky};
  const document = {documentElement:root, getElementById: id => elements[id]};
  const localStorage = {
    getItem() { if (blocked) throw Error('blocked'); return preference; },
    setItem(key, value) { if (blocked) throw Error('blocked'); preference = value; },
    removeItem() { preference = null; }
  };
  const ctx = vm.createContext({document,localStorage});
  vm.runInContext(source,ctx);
  const selected = () => buttons.filter(b=>b['aria-pressed']==='true').map(b=>b.value);
  const pick = value => form.onsubmit({submitter:{value}});
  return {ctx,root,selected,pick,sky,stored:()=>preference};
}

const {ctx,root,selected,pick,sky,stored} = boot();
assert.deepEqual(selected(),['native']);
assert.equal(root.dataset.skin,undefined);
const changes = [];
sky.refreshSkin = () => changes.push(root.dataset.skin);
for (const name of options.slice(1)) {
  pick(name);
  assert.equal(root.dataset.skin,name);
  assert.equal(stored(),name);
  assert.deepEqual(boot(stored()).selected(),[name]);
  pick('close');
  assert.deepEqual(selected(),[name]);
}
pick('native');
assert.equal(stored(),null);
assert.deepEqual(changes,[...options.slice(1),undefined]);
assert.deepEqual(boot('invalid').selected(),['native']);
const privateTab = boot('sea',true);
assert.deepEqual(privateTab.selected(),['native']);
privateTab.pick('jade');
assert.deepEqual(privateTab.selected(),['jade']);

for (const file of ['sky','atmosphere']) {
  vm.runInContext(fs.readFileSync('public/'+file+'.js','utf8'),ctx);
}
const current = {time:'2026-12-28T18:00',weather_code:0,cloud_cover:0};
const clear = ctx.skyWeather(current,{time:[]});
const rainy = ctx.skyWeather({...current, weather_code:61,rain:.5,cloud_cover:96},{time:[]});
for (const skin of options.slice(1)) {
  const colors = (altitude,weather) => {
    const palette = Object.freeze(ctx.skyPalette(weather,altitude,0,false,0));
    assert.equal(ctx.skinPalette(undefined,palette,weather,altitude),palette);
    const result = ctx.skinPalette(skin,palette,weather,altitude);
    assert.equal(result.stars,palette.stars);
    assert.equal(result.daylight,palette.daylight);
    for (const field of ['top','middle','horizon','base','shadow','rim']) {
      assert.ok(result[field].every(v=>Number.isFinite(v) && v>=0 && v<=255));
    }
    return result;
  };
  const day = colors(45,clear), night = colors(-18,clear), rain = colors(45,rainy);
  assert.notDeepEqual(day.horizon,night.horizon);
  assert.notDeepEqual(day.horizon,rain.horizon);
  assert.ok(night.stars > day.stars);
}
assert.equal(ctx.skinLandscape(undefined),null);
assert.equal(ctx.skinLandscape('obsidian',clear,{},412),null);
const events = [{kind:'sunset',date:480000},{kind:'sunrise',date:4080000}];
assert.equal(ctx.nextSolarLabel(events,0),'距日落 8 分钟');
assert.equal(ctx.nextSolarLabel(events,480000),'距日出 1 小时');
assert.equal(ctx.nextSolarLabel([],0),'','No fabricated polar sunrise/sunset');
assert.equal(ctx.nextSolarLabel(events,4080000),'');
console.log('Skin selection, persistence, native fallback, weather palettes and solar events passed');
