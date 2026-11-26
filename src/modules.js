const vendorNames = ['Gulf Brake Components','Atlas Auto Supply','Horizon Filters','Emirates Engine Components','Union Bearings','Falcon Cooling','Coastline Electrical','Eastern Motor Trade','Desert Auto Systems','Summit Parts Distribution','Crescent Drive Systems','Oasis Workshop Supply','Metro Auto Components'];
const segments=['Workshop','Wholesale','Fleet','Retail'];
const customerNames=['Falcon','Crescent','Atlas','Union','Coastal','Oasis','Metro','Dune','Harbour','Palm','Frontier','Summit','Northstar','Horizon','Acacia','Eastern','Westpoint','Meridian','Capital','Pioneer'];
const locationInfo=[
 {emirate:'Dubai',zone:'Deira',lat:25.27,lng:55.33,warehouse:'DXB-D01'},
 {emirate:'Dubai',zone:'Al Quoz',lat:25.13,lng:55.24,warehouse:'DXB-Q02'},
 {emirate:'Sharjah',zone:'Industrial Area',lat:25.29,lng:55.40,warehouse:'SHJ-I03'},
 {emirate:'Abu Dhabi',zone:'Mussafah',lat:24.37,lng:54.51,warehouse:'AUH-M04'},
 {emirate:'Ajman',zone:'Industrial Area',lat:25.39,lng:55.45,warehouse:'AJM-I05'}
];
const supplier = i=>({id:'SUP-'+String(i+1).padStart(3,'0'),name:vendorNames[i%13]+(i<13?'':' · '+['Dubai','Sharjah','Abu Dhabi','Ajman'][Math.floor(i/13)-1]),lead:4+i%19,terms:15+(i%4)*15});
const suppliers=Array.from({length:65},(_,i)=>supplier(i));
const openShipments=Array.from({length:125},(_,i)=>{
 const branch=i%5, p=catalogue[(i*151+41)%12500], vendor=suppliers[(i*7)%65], qty=20+Math.floor(rand(i,19)*125);
 return {id:'PO-'+(24001+i),branch,part:p.sku,product:p.name,supplier:vendor.name,supplierId:vendor.id,qty,cost:p.cost*qty,due:dateAt(i%6===0?5+i%11:-(i%14+1)),status:i%6===0?'Overdue':'In transit'};
});
const accountsData=Array.from({length:3500},(_,i)=>{
 const branch=i%5,segment=segments[Math.floor(i/5)%4], stem=customerNames[Math.floor(i/20)%20];
 return {i,id:'CUS-'+String(i+1).padStart(4,'0'),branch,segment,name:stem+' '+({'Workshop':'Auto Workshop','Wholesale':'Parts Trade','Fleet':'Fleet Services','Retail':'Retail Account'}[segment])+' '+(Math.floor(i/400)+1)};
});
const invoiceCount=row=>row.invoices;
function invoice(row,index){
 const seed=Math.abs(Math.imul(Date.parse(row.date)/ms,109)+Math.imul(row.branch,79)+index*113);
 const n=invoiceCount(row), split=(amount,j)=>Math.floor(amount*(j+1)/n)-Math.floor(amount*j/n);
 const customer=accountsData[row.branch+5*(seed%700)];
 const employee=employees[row.branch*17+seed%9];
 const gross=split(row.revenue,index),cost=split(row.cost,index);
 const p=catalogue[Math.floor(Math.pow(rand(seed,80),2)*catalogue.length)];
 const p2=catalogue[(p.i+1+seed%78)%catalogue.length];
 const q1=1+seed%4,q2=1+Math.floor(seed/5)%3;
 const first=Math.floor(gross*.64),firstCost=Math.floor(cost*.64);
 return {id:row.id+'-INV-'+String(index+1).padStart(3,'0'),date:row.date,branch:row.branch,customer:customer.id,customerName:customer.name,
  employee:employee.id,net:gross,cost,vat:Math.round(gross*.05),units:q1+q2,lines:[{sku:p.sku,part:p.name,qty:q1,net:first,cost:firstCost},{sku:p2.sku,part:p2.name,qty:q2,net:gross-first,cost:cost-firstCost}]};
}
function returnsFor(rows){
 return rows.filter(r=>r.invoices>0 && rand(Date.parse(r.date)/ms,r.branch+70)<.51).map(r=>{
  const sale=invoice(r,Math.floor(r.invoices*rand(Date.parse(r.date)/ms,r.branch+71)));
  return {id:'RET-'+sale.id,invoice:sale.id,date:r.date,branch:r.branch,sku:sale.lines[0].sku,qty:1,value:Math.floor(sale.lines[0].net/sale.lines[0].qty),reason:['Incorrect fitment','Damaged on arrival','Customer exchange'][Date.parse(r.date)/ms%3]};
 });
}
const isOverdue=task=>task.status==='Open'&&task.due<now;
function taskRecords(events,ids){
 const rows=Array.from({length:45},(_,i)=>({id:'TSK-'+(101+i),branch:i%5,title:['Verify stock count','Confirm supplier ETA','Review low-stock exceptions','Resolve attendance punch','Follow up on open quote','Check receiving discrepancy','Review inactive inventory','Check warranty return','Confirm branch target'][Math.floor(i/5)],due:dateAt(i%4===0?1+i%8:-(i%12+1)),assignee:employees[(i%5)*17+Math.floor(i/5)%17].id,priority:i%4===0?'High':'Normal',status:i%7===0?'Complete':'Open'}));
 for(const e of [...events].reverse()) {
  if(e.kind==='task-create') rows.push({id:e.id,...e.payload,status:'Open'});
  if(e.kind==='task-done'){
   const rec=rows.find(r=>r.id===e.payload.key);
   if(rec) rec.status='Complete';
  }
 }
 return rows.filter(row=>ids.includes(row.branch));
}
function shipmentsFor(events,ids) {
 const received=new Set(events.filter(e=>e.kind==='receipt').map(e=>e.payload.key));
 const created=events.filter(e=>e.kind==='reorder').map(e=>{
   const {i,branch,qty}=e.payload, part=catalogue[i],vendor=suppliers[i%65];
   return {id:'PO-DEMO-'+e.payload.key,branch,part:part.sku,product:part.name,supplier:vendor.name,supplierId:vendor.id,qty,cost:part.cost*qty,due:dateAt(-vendor.lead),status:'Ordered'};
 });
 return [...openShipments,...created].filter(r=>ids.includes(r.branch)).map(row=>received.has(row.id)?{...row,status:'Received'}:row);
}
function checksFor(events,ids,rows){
 const fixed=new Set(events.filter(e=>e.kind==='quality-fix').map(e=>e.payload.key));
 const checks=ids.flatMap(b=>[
  {id:'DQ-'+b+'-01',branch:b,source:'Part catalogue',check:'Missing alternate OEM reference',record:catalogue[b*31+42].sku},
  {id:'DQ-'+b+'-02',branch:b,source:'Stock count',check:'Review bin mismatch',record:catalogue[b*41+94].sku},
  {id:'DQ-'+b+'-03',branch:b,source:'Sales ledger',check:'Verify invoice allocation',record:rows.find(r=>r.branch===b)?.id??'No records in scope'},
  {id:'DQ-'+b+'-04',branch:b,source:'Employee timeclock',check:'Review missing clock-in',record:employees[b*17+6].id}
 ]);
 return checks.map(v=>({...v,status:fixed.has(v.id)||(v.branch+Number(v.id.slice(-2)))%5>=3?'Passed':'Review'}));
}
const fields=(...columns)=>columns;
const gridData=(columns,records,summary,actions=[])=>({columns,records,summary,actions});
function scopedModule(page,snapshot,events,role,query) {
 const ids=snapshot.scope.map(n=>names.indexOf(n));
 const {rows,sales,inventory,branches,attendance,alerts,sync}=snapshot;
 const shipments=()=>shipmentsFor(events,ids);
 const reorder=()=>alerts.map(a=>({id:a.key,part:a.sku,description:a.title,branch:a.branch,quantity:a.qty,from:a.from<0?'Supplier':names[a.from],status:a.approved?'Received':a.from<0?(events.some(e=>e.kind==='reorder'&&e.payload.key===a.key)?'Purchase requested':'Buy'):'Transfer',stock:a.stock}));
 const branchesOnly=()=>ids.map(b=>({id:'BR-0'+(b+1),branch:b,...locationInfo[b],name:names[b],staff:employees.filter(e=>e.branch===b).length}));
 const priceFor=p=>events.find(e=>e.kind==='price'&&e.payload.key===p.sku)?.payload.value??Math.round(p.cost*1.43);
 const days=snapshot.from.slice(5)+' to '+snapshot.to.slice(5);
 switch(page){
  case 'tasks': {
   const records=taskRecords(events,ids).filter(r=>role!=='warehouse'||r.assignee==='EMP-014'||/stock|receiv/i.test(r.title));
   return gridData(fields(['id','ID'],['title','Task'],['branch','Branch'],['assignee','Assignee'],['due','Due date'],['priority','Priority','status'],['status','Status','status']),records,records.filter(isOverdue).length+' overdue · '+records.filter(r=>r.status==='Open').length+' open',['task-create','task-done']);
  }
  case 'shipments': {
   const records=shipments().map(({cost,...r})=>role==='owner'?{...r,cost}:r);
   return gridData(fields(['id','Purchase order'],['supplier','Supplier'],['branch','Receiving branch'],['part','SKU'],['qty','Units','number'],['due','ETA'],['status','Status','status']),records,records.filter(r=>r.status==='Overdue').length+' late shipments in current snapshot',['receipt']);
  }
  case 'suppliers': {
   const receipts=shipments();
   return gridData(fields(['id','Supplier ID'],['name','Supplier'],['lead','Lead time (days)'],['terms','Payment terms (days)'],['open','Open orders'],['late','Late orders']),suppliers.map(v=>({...v,open:receipts.filter(r=>r.supplierId===v.id&&r.status!=='Received').length,late:receipts.filter(r=>r.supplierId===v.id&&r.status==='Overdue').length})),suppliers.length+' synthetic suppliers');
  }
  case 'reorder': return gridData(fields(['part','SKU'],['description','Part'],['branch','Destination'],['from','Supply source'],['stock','On hand'],['quantity','Recommended units'],['status','Recommendation','status']),reorder(),'Transfer options are evaluated before purchasing.',['transfer','reorder']);
  case 'availability': {
   const records=ids.map(b=>{
    const stock=catalogue.map(p=>snapshot.stock(p.i,b)), inStock=stock.filter(q=>q>0).length;
    return {id:'BR-0'+(b+1),branch:b,total:stock.length,inStock,out:stock.length-inStock,rate:rate(inStock,stock.length),units:stock.reduce((a,b)=>a+b,0)};
   });
   return gridData(fields(['branch','Branch'],['total','Assortment','number'],['inStock','In stock','number'],['out','Out of stock','number'],['rate','Availability','percent'],['units','Units on hand','number']),records,'Stock position by branch');
  }
  case 'ageing': {
   const records=[];
   for(const b of ids) for(const p of catalogue){
    const qty=snapshot.stock(p.i,b),age=snapshot.status(p.i,b);
    if(!qty||age<181) continue;
    records.push({id:p.sku+'-'+b,sku:p.sku,part:p.name,branch:b,qty,age,value:qty*p.cost,band:age>365?'Over 365 days':'181–365 days'});
   }
   records.sort((a,b)=>b.age-a.age);
   return gridData(fields(['sku','SKU'],['part','Part'],['branch','Branch'],['qty','Units'],['age','Days without movement'],['value','On-hand value','money'],['band','Age band']),records,'Review aged stock with a current on-hand balance.');
  }
  case 'customers': {
   const active=new Map();
   for(const row of rows) for(let j=0;j<row.invoices;j++) {
    const sale=invoice(row,j);
    const activity=active.get(sale.customer)??{invoiceCount:0,net:0};
    activity.invoiceCount++;
    activity.net+=sale.net;
    active.set(sale.customer,activity);
   }
   const records=accountsData.filter(x=>ids.includes(x.branch)).map(({i,...r})=>({...r,invoiceCount:active.get(r.id)?.invoiceCount??0,net:active.get(r.id)?.net??0})).sort((a,b)=>b.net-a.net);
   return gridData(fields(['id','Account ID'],['name','Customer'],['segment','Segment'],['branch','Branch'],['invoiceCount','Invoices','number'],['net','Net sales','money']),records,records.length+' fictional customer accounts · '+active.size+' with sales');
  }
  case 'compare': return gridData(fields(['branch','Branch'],['revenue','Net sales','money'],...(role==='owner'?[['profit','Gross profit','money'],['margin','Margin','percent']]:[]),['target','Target attainment','percent'],['invoices','Invoices','number']),branches.map(({profit,margin,...b})=>({...b,id:'BR-0'+(b.branch+1),...(role==='owner'?{profit,margin}:{})})).sort((a,b)=>b.revenue-a.revenue),'Branch results for '+days);
  case 'prices': {
   const records=catalogue.map(p=>({id:p.sku,part:p.name,brand:p.brand,retail:priceFor(p),trade:Math.round(priceFor(p)*.91),...(role==='owner'?{cost:p.cost}:{})}));
   return gridData(fields(['id','SKU'],['part','Part'],['brand','Brand'],['retail','Retail','money'],['trade','Trade','money'],...(role==='owner'?[['cost','Standard cost','money']]:[])),records,'Current synthetic price list. Updates apply to the price book.',['price']);
  }
  case 'budgets': {
   const records=branches.map(b=>{
    const baseline=rows.filter(r=>r.branch===b.branch).reduce((n,r)=>n+r.target,0);
    const adjustment=events.find(e=>e.kind==='budget'&&e.payload.branch===b.branch&&e.payload.from===snapshot.from&&e.payload.to===snapshot.to)?.payload;
    const target=adjustment?.value??baseline;
    return {id:'BR-0'+(b.branch+1),branch:b.branch,actual:b.revenue,target,gap:b.revenue-target,achievement:rate(b.revenue,target)};
   });
   return gridData(fields(['branch','Branch'],['target','Target','money'],['actual','Net sales','money'],['gap','Variance','money'],['achievement','Attainment','percent']),records,'Budget versus actual for '+days,['budget']);
  }
  case 'missed': {
   const records=rows.flatMap((r,j)=>Array.from({length:r.lost},(_,i)=>{
    const p=catalogue[(j*13+i*401+r.branch)%catalogue.length];
    return {id:r.id+'-MISS-'+(i+1),branch:r.branch,date:r.date,part:p.sku,name:p.name,reason:['Unavailable at counter','Customer declined lead time','Requested OEM alternative'][i%3],units:1+i%3,estimate:priceFor(p)*(1+i%3)};
   }));
   return gridData(fields(['id','Record'],['date','Date'],['branch','Branch'],['part','SKU'],['name','Part'],['reason','Reason'],['units','Units'],['estimate','Estimated value','money']),records,records.length+' missed requests in the selected period');
  }
  case 'returns': {
   const records=returnsFor(rows);
   return gridData(fields(['id','Return ID'],['invoice','Linked invoice'],['date','Date'],['branch','Branch'],['sku','SKU'],['qty','Units'],['value','Value','money'],['reason','Reason']),records,records.length+' returns with source invoice references');
  }
  case 'trends': return gridData(fields(['date','Period ending'],['revenue','Net sales','money'],['target','Target','money'],['variance','Variance','money']),snapshot.trend.map(r=>({...r,id:r.date,variance:r.revenue-r.target})),'Sales trend for '+days);
  case 'map':
  case 'locations': return gridData(fields(['name','Branch'],['emirate','Emirate'],['zone','District'],['warehouse','Warehouse code'],['staff','Employees']),branchesOnly(),'Fictional branches · illustrative UAE locations');
  case 'supply': return gridData(fields(['branch','Branch'],['open','Open shipments'],['late','Late shipments'],['canTransfer','Transfer candidates'],['purchase','Purchase candidates']),ids.map(b=>{
   const receipts=shipments().filter(r=>r.branch===b), rec=reorder().filter(r=>r.branch===b);
   return {id:'BR-0'+(b+1),branch:b,open:receipts.filter(r=>r.status!=='Received').length,late:receipts.filter(r=>r.status==='Overdue').length,canTransfer:rec.filter(r=>r.status==='Transfer').length,purchase:rec.filter(r=>['Buy','Purchase requested'].includes(r.status)).length};
  }),'Inbound shipments and replenishment by branch');
  case 'quality': {
   const records=checksFor(events,ids,rows);
   return gridData(fields(['id','Check'],['branch','Branch'],['source','Source'],['record','Record'],['check','Validation'],['status','Result','status']),records,records.filter(r=>r.status==='Passed').length+' of '+records.length+' checks passed',['quality-fix']);
  }
  case 'team': return gridData(fields(['id','Login'],['name','Demo user'],['label','Assigned role'],['scope','Branch access'],['status','Account','status']),Object.keys(accounts).map(id=>{
   const a=accountFor(id,events);
   return {id,name:a.name,label:a.label,scope:a.branch==null?'All branches':names[a.branch],branch:a.branch,status:a.disabled?'Disabled':'Active'};
  }),'Role and assignment are resolved from the signed-in account.',['access']);
  case 'settings': {
   const update=events.find(e=>e.kind==='setting')?.payload;
   return gridData(fields(['parameter','Setting'],['value','Value']),[{id:'currency',parameter:'Currency',value:'AED'},{id:'timezone',parameter:'Timezone',value:'Asia/Dubai'},{id:'connection',parameter:'Integration',value:'Wisdom ERP simulation'},{id:'digest',parameter:'Demo digest preference (no emails sent)',value:update?.value??'Weekly'}],'Demonstration workspace settings',['setting']);
  }
  case 'status': return gridData(fields(['service','Service'],['state','Status','status'],['detail','Details']),[{id:'db',service:'Application database',state:'Operational',detail:'Synthetic event storage'},{id:'erp',service:'Wisdom ERP adapter',state:sync.isFailed?'Simulated failure':'Simulation',detail:'Demo only · '+sync.pending+' synthetic pending records'},{id:'mcp',service:'MCP endpoint',state:'Available',detail:'Read-only tool registration' }],'Demo service state · Wisdom ERP is not connected');
  case 'audit': return gridData(fields(['id','Event'],['when','Timestamp (UTC)'],['actor','Demo account'],['kind','Action'],['record','Reference']),events.map(e=>({id:e.id,when:e.created_at,actor:e.payload.actor??'demo',kind:e.kind,record:e.payload.key??e.payload.account??e.payload.count??'—'})),'Persistent demonstration event history');
 }
 return null;
}
function crossOverview(snapshot,events) {
 const ids=snapshot.scope.map(n=>names.indexOf(n)), rows=snapshot.rows;
 const returned=returnsFor(rows), tasks=taskRecords(events,ids), quality=checksFor(events,ids,rows);
 const sold=rows.reduce((total,r)=>total+Array.from({length:r.invoices},(_,j)=>{
  const seed=Math.abs(Math.imul(Date.parse(r.date)/ms,109)+Math.imul(r.branch,79)+j*113);
  return 2+seed%4+Math.floor(seed/5)%3;
 }).reduce((a,b)=>a+b,0),0);
 return {sold,returned:sum(returned,'qty'),returnRate:rate(sum(returned,'qty'),sold),sellThrough:rate(sold,sold+snapshot.inventory.stockUnits),nonMoving:rate(snapshot.inventory.bins[2]+snapshot.inventory.bins[3],snapshot.inventory.valuation),
  noSales:ids.filter(b=>snapshot.branches.find(x=>x.branch===b)?.invoices===0&&catalogue.some(p=>snapshot.stock(p.i,b)>0)).length,late:shipmentsFor(events,ids).filter(r=>r.status==='Overdue').length,overdue:tasks.filter(isOverdue).length,quality:rate(quality.filter(q=>q.status==='Passed').length,quality.length)};
}
