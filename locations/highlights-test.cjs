const {test} = require('node:test');
const assert = require('node:assert/strict');
const {selectHighlights} = require('./highlights.js');
const night = (date,count,mag=0) => ({date,count,mag});

test('rank by count, space recurring peaks across New Year and limit to five',()=>{
  const rows = [night('2023-01-02',90),night('2024-12-30',100),
    ...[2,3,4,5,6].map(m=>night('2024-0'+m+'-12',m))];
  assert.deepEqual(selectHighlights(rows).map(r=>r.count),[100,6,5,4,3]);
});
test('a separate fireball must meet the threshold and avoid adjacent nights',()=>{
  const peak=night('2025-08-12',100);
  const rows=[peak,night('2025-08-13',50,-9),night('2025-08-15',10,-5.9)];
  assert.deepEqual(selectHighlights(rows),[peak]);
  const fire=night('2025-08-17',1,-6);
  assert.deepEqual(selectHighlights([...rows,fire]),[peak,{...fire,fire:true}]);
});
test('empty cells do not produce placeholder events',()=>{
  assert.deepEqual(selectHighlights([night('2025-01-01',0,-7)]),[]);
});
