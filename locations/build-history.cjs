// node locations/build-history.cjs PATH_TO_GLOBAL_ARCHIVE
// Transpose nightly grids into small latitude strips for the local preview.
const fs = require('node:fs'), z = require('node:zlib'), path = require('node:path');
const source = process.argv[2], out = 'locations/history';
const dates = fs.readdirSync(source).filter(s => /^\d{4}-\d\d-\d\d$/.test(s)).sort();
const grids = [];
for (const date of dates) {
  const dir = path.join(source,date);
  const index = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(dir,'index.json.gz'))));
  if (!index.coverage || index.edge || !(Date.parse(date)+172800000 <= Date.parse(index.through))) continue;
  const data = z.gunzipSync(fs.readFileSync(path.join(dir,'coverage.'+index.coverage+'.gz')));
  if (data.length !== 43560*3) throw Error(date);
  grids.push({date,data});
}
fs.mkdirSync(out,{recursive:true});
const manifest = grids.map(g=>g.date);
for (let strip=0; strip<1210; strip++) {
  const bytes = Buffer.alloc(grids.length*108);
  for (let j=0;j<36;j++) {
    const cell = strip*36+j;
    for (let k=0;k<grids.length;k++) {
      const data = grids[k].data, at = (j*grids.length+k)*3;
      bytes[at]=data[cell*2];
      bytes[at+1]=data[cell*2+1];
      bytes[at+2]=data[87120+cell];
    }
  }
  fs.writeFileSync(out+'/'+strip+'.gz',z.gzipSync(bytes));
}
fs.writeFileSync(out+'/dates.json',JSON.stringify(manifest));
console.log(manifest.length,manifest[0],manifest.at(-1));
