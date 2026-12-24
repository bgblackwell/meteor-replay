// Run with node --test locations/bounds-test.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {gzipSync} = require('node:zlib');
require('../global-night.js');
for (const north of [60,65]) test('coverage through '+north+'°N',async t=>{
  const date='2026-12-13', cells=(north+61)*360;
  const index={format:2,evening:date,tiles:{},showers:{},coverage:'demo',through:'2026-12-16'};
  if (north===65) index.coverageNorth=north;
  const data=Buffer.alloc(3*cells);
  const i=(north-35)*360+73;
  data.writeUInt16LE(5449,2*i);
  data[2*cells+i]=60;
  t.mock.method(globalThis,'fetch',async url=>new Response(gzipSync(
    url.includes('index.json')?JSON.stringify(index):data)));
  const grid=await GlobalNight.coverage(date);
  assert.equal(grid.north,north);
  assert.equal(grid.rows,north+61);
  assert.equal(grid.counts[i],5449);
  assert.equal(grid.fireballs[i],60);
  index.coverageNorth=north-1;
  await assert.rejects(GlobalNight.coverage(date),{code:'UNAVAILABLE'});
});
