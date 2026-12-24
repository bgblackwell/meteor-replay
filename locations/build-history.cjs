// node locations/build-history.cjs PATH_TO_GLOBAL_ARCHIVE
// Transpose nightly grids into small latitude strips for the local preview.
const fs = require('node:fs'), z = require('node:zlib'), path = require('node:path');
const source = process.argv[2], out = 'locations/history';
const dates = fs.readdirSync(source).filter(s => /^\d{4}-\d\d-\d\d$/.test(s)).sort();
const grids = [];
for (const date of dates) {
  const dir = path.join(source,date);
  const index = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(dir,'index.json.gz'))));
  if ((!index.grid && !index.coverage) || index.edge || !(Date.parse(date)+172800000 <= Date.parse(index.through))) continue;
  const data = z.gunzipSync(fs.readFileSync(path.join(dir,(index.grid?'grid.'+index.grid.hash:'coverage.'+index.coverage)+'.gz')));
  const g=index.grid;
  if (g && (g.south!==-60 || g.west!==-180 || g.step!==1 || g.columns!==360 ||
      g.rows!==g.north+61 || data.length!==g.rows*1080)) throw Error(date);
  if (![121,126].includes(data.length/1080)) throw Error(date);
  grids.push({date,data,cells:data.length/3});
}
fs.mkdirSync(out,{recursive:true});
const manifest = grids.map(g=>g.date);
const cells = Math.max(...grids.map(g=>g.cells));
for (let strip=0; strip<cells/36; strip++) {
  const bytes = Buffer.alloc(grids.length*108);
  for (let j=0;j<36;j++) {
    const offset = strip*36+j-cells;
    for (let k=0;k<grids.length;k++) {
      const data = grids[k].data, at = (j*grids.length+k)*3;
      const cell = offset+grids[k].cells;
      if (cell<0) continue;
      bytes[at]=data[cell*2];
      bytes[at+1]=data[cell*2+1];
      bytes[at+2]=data[2*grids[k].cells+cell];
    }
  }
  fs.writeFileSync(out+'/'+strip+'.gz',z.gzipSync(bytes));
}
fs.writeFileSync(out+'/dates.json',JSON.stringify({dates:manifest,north:cells/360-61,limits:grids.map(g=>g.cells/360-61)}));
console.log(manifest.length,manifest[0],manifest.at(-1));
