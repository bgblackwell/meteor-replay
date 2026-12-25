// Every evening's count for one place, from pipeline/history.py. Grid values are estimates.
let manifest, recent;
async function read(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error('Missing history');
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 31 && bytes[1] === 139)
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return bytes;
}
async function historyFor(cell, dates, folder) {
  const bytes = await read(folder+Math.floor(cell/36)+'.gz');
  if (bytes.length !== dates.length*108) throw Error('Invalid history');
  return dates.map((date,i)=>{
    const pos = ((cell%36)*dates.length+i)*3;
    return {date,count:bytes[pos]+256*bytes[pos+1],mag:-bytes[pos+2]/10};
  });
}

export function selectHighlights(rows) {
  const busy = rows.filter(r=>r.count>0).sort((a,b)=>b.count-a.count);
  const picks = [];
  const separate = row => picks.every(p=>Math.abs(Date.parse(p.date)-Date.parse(row.date))>86400000);
  // The same annual peak often shifts a day or two across the years.
  function season(r) { return Date.parse('2000'+r.date.slice(4))/86400000; }
  for (const row of busy) {
    if (picks.some(p=>{
      const gap = Math.abs(season(p)-season(row));
      return Math.min(gap,366-gap)<=10;
    })) continue;
    picks.push(row);
    if (picks.length === 5) break;
  }
  const fire = busy.filter(r=>r.mag<=-6 && separate(r)).sort((a,b)=>a.mag-b.mag)[0];
  if (fire) picks.push({...fire,fire:true});
  return picks;
}

// base is the worldwide archive's address.
export async function localHistory([,lat,lon], base) {
  manifest ??= read(base+'history/index.json.gz').then(b=>JSON.parse(new TextDecoder().decode(b))).catch(()=>{manifest=null; return null;});
  const info = await manifest;
  if (!info) return null;
  const {dates,north,rev} = info;
  if (lat>north || lat< -60) return null;
  const cell = (north-Math.round(lat))*360+(Math.round(lon)+180)%360;
  if (recent?.cell !== cell) {
    const result = historyFor(cell,dates,base+'history/'+rev+'/').then(rows=>({
      byDate:new Map(rows.map(r=>[r.date,r])), picks:selectHighlights(rows)
    })).catch(()=>{ if (recent?.cell===cell) recent=null; return null; });
    recent = {cell,result};
  }
  return recent.result;
}
