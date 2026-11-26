const names = ['Deira','Al Quoz','Sharjah','Mussafah','Ajman'];
const cities = ['Dubai','Dubai','Industrial Area','Abu Dhabi','Industrial Area'];
const categories = ['Brakes','Engine','Filters','Suspension','Electrical','Cooling','Steering','Transmission','Lighting','Ignition','Belts','Fuel','Bearings','Seals','Sensors','Exhaust','Body','Lubricants','Air conditioning','Consumables'];
const parts = ['Brake pad set','Engine mount','Oil filter','Shock absorber','Alternator','Radiator','Tie rod end','Clutch kit','Headlamp','Spark plug','Timing belt','Fuel pump','Wheel bearing','Gasket kit','Oxygen sensor','Exhaust manifold','Bumper bracket','Engine oil','Compressor','Workshop cleaner'];
const brands = ['Bosch','Denso','NGK','Aisin','SKF','KYB','Gates','Valeo'];
const makes = ['Toyota','Nissan','Mitsubishi','Honda','Hyundai','Kia','Lexus','Mazda','Isuzu','Ford'];
const now = '2026-11-24';
const ms = 86400000;
const dateAt = days => new Date(Date.parse(now) - days*ms).toISOString().slice(0,10);
const rand = (id,salt=1) => {
  let x = Math.imul(id+17,0x45d9f3b) ^ Math.imul(salt+1,0x27d4eb2d);
  x = Math.imul(x ^ x >>> 16,0x45d9f3b);
  return ((x ^ x >>> 16)>>>0)/4294967296;
};
const sum = (rows,key) => rows.reduce((total,row) => total + row[key],0);
const rate = (n,d) => d ? n/d*100 : null;
const catalogue = Array.from({length:12500},(_,i) => ({
  i, sku:'AA-'+String(i+1).padStart(5,'0'), oem:'DEMO-OEM-'+(100000+i),
  name:parts[i%20], category:categories[i%20], brand:brands[Math.floor(i/3)%brands.length],
  make:makes[Math.floor(i/7)%makes.length], cost:2000+Math.floor(rand(i,5)*26000), reorder:4+Math.floor(rand(i,6)*6)
}));
const employees = Array.from({length:85},(_,i) => ({
  id:'EMP-'+String(i+1).padStart(3,'0'), branch:Math.floor(i/17),
  name:['Amina','Omar','Farah','Khalid','Maryam','Zain','Lina','Yusuf','Sara','Bilal','Nadia','Tariq','Noor','Hassan','Reem','Samir','Layla'][i%17]+' '+['Haddad','Nasser','Karim','Saleh','Rahman'][Math.floor(i/17)],
  role:i%17<9?'Sales':i%17<15?'Warehouse':'Operations'
}));
const baseDay = (days,b) => {
  const date = dateAt(days);
  const seasonal = 1 + 0.15*Math.sin(days/29) + 0.09*Math.cos(days/12);
  const amount = Math.round([3890000,3050000,2510000,1990000,1510000][b]*seasonal*(0.68+rand(days,b)*0.58)*(1-days/5000));
  return {id:'ERP-SALES-'+date+'-'+b, date, branch:b, revenue:amount, cost:Math.round(amount*(.677+b*.013+rand(days,b+9)*.047)), invoices:Math.round(amount/39000), target:[3950000,3100000,2660000,2160000,1620000][b], expense:Math.round(amount*.17), lost:Math.floor(rand(days,b+25)*6), quotes:Math.floor(rand(days,b+30)*20)+8, source:'Daily sales ledger'};
};
const ledger = Array.from({length:1096},(_,d)=>names.map((_,b)=>baseDay(d,b))).flat();
const baseStock = (i,b) => {
  if(i===0) return [0,41,8,14,6][b];
  const r = rand(i,b+41);
  return r<.058?0:r<.13?1+Math.floor(r*12):4+Math.floor(rand(i,b+48)*18);
};
function model(events, branch, period, role, employee='EMP-001') {
  const selected = branch==='all'?names.map((_,i)=>i):[Number(branch)];
  const startAt=period==='lastMonth'?24:0;
  const days=startAt+{today:1,week:7,lastMonth:31,month:24,quarter:90,year:365}[period];
  const imported = new Set(events.filter(e=>e.kind==='sync').flatMap(e=>e.payload.ids));
  const sales = events.filter(e=>e.kind==='sale'&&imported.has(e.id)).map(e=>({...e.payload,id:e.id}));
  const all = [...ledger,...sales];
  const approvals = new Map(events.filter(e=>e.kind==='transfer').map(e=>[e.payload.key,e]));
  const changes = new Map();
  for(const {payload:t} of approvals.values()) {
    const from=t.i*5+t.from, to=t.i*5+t.to;
    changes.set(from,(changes.get(from)??0)-t.qty);
    changes.set(to,(changes.get(to)??0)+t.qty);
  }
  for(const {payload:r} of events.filter(e=>e.kind==='receipt')) {
    const key=r.i*5+r.branch;
    changes.set(key,(changes.get(key)??0)+r.qty);
  }
  const stock = (i,b) => baseStock(i,b)+(changes.get(i*5+b)??0);
  const status = (i,b) => {
    const x=rand(i,b+100);
    return x<.11?Math.floor(366+x*3000):x<.26?181+Math.floor(x*200):Math.floor(x*160);
  };
  const salesFor = (scope,start,end) => all.filter(r=>scope.includes(r.branch)&&r.date>=dateAt(end-1)&&r.date<=dateAt(start));
  const selectedRows=salesFor(selected,startAt,days);
  const overrides=new Map(selected.flatMap(b=>{
    const override=events.find(e=>e.kind==='budget'&&e.payload.branch===b&&e.payload.from===dateAt(days-1)&&e.payload.to===dateAt(startAt));
    return override?[[b,override.payload.value]]:[];
  }));
  const rows=selectedRows.map(r=>{
    if(!overrides.has(r.branch)||r.source==='Incremental ERP sales batch') return r;
    const pos=(Date.parse(r.date)-Date.parse(dateAt(days-1)))/ms;
    const budget=overrides.get(r.branch), length=days-startAt;
    return {...r,target:Math.floor(budget*(pos+1)/length)-Math.floor(budget*pos/length)};
  }), comparison=salesFor(selected,days,days+(days-startAt));
  const revenue=sum(rows,'revenue'), cost=sum(rows,'cost'), profit=revenue-cost;
  const branches=selected.map(b=>{
    const sales=rows.filter(r=>r.branch===b);
    const revenue=sum(sales,'revenue'), profit=revenue-sum(sales,'cost');
    return {name:names[b],city:cities[b],branch:b,revenue,profit,margin:rate(profit,revenue),target:rate(revenue,sum(sales,'target')),invoices:sum(sales,'invoices')};
  });
  const bins = [0,0,0,0]; let stockUnits=0, valuation=0, available=0, total=0, atRisk=0;
  for(const p of catalogue) for(const b of selected) {
    const q=stock(p.i,b), age=status(p.i,b), value=q*p.cost;
    valuation+=value;stockUnits+=q;total++;
    if(q>0) available++;
    if(q<Math.min(3,p.reorder)) atRisk++;
    bins[age>365?3:age>180?2:age>90?1:0]+=value;
  }
  const attendance=employees.filter(e=>selected.includes(e.branch)&&(role!=='employee'||e.id===employee)).map((e,i)=>{
    const r=rand(Number(e.id.slice(4)),50), attendance=r<.065?'Missing punch':r<.14?'Late':r<.19?'On leave':'Present';
    const invoices=e.role==='Sales'?rows.reduce((count,row)=>row.branch===e.branch?count+Math.floor((row.invoices+Number(e.id.slice(4))%9)/9):count,0):0;
    return {...e,attendance,checkIn:attendance==='Present'?'08:'+String(i%12).padStart(2,'0'):attendance==='Late'?'09:18':'—',invoices};
  });
  const alerts=[];
  for(const b of selected) {
    const candidates=catalogue.slice(0,400).filter(p=>stock(p.i,b)<=1);
    for(const p of candidates.slice(0,5)) {
      const from=names.findIndex((_,k)=>k!==b&&stock(p.i,k)>=p.reorder*2);
      const key=p.sku+'-'+b;
      alerts.push({key,i:p.i,branch:b,branchName:names[b],title:p.name+' stockout risk',sku:p.sku,stock:stock(p.i,b),severity:stock(p.i,b)===0?'Critical':'High',action:from>=0?'Transfer from '+names[from]:'Review supplier purchase',from,qty:p.reorder,approved:false});
    }
  }
  for (const e of approvals.values()) if(selected.includes(e.payload.to)) {
    const t=e.payload, p=catalogue[t.i];
    alerts.push({key:t.key,i:t.i,branch:t.to,branchName:names[t.to],sku:p.sku,title:p.name+' transfer',stock:stock(t.i,t.to),severity:'Resolved',action:'Received from '+names[t.from],from:t.from,qty:t.qty,approved:true});
  }
  const width=Math.max(1,Math.ceil((days-startAt)/12));
  const trend=[];
  for(let end=days;end>startAt;end-=width) {
    const start=Math.max(startAt,end-width);
    const chunk=rows.filter(r=>r.date>=dateAt(end-1)&&r.date<=dateAt(start));
    trend.push({date:dateAt(start),revenue:sum(chunk,'revenue'),target:sum(chunk,'target')});
  }
  const syncs=events.filter(e=>e.kind==='sync'||e.kind==='fail');
  const last=syncs.find(e=>e.kind==='sync');
  const isFailed=events.find(e=>['fail','recover'].includes(e.kind))?.kind==='fail';
  return {scope:selected.map(b=>names[b]),period,from:dateAt(days-1),to:dateAt(startAt),synthetic:true,freshness:last?.created_at??now+' 08:30:00',
    sales:{revenue,profit,margin:rate(profit,revenue),growth:rate(revenue-sum(comparison,'revenue'),sum(comparison,'revenue')),target:rate(revenue,sum(rows,'target')),net:profit-sum(rows,'expense'),expense:sum(rows,'expense'),cost,invoices:sum(rows,'invoices'),quotes:sum(rows,'quotes'),lost:sum(rows,'lost')},
    branches,trend,inventory:{active:catalogue.length,valuation,dead:bins[3],stockUnits,availability:rate(available,total),stockouts:total-available,atRisk,bins},
    attendance,alerts,rows:rows.sort((a,b)=>b.date.localeCompare(a.date)),stock,status,
    sync:{pending:events.filter(e=>e.kind==='sale'&&!imported.has(e.id)).length,history:syncs.slice(0,30),isFailed}};
}

const stockPages=['stock','products','availability','ageing','replenishment'];
const commercialPages=['sales','customers','compare','prices','budgets','missed','trends','returns'];
const operationalPages=['operations','priorities','tasks','shipments','suppliers','reorder','supply','people','map','locations'];
const pageAccess={
 owner:['owner',...operationalPages,...commercialPages,...stockPages,'finance','erp','quality','team','settings','status','audit','mcp','assistant','glossary'],
 operations:[...operationalPages,...stockPages,'compare','trends','status','quality','assistant','glossary'],
 commercial:[...commercialPages,'tasks','stock','products','availability','map','assistant','glossary'],
 branch:[...operationalPages,...commercialPages,...stockPages,'assistant','glossary'],
 employee:['stock','products','people','glossary'],
 warehouse:['stock','products','availability','shipments','tasks','glossary']
};
