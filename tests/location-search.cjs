const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('public/app.js', 'utf8');
const toolbar = {};
const submit = {value: 'auto'}, globalButton = {value: 'global'};
let onSubmit, onInput;
const results = {
  items: [],
  append(item) { this.items.push(item); },
  replaceChildren() { this.items = []; },
};
const elements = {
  search: { hidden: false, querySelectorAll: () => [submit, globalButton],
    addEventListener(type, fn) { if (type === 'submit') onSubmit = fn; } },
  'city-input': { value: 'berlin', addEventListener(type, fn) { if (type === 'input') onInput = fn; } },
  'toggle-search': { setAttribute() {} },
  status: { dataset: {} },
  results,
};
let click, message, resolveGlobal, selected, resolveLocal;
const requests = [];
const document = {
  querySelector: selector => selector === '.toolbar' ? toolbar : null,
  createElement: () => ({ closest: () => null }),
  addEventListener(type, handler) { if (type === 'click') click = handler; },
};
const context = vm.createContext({
  document, $: id => elements[id], searchId: 0,
  status(text) { message = text; delete elements.status.dataset.search; },
  load(item) { selected = item; },
  api(url) {
    requests.push(url);
    if (url === '/api/search?name=berlin') return new Promise(resolve => { resolveLocal = resolve; });
    assert.equal(url, '/api/search?name=berlin&scope=global');
    return new Promise(resolve => { resolveGlobal = resolve; });
  },
});
vm.runInContext(source.slice(source.indexOf("$('search').addEventListener('submit'"),
  source.indexOf("$('search').addEventListener('keydown'")), context);

function search(submitter) {
  return onSubmit({submitter, preventDefault() {}});
}

function startGlobal() {
  const pending = search(globalButton);
  assert.equal(results.items.length, 0);
  click({target: globalButton, composedPath: () => [globalButton, elements.search, toolbar, document]});
  assert.equal(elements.search.hidden, false, 'global search must stay open');
  assert.equal(globalButton.disabled, true);
  assert.equal(submit.disabled, false);
  return { pending, resolve: resolveGlobal };
}

(async () => {
  const berlin = {name: '柏林', country: '德国', source: 'open-meteo'};
  const first = startGlobal();
  assert.deepEqual(requests, ['/api/search?name=berlin&scope=global']);
  click({target: {}, composedPath: () => [document]});
  assert.equal(elements.search.hidden, true);
  assert.equal(message, '');
  assert.equal(globalButton.disabled, false);
  elements.search.hidden = false;
  const domestic = search();
  assert.equal(requests.at(-1), '/api/search?name=berlin');
  const villages = Array.from({length:8}, (_,i)=>({name:'柏林村'+i, source:'amap'}));
  resolveLocal({results:villages});
  await domestic;
  assert.equal(results.items.length,8);
  results.scrollTop = 120;
  const second = startGlobal();
  first.resolve({results: []});
  await first.pending;
  assert.equal(globalButton.disabled, true);
  second.resolve({results: Array(8).fill(berlin)});
  await second.pending;
  assert.equal(results.scrollTop, 0);
  assert.equal(globalButton.disabled, false);
  assert.equal(message, '请选择城市');
  assert.equal(results.items[0].textContent, '柏林 · 德国');
  const stale = search(submit);
  const latest = startGlobal();
  latest.resolve({results: [berlin]});
  await latest.pending;
  resolveLocal({results:villages});
  await stale;
  assert.equal(results.items[0].textContent, '柏林 · 德国');
  const edited = startGlobal();
  elements['city-input'].value = 'berlina';
  onInput();
  edited.resolve({results:[berlin]});
  await edited.pending;
  assert.equal(results.items.length, 0);
  assert.equal(globalButton.disabled, false);
  elements['city-input'].value = 'berlin';
  const last = startGlobal();
  last.resolve({results: [berlin]});
  await last.pending;
  results.items[0].onclick();
  assert.equal(selected, berlin);

  // Locating supersedes the open search, even if a result arrives after the GPS fix.
  let located;
  context.locateAttempt = 0;
  elements.locate = {};
  context.window = {isSecureContext:true};
  context.navigator = {geolocation:{getCurrentPosition(ok) { located = ok; }}};
  vm.runInContext(source.slice(source.indexOf("$('locate').onclick"), source.indexOf('const sunRays')), context);
  elements.search.hidden = false;
  elements['city-input'].value = 'berlin';
  const lateSearch = startGlobal();
  elements.locate.onclick();
  assert.equal(elements.search.hidden, true);
  assert.equal(elements['city-input'].value, 'berlin');
  assert.equal(globalButton.disabled, false);
  located({coords:{latitude:39, longitude:98}});
  lateSearch.resolve({results:[berlin]});
  await lateSearch.pending;
  assert.equal(selected.autoLocated, true);
  assert.equal(results.items.length, 0);
  assert.equal(elements.search.hidden, true);
  console.log('Global search, dismissal, selection and geolocation passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
