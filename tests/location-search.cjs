const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('public/app.js', 'utf8');
const toolbar = {};
const submit = {};
const results = {
  items: [],
  append(item) { this.items.push(item); },
  replaceChildren() { this.items = []; },
};
const elements = {
  search: { hidden: false, querySelector: () => submit, addEventListener() {} },
  'city-input': { value: 'berlin', addEventListener() {} },
  'toggle-search': { setAttribute() {} },
  status: { dataset: {} },
  results,
};
let click, message, resolveGlobal, selected;
const document = {
  querySelector: selector => selector === '.toolbar' ? toolbar : null,
  createElement: () => ({ closest: () => null }),
  addEventListener(type, handler) { if (type === 'click') click = handler; },
};
const context = vm.createContext({
  document, $: id => elements[id], searchId: 0,
  status(text) { message = text; },
  load(item) { selected = item; },
  api(url) {
    if (url === '/api/search?name=berlin') return { results: [{ name: '柏林村', source: 'amap' }] };
    assert.equal(url, '/api/search?name=berlin&scope=global');
    return new Promise(resolve => { resolveGlobal = resolve; });
  },
});
vm.runInContext(source.slice(source.indexOf("$('search').addEventListener('submit'"),
  source.indexOf("$('search').addEventListener('keydown'")), context);

async function startGlobal() {
  await context.searchCities();
  const more = results.items.at(-1);
  assert.equal(more.textContent, '搜索全球地点');
  const pending = more.onclick();
  assert.equal(results.items.length, 0);
  // The button has been detached, but its event still bubbles along the original path.
  click({target: more, composedPath: () => [more, results, toolbar, document]});
  assert.equal(elements.search.hidden, false, 'global search must stay open');
  return { pending, resolve: resolveGlobal };
}

(async () => {
  const berlin = {name: '柏林', country: '德国', source: 'open-meteo'};
  const first = await startGlobal();
  click({target: {}, composedPath: () => [document]});
  assert.equal(elements.search.hidden, true);
  assert.notEqual(message, '正在搜索城市…');
  elements.search.hidden = false;
  const second = await startGlobal();
  first.resolve({results: []});
  await first.pending;
  assert.equal(submit.disabled, true);
  second.resolve({results: [berlin]});
  await second.pending;
  assert.equal(message, '请选择城市');
  assert.equal(results.items[0].textContent, '柏林 · 德国');
  results.items[0].onclick();
  assert.equal(selected, berlin);
  console.log('Berlin global search, dismissal and selection passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
