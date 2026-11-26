import { animate } from 'framer-motion/dom';
const $=id=>document.getElementById(id);
const pages={
 owner:['Owner Dashboard','Monitor commercial performance, inventory investment and branch health.','▦'],
 operations:['Operations Dashboard','Manage availability, stock exposure and workforce coverage across branches.','◫'],
 sales:['Sales & Branch Dashboard','Track sales, quotes, missed demand and branch targets.','◒'],
 stock:['Where Is My Stock','Find a synthetic part by SKU, OEM reference, make or brand.','⌕'],
 replenishment:['Replenishment','Identify donor stock before committing to a supplier purchase.','⇄'],
 people:['Employee Tracking','Review today’s attendance and sales activity for the selected period.','♙'],
 finance:['Financial Overview','Review the synthetic sales ledger and operating contribution.','▤'],
 priorities:['Priority Lists','Resolve stock risks and complete simulated transfer approvals.','☷'],
 erp:['Data Centre','Manage the simulated Wisdom ERP source and import pipeline.','⬡'],
 mcp:['MCP Server','Discover the read-only tools and inspect their input schemas.','◇'],
 assistant:['Business Assistant','Ask about records in this demonstration. Responses use predefined analytical queries.','✧'],
 glossary:['What the Words Mean','Review definitions behind key dashboard metrics.','ⓘ']
};
Object.assign(pages,{
 tasks:['Tasks','Assign and complete work across your authorised branches.','☑'],
 shipments:['Shipments','Track expected arrivals and record receipt into stock.','▱'],
 suppliers:['Suppliers','Compare lead times and inbound performance.','▥'],
 products:['Products','Browse the spare parts catalogue and synthetic fitment references.','◇'],
 reorder:['Reorder Sheet','Review the next stock action for each part and branch.','≡'],
 availability:['In-stock Rate','See the proportion of assortment positions with stock.','◔'],
 ageing:['Cover and Ageing','Review aged inventory by SKU and location.','◷'],
 customers:['Accounts','Review workshop, fleet, wholesale and retail customer history.','♧'],
 compare:['Compare','Compare authorised branch performance side by side.','◫'],
 prices:['Prices','Browse retail and trade prices by part number.','◇'],
 budgets:['Budgets','Compare actual net sales with branch budgets.','◎'],
 missed:['Missed Opportunities','Review unfulfilled demand and estimated value.','!'],
 supply:['Supply Chain','Track shipment and replenishment exposure by branch.','⇄'],
 map:['Branch Map','See the five demonstration branch locations.','⌖'],
 trends:['Trends','Explore sales and targets by reporting period.','⌁'],
 returns:['Returns','Trace return records to their original sales invoice.','↶'],
 quality:['Data Quality','Review validation findings across simulated ERP datasets.','✓'],
 team:['Team & Access','Manage demo account status and branch manager assignments.','♙'],
 locations:['Locations','Browse branch and warehouse assignments.','⌖'],
 settings:['Settings','Set the demonstration workspace preferences.','⚙'],
 status:['System Status','Review application, integration and MCP service state.','⌁'],
 audit:['Security and Audit','Review the audit history for synthetic changes.','▤']
});
const groups={'OVERVIEW':['today','priorities','tasks','glossary'],'STOCK':['stock','shipments','suppliers','products','reorder','availability','ageing','replenishment'],'BRANCHES & ACCOUNTS':['customers','locations','compare','prices','budgets'],'INSIGHTS':['missed','supply','map','trends','sales','returns','finance','assistant','people'],'DATA':['erp','quality','mcp'],'ADMIN':['team','settings','status','audit']};
const groupState={};
const names=['Deira','Al Quoz','Sharjah','Mussafah','Ajman'];
let page='owner', data, account, q='', offset=0, sort='', requestId=0;
const emirates=['Dubai','Dubai','Sharjah','Abu Dhabi','Ajman'];
const esc=value=>String(value??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=v=>v==null?'—':new Intl.NumberFormat('en-AE').format(v);
const pc=v=>v==null?'—':v.toFixed(1)+'%';
const aed=v=>v==null?'—':'AED '+new Intl.NumberFormat('en-AE',{notation:Math.abs(v)>=1e5?'compact':'standard',maximumFractionDigits:2}).format(v/100);
const option=(v,label)=>'<option value="'+v+'">'+label+'</option>';
const panel=(title,sub,body,action='')=>'<section class="panel"><div class="panel-head"><div><h2>'+title+'</h2><p>'+sub+'</p></div>'+action+'</div>'+body+'</section>';
const table=(headers,rows)=>'<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+(rows.length?rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="'+headers.length+'">No matching records.</td></tr>')+'</tbody></table></div>';
const pill=(v,type='')=>'<span class="pill '+type+'">'+esc(v)+'</span>';
const btn=(label,key,value,cls='')=>'<button class="'+cls+'" data-'+key+'="'+esc(value)+'">'+label+'</button>';
const defs={
  'Net sales':'Sum of synthetic net sales before VAT in the selected period.',
  'Gross profit':'Net sales less cost of goods sold.',
  'Gross margin':'Gross profit divided by net sales.',
  'Inventory valuation':'On-hand quantity multiplied by synthetic unit cost at the snapshot.',
  'Dead stock':'Value of stock assigned to the over-365-day ageing band.',
  'Stock availability':'Branch-SKU positions with stock divided by all branch-SKU positions.',
  'Sales target':'Net sales as a percentage of the synthetic target for the period.',
  'Attendance':'Employee attendance status at the demonstration snapshot.',
  'Transfer recommendation':'A recipient shortage is matched to a donor holding at least twice the reorder quantity.'
};
function setBranches(){
 const allowed=account.branch===null?names.map((_,i)=>i):[account.branch], prior=$('branch').value;
 const emirate=$('emirate').value;
 $('emirate-filter').hidden=account.branch!==null;
 const choices=allowed.filter(i=>emirate==='all'||account.branch!==null||emirates[i]===emirate);
 $('branch').innerHTML=(account.branch===null&&emirate==='all'?option('all','All 5 branches'):'')+choices.map(i=>option(i,names[i])).join('');
 if([...$('branch').options].some(o=>o.value===prior)) $('branch').value=prior;
}
function route(next,reset=true){
 if(!account) return;
 const allowed=account.pages;
 page=allowed.includes(next)?next:account.home;
 history.replaceState(null,'','#'+page);
 if(reset){q='';offset=0;sort='';}
 $('title').textContent=(account.role==='branch'&&page==='sales'?names[account.branch]+' Branch Dashboard':pages[page][0]);
 $('subtitle').textContent=page===account.home?account.name+' · '+account.label+' · '+pages[page][1]:pages[page][1];
 $('eyebrow').textContent=page===account.home?'TODAY':Object.keys(groups).find(key=>groups[key].includes(page))??'OVERVIEW';
 const navScroll=$('nav').scrollTop;
 $('nav').innerHTML=Object.entries(groups).map(([group,keys])=>{
  const visible=keys.map(key=>key==='today'?account.home:key).filter(key=>allowed.includes(key)&&!(key===account.home&&group!=='OVERVIEW'));
  if(group==='OVERVIEW'&&allowed.includes('owner')) visible.splice(1,0,'operations');
  if(!visible.length) return '';
  return '<div class="nav-group"><details data-group="'+group+'" '+(groupState[group]!==false||visible.includes(page)?'open':'')+'><summary>'+esc(group)+'</summary>'+visible.map((key,index)=>'<button data-page="'+key+'" aria-label="'+esc(pages[key][0])+'" title="'+esc(pages[key][0])+'" class="nav-btn '+(page===key?'active':'')+'"'+(page===key?' aria-current="page"':'')+'><span class="rail-icon" aria-hidden="true">'+pages[key][2]+'</span><span class="nav-label">'+(group==='OVERVIEW'&&index===0?'Today':esc(pages[key][0]))+'</span></button>').join('')+'</details></div>';
 }).join('');
 $('nav').scrollTop=navScroll;
 $('nav').querySelectorAll('details').forEach(el=>el.addEventListener('toggle',()=>{groupState[el.dataset.group]=el.open;}));
 $('customise').hidden=!['owner','operations','sales'].includes(page);
 $('export').hidden=true;
 $('content').innerHTML='<div class="panel">Loading records…</div>';
 return load();
}
const params=()=>new URLSearchParams({branch:$('branch').value,period:$('period').value});
async function get(target,extra={}){
 const values=params();
 Object.entries({page:target,...extra}).forEach(([k,v])=>values.set(k,v));
 const response=await fetch('/api/data?'+values);
 const body=await response.json();
 if(response.status===401) showLogin();
 if(!response.ok) throw Error(body.error);
 return body;
}
async function load(){
 const current=++requestId;
 try {
  const next=await get(page,{q,offset,sort});
  if(current!==requestId) return;
  data=next;
  $('dates').textContent=data.from+' – '+data.to;
  $('fresh').textContent=data.freshness+' UTC';
  document.querySelector('.erp').classList.toggle('bad',data.isFailed);
  document.querySelector('.erp strong').textContent=data.isFailed?'Wisdom ERP · disconnected':'Wisdom ERP';
  $('export').hidden=!(data.module||data.stock||data.rows||data.attendance||data.alerts||data.branches);
  render();
 } catch(error) {
  if(current===requestId) $('content').innerHTML=panel('Could not load records',esc(error.message),btn('Retry','page',page));
 }
}
const kpi=(label,value,hint,icon,detail,type='')=>'<button class="card" data-detail="'+detail+'"><span class="label">'+label+'</span><strong>'+value+'</strong><small class="'+type+'">'+hint+'</small></button>';
function preferences(){
 try{return JSON.parse(localStorage.getItem('aa-widgets-'+account.id))??{};}catch{return {};}
}
const cards=items=>'<div class="cards">'+items.filter(item=>!Object.entries(preferences()).some(([name,hide])=>hide&&item.includes('>'+name+'</span>'))).join('')+'</div>';
function trend(){
 const rows=data.trend, max=Math.max(1,...rows.flatMap(r=>[r.revenue,r.target]))*1.17;
 const x=i=>66+(rows.length===1?260:i*535/(rows.length-1)), y=v=>176-v/max*158;
 const coords=key=>rows.map((r,i)=>x(i)+','+y(r[key])).join(' ');
 const grid=[0,.25,.5,.75,1].map(v=>'<line x1="65" x2="602" y1="'+y(max*v)+'" y2="'+y(max*v)+'" stroke="#e6ede7"/><text x="57" y="'+(y(max*v)+4)+'" text-anchor="end">'+aed(max*v).replace('AED ','')+'</text>').join('');
 const labels=rows.map((r,i)=>i===0||i===rows.length-1||i%Math.ceil(rows.length/5)===0?'<text x="'+x(i)+'" y="199" text-anchor="middle">'+r.date.slice(5)+'</text>':'').join('');
 return '<svg class="plot" viewBox="0 0 630 210" role="img" aria-label="Net sales and target by reporting date" font-size="10" fill="#63756b">'+grid+'<polygon points="'+x(0)+',176 '+coords('revenue')+' '+x(rows.length-1)+',176" fill="#e7f4eb"/><polyline points="'+coords('target')+'" fill="none" stroke="#9db9a7" stroke-width="2" stroke-dasharray="5 4"/><polyline points="'+coords('revenue')+'" fill="none" stroke="#198651" stroke-width="3"/>'+rows.map((r,i)=>'<circle cx="'+x(i)+'" cy="'+y(r.revenue)+'" r="3.5" fill="#198651"><title>'+r.date+' · '+aed(r.revenue)+'</title></circle>').join('')+labels+'</svg>';
}
const bars=(rows,max,amber=false)=>rows.map(([label,value,show])=>'<div class="chart-bar"><div class="bar-label"><b>'+esc(label)+'</b><span>'+show+'</span></div><div class="track"><i class="'+(amber?'amber':'')+'" style="width:'+Math.max(0,Math.min(100,value/max*100))+'%"></i></div></div>').join('');
function branches(){
 const f=data.branches.some(b=>b.profit!=null);
 const headers=['Branch','Net sales',...(f?['Gross profit','Margin']:[]),'Target','Invoices'];
 return table(headers,data.branches.map(b=>[btn(esc(b.name),'branch',b.branch,'link-button')+'<small>'+esc(b.city)+'</small>',aed(b.revenue),...(f?[aed(b.profit),pc(b.margin)]:[]),pill(pc(b.target),b.target<90?'warn':''),number(b.invoices)]));
}
const ageing=()=>bars(data.inventory.bins.map((v,i)=>[['0–90 days','91–180 days','181–365 days','Over 365 days'][i],v,aed(v)]),data.inventory.valuation,true);
const salesTable=()=>table(['Source ID','Date','Branch','Net sales','Invoices'],data.rows.map(r=>[btn(esc(r.id),'invoice',r.id,'link-button'),r.date,names[r.branch],aed(r.revenue),number(r.invoices)]));
const alerts=(limit,approve=false)=>(data.alerts.slice(0,limit).map(a=>'<div class="priority"><div><h3>'+esc(a.title)+'</h3><p>'+a.branchName+' · '+a.sku+' · '+esc(a.action)+' · '+a.qty+' units</p></div>'+pill(a.severity,a.severity==='Critical'?'danger':a.severity==='High'?'warn':'')+(approve&&!a.approved&&a.from>=0?btn('Approve transfer','transfer',a.key):'')+'</div>').join('')||'<p>No priority items for this scope.</p>');
function render(){
 let html='';
 const s=data.sales, i=data.inventory;
 if(page==='owner'){
  const p=data.attendance.filter(e=>['Present','Late'].includes(e.attendance)).length;
  html=cards([
   kpi('Net sales',aed(s.revenue),(s.growth>=0?'+':'')+pc(s.growth)+' vs previous period','⌁','sales',s.growth>=0?'good':'warn'),
   kpi('Gross profit',aed(s.profit),pc(s.margin)+' gross margin','◔','finance','good'),
   kpi('Inventory valuation',aed(i.valuation),number(i.stockUnits)+' units on hand','▧','stock'),
   kpi('Sales target',pc(s.target),'Performance vs period target','◎','sales'),
   kpi('Operating contribution',aed(s.net),'Gross profit less modelled expenses','▤','finance'),
   kpi('Dead stock',aed(i.dead),pc(i.dead/i.valuation*100)+' of inventory value','◷','ageing','warn'),
   kpi('Employees on site',p+' / '+data.attendance.length,'Includes late arrivals','♙','people'),
   kpi('Open priority items',number(data.alerts.filter(a=>!a.approved).length),'Stock exceptions selected for review','!','priorities','warn')
  ]) + operationalCards(data.overview) + '<div class="grid">'+panel('Revenue performance','Net sales compared with target',trend(),'<div class="legend"><span>Net sales</span><span>Target</span></div>')+
  panel('Branch revenue','Ranked by net sales',bars([...data.branches].sort((a,b)=>b.revenue-a.revenue).map(b=>[b.name,b.revenue,aed(b.revenue)]),Math.max(...data.branches.map(b=>b.revenue))))+'</div>'+
  panel('Branch performance','Select a branch to drill into its records.',branches())+'<div class="grid">'+panel('Inventory ageing','On-hand stock by value',ageing())+panel('Management priorities','Stock exceptions from current balances',alerts(4),btn('View all','page','priorities','link-button'))+'</div>';
 }
 if(page==='operations'){
  const exceptions=data.attendance.filter(e=>!['Present','On leave'].includes(e.attendance));
  html=cards([kpi('Active spare parts',number(i.active),'Synthetic parts catalogue','▧','stock'),kpi('Stock availability',pc(i.availability),number(i.stockUnits)+' units on hand','◔','stock','good'),kpi('Stockout positions',number(i.stockouts),'Zero on-hand quantity','!','replenishment','warn'),kpi('Attendance exceptions',number(exceptions.length),'Missing punches and late arrivals','♙','people','warn')])+
  '<div class="grid">'+panel('Replenishment priorities','Review donor branches and approve simulated transfers.',alerts(7,true),btn('View plan','page','replenishment','link-button'))+
  panel('Inventory ageing','Current on-hand valuation',ageing())+'</div>'+panel('Workforce exceptions','Today’s attendance snapshot',peopleTable(exceptions))+operationalCards(data.overview)+panel('Branch activity','Sales and target performance for the reporting period',branches());
 }
 if(page==='sales') html=cards([kpi('Net sales',aed(s.revenue),'Selected period','⌁','sales'),kpi('Invoices',number(s.invoices),'Ledger invoice counts','▤','sales'),kpi('Open quotation activity',number(s.quotes),'Synthetic daily quotation counts','◷','sales'),kpi('Lost requests',number(s.lost),'Reported unmet demand','!','sales','warn')])+panel('Sales trend','Net sales and budgeted target',trend())+panel('Branch ranking','Select branches to inspect results',branches())+panel('Sales ledger','Daily branch records',salesTable(),pagination());
 if(['stock','products'].includes(page)){
  const global=page==='stock'?names:data.scope;
  html=panel('Parts catalogue','Search across five branches. Fitment references are fictional.',
   '<form id="search" class="tools"><input name="q" aria-label="Part search" placeholder="Try AA-00001 or Bosch" value="'+esc(q)+'"><button class="primary">Search parts</button></form>'+
   table(['SKU / OEM','Part','Brand','Vehicle make',...global],data.stock.map(p=>[btn(p.sku,'sku',p.sku,'link-button')+'<small>'+p.oem+'</small>',p.name,p.brand,p.make,...p.locations.filter(l=>global.includes(l.branch)).map(l=>l.quantity||pill('Out','danger'))])),pagination());
 }
 if(page==='priorities'||page==='replenishment') html=panel(page==='priorities'?'Operational exceptions':'Transfer-first recommendations','Approvals immediately post receipt in the simulated ledger.',alerts(100,true));
 if(page==='people') html=panel('Employee directory','Attendance and transaction activity by assigned branch.',peopleTable(data.attendance));
 if(page==='finance') html=panel('Profit and loss','AED · synthetic records · selected period',table(['Line item','Amount'],[['Net sales',aed(s.revenue)],['Cost of goods sold',aed(s.cost)],['Gross profit',aed(s.profit)],['Operating expenses',aed(s.expense)],['Operating contribution',aed(s.net)]]))+panel('Source ledger','Daily branch records',salesTable(),pagination());
 if(page==='erp') html=panel('Wisdom ERP — Simulated Connection',data.sync.isFailed?'Connection unavailable. Restore it before importing.':'Queue source data, then run a manual incremental sync.',
  '<div class="tools">'+btn('Generate sales batch','action','sale')+btn('Run incremental sync','action','sync','primary')+btn(data.sync.isFailed?'Restore connection':'Simulate outage','action',data.sync.isFailed?'recover':'fail')+btn('Reset demo','action','reset')+'</div><p>'+number(data.sync.pending)+' sales batches waiting to import.</p>')+
  panel('Sync history','Repeated syncs skip previously imported batches.',table(['Time (UTC)','Event','Imported batches'],data.sync.history.map(e=>[esc(e.created_at),e.kind==='fail'?pill('Connection failure','danger'):pill('Incremental sync'),number(e.payload.count)])));
 if(page==='mcp') html=mcpPage();
 if(page==='assistant'){
  const questions=[['sales','Which branch leads sales?'],['replenishment','What should we transfer?'],['people','Who has attendance exceptions?']].filter(([id])=>account.pages.includes(id));
  html=panel('Ask Al Amoudi Intelligence','Choose a question about records available to your demo role. Answers use predefined queries.',
   '<div class="tools">'+questions.map(([id,label])=>btn(label,'ask',id)).join('')+'</div><div id="answer"></div>');
 }
 if(data.module) html=moduleView(data.module);
 if(page==='glossary') html=panel('Metric definitions','Definitions apply to the demonstration model.',table(['Metric','Definition'],Object.entries(defs)));
 $('content').innerHTML=html;
 if(page==='mcp') updateMcpSteps();
 if(!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  animate($('content'),{opacity:[0.86,1],y:[3,0]},{duration:0.2});
 }
}
function peopleTable(rows){
 return table(['Employee','Branch','Role','Attendance','Check-in','Attributed invoices'],rows.map(e=>[esc(e.name)+'<small>'+e.id+'</small>',names[e.branch],e.role,pill(e.attendance,['Late','Missing punch'].includes(e.attendance)?'warn':''),e.checkIn,number(e.invoices)]));
}
function pagination(){
 return '<div class="tools">'+(offset?btn('Previous','offset',Math.max(0,offset-30)):'')+(offset+30<data.total?btn('Next','offset',offset+30):'')+'<small>'+number(data.total)+' records</small></div>';
}
function detail(title,body){
 $('detailBody').innerHTML='<h2>'+esc(title)+'</h2>'+body;
 $('detail').showModal();
}
let toastTimer;
function toast(message){
 $('toast').textContent=message;
 clearTimeout(toastTimer);
 toastTimer=setTimeout(()=>{$('toast').textContent='';},4500);
}
async function action(action,key,values={}){
 const response=await fetch('/api/action?'+params(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,key,...values})});
 const result=await response.json();
 if(!response.ok) throw Error(result.error);
 toast(result.message);
 await load();
}
function exportCsv(){
 const rows=data.module?.records??data.rows??data.stock??data.attendance??data.alerts??data.branches??[];
 if(!rows.length){toast('No records in this view.');return;}
 const cols=Object.keys(rows[0]);
 const csv=v=>{let text=String(typeof v==='object'?JSON.stringify(v):v??'');if(typeof v==='string'&&/^[\s\u0000-\u001f]*[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
 const lines=[['Demonstration — Synthetic Data · visible rows only',data.from,data.to,data.scope.join(' / ')],cols,...rows.map(r=>cols.map(c=>r[c]))];
 const url=URL.createObjectURL(new Blob([lines.map(r=>r.map(csv).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
 const a=document.createElement('a');a.href=url;a.download='al-amoudi-demo-'+page+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
document.addEventListener('submit',event=>{
 if(event.target.id==='search'){
  event.preventDefault();q=new FormData(event.target).get('q');offset=0;load();
 }
 if(event.target.id==='profile-form'){
  event.preventDefault();
  saveProfile(event.target);
 }
 if(event.target.id==='record-form'){
  event.preventDefault();submitRecord(event.target);
 }
 if(event.target.id==='widget-form'){
  event.preventDefault();
  const checks=[...event.target.querySelectorAll('input')];
  localStorage.setItem('aa-widgets-'+account.id,JSON.stringify(Object.fromEntries(checks.map(e=>[e.name,!e.checked]))));
  $('detail').close();render();
 }
});
document.addEventListener('click',async event=>{
 const target=event.target.closest('button');if(!target) return;
 const d=target.dataset;
 try {
  if(d.ui==='profile') $('profile-settings').click();
  if(d.ui==='reset-widgets'){if(confirm('Restore the default dashboard widgets for this demo role on this device?')){localStorage.removeItem('aa-widgets-'+account.id);toast('Dashboard widgets restored on this device.');}}
  if(d.page) {if(innerWidth<=740) document.body.classList.remove('collapsed');$('menu').setAttribute('aria-expanded','false');await route(d.page);}
  if(d.branch!=null&&[...$('branch').options].some(o=>o.value===d.branch)){$('branch').value=d.branch;offset=0;await load();}
  if(d.sort){sort=sort===d.sort?'-'+d.sort:d.sort;offset=0;await load();}
  if(d.record) editRecord(d.record,d.key);
  if(d.invoice) await invoiceDetails(d.invoice);
  if(d.offset!=null){offset=Number(d.offset);await load();}
  if(d.detail){
   if(d.detail==='age') detail('Inventory ageing',ageing());
   else if(d.detail==='sales'&&data.rows) detail('Source ledger',salesTable());
   else if(account.pages.includes(d.detail)) await route(d.detail);
   else detail(pages[d.detail]?.[0]??'Metric details','<p>'+esc(defs[target.querySelector('.label')?.firstChild.textContent]??'This record view is available to another demo role.')+'</p>');
  }
  if(d.sku){
   const p=data.stock.find(p=>p.sku===d.sku);
   detail(p.sku+' · '+p.name,'<p>'+p.brand+' · '+p.make+' · '+p.oem+' · Synthetic fitment</p>'+table(['Branch','On hand','Age (days)'],p.locations.map(l=>[l.branch,l.quantity,l.age??'—'])));
  }
  if(d.copy){
   const field=$(d.copy);
   try { await navigator.clipboard.writeText(field.value); toast('Copied to clipboard.'); }
   catch { field.focus(); field.select(); toast('Select and copy the text.'); }
  }
  if(d.schema!=null) detail(data.tools[d.schema].name,'<pre>'+esc(JSON.stringify(data.tools[d.schema].inputSchema,null,2))+'</pre>');
  if(d.transfer) {target.disabled=true;await action('transfer',d.transfer);}
  if(d.action==='reset'){
   detail('Reset the synthetic environment?','<p>This clears generated demo changes and returns to the opening dataset.</p><div class="tools">'+btn('Confirm reset','action','confirm-reset','primary')+'</div>');
  } else if(d.action==='confirm-reset'){$('detail').close();await action('reset','confirm-reset');}
  else if(d.action){target.disabled=true;await action(d.action);}
  if(d.ask){
   const r=await get(d.ask);
   const top=r.branches?.sort((a,b)=>b.revenue-a.revenue)[0];
   const transferable=r.alerts?.filter(a=>a.from>=0&&!a.approved).slice(0,5);
   const exceptions=r.attendance?.filter(e=>['Late','Missing punch'].includes(e.attendance));
   const answer=top?'<p>'+top.name+' leads with '+aed(top.revenue)+' in net sales.</p>'+table(['Source ID','Date'],r.rows.filter(x=>x.branch===top.branch).slice(0,4).map(x=>[x.id,x.date])):transferable?table(['SKU','From','To','Units'],transferable.map(a=>[a.sku,names[a.from],a.branchName,a.qty])):peopleTable(exceptions);
   $('answer').innerHTML=answer+'<small>'+r.scope.join(', ')+' · '+r.from+' – '+r.to+' · Refreshed '+esc(r.freshness)+' UTC</small>'+btn('Open source view','page',d.ask,'link-button');
  }
 } catch(error){target.disabled=false;toast(error.message);}
});
$('sidebar-collapse').onclick=()=>{
 const collapsed=document.body.classList.toggle('sidebar-rail');
 $('sidebar-collapse').setAttribute('aria-expanded',String(!collapsed));
 $('sidebar-collapse').setAttribute('aria-label',collapsed?'Expand sidebar':'Collapse sidebar');
 $('sidebar-collapse').innerHTML=collapsed?'◧<span class="sr-only">Expand sidebar</span>':'◧<span class="collapse-label">Collapse</span>';
};
$('menu').onclick=()=>{
 document.body.classList.toggle('collapsed');
 $('menu').setAttribute('aria-expanded',String(document.body.classList.contains('collapsed')));
};
function closeMobileMenu(){
 document.body.classList.remove('collapsed');
 $('menu').setAttribute('aria-expanded','false');
 $('menu').focus();
}
$('menu-close').onclick=closeMobileMenu;
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&innerWidth<=740&&document.body.classList.contains('collapsed')){
  closeMobileMenu();
 }
});
$('profile-settings').onclick=()=>{
 $('account-menu').open=false;
 detail('Profile settings','<form id="profile-form" class="form-grid"><label>Display name<input name="name" maxlength="60" minlength="2" required value="'+esc(account.name)+'"></label><label>Role<input value="'+esc(account.label)+'" disabled></label><label>Branch access<input value="'+esc(account.branch===null?'All branches':names[account.branch])+'" disabled></label><button class="primary">Save changes</button></form>');
};
$('notifications').onclick=()=>route('priorities');
$('export').textContent='Export visible rows';
$('export').title='Export the rows currently shown';
$('export').onclick=exportCsv;
$('period').onchange=$('branch').onchange=()=>{offset=0;load();};
$('emirate').onchange=()=>{setBranches();offset=0;load();};
$('sync-details').onclick=()=>account.pages.includes('erp')?route('erp'):detail('Data freshness','<p>'+esc(data?.freshness)+' UTC · Wisdom ERP simulation</p>');
$('sign-out').onclick=async()=>{
 const response=await fetch('/api/logout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
 if(response.ok||response.status===401) showLogin();
 else toast('Could not sign out. Try again.');
};
$('customise').onclick=()=>{
 const labels=[...document.querySelectorAll('.card .label')].map(e=>e.firstChild.textContent);
 const saved=preferences(), existing=[...new Set([...labels,...Object.keys(saved)])];
 detail('Customise dashboard','<form id="widget-form" class="form-grid"><div class="custom-options">'+existing.map(v=>'<label><input type="checkbox" name="'+esc(v)+'" '+(!saved[v]?'checked':'')+'> '+esc(v)+'</label>').join('')+'</div><button class="primary">Apply</button></form>');
};
function showLogin(){
 account=null;requestId++;data=null;$('application').hidden=true;$('login').hidden=false;$('login-error').textContent='';
}
function start(session,initial){
 account=session;
 $('login').hidden=true;$('application').hidden=false;
 $('identity').innerHTML=esc(account.name)+'<small>'+esc(account.label)+'</small>';
 $('notifications').hidden=!account.pages.includes('priorities');
 $('emirate').value='all';setBranches();
 if(account.branch===null) $('branch').value='all';
 return route(initial??account.home);
}
$('demo-logins').addEventListener('click',async event=>{
 const button=event.target.closest('[data-login]');
 if(!button) return;
 const buttons=[...$('demo-logins').querySelectorAll('button')];
 buttons.forEach(el=>{el.disabled=true;});
 button.setAttribute('aria-busy','true');
 $('login-error').textContent='';
 try{
  const response=await fetch('/api/demo-login',{
   method:'POST',
   headers:{'content-type':'application/json'},
   body:JSON.stringify({user:button.dataset.login})
  });
  const result=await response.json();
  if(!response.ok) throw Error(result.error);
  await start(result);
 }catch(error){$('login-error').textContent=error.message;}
 finally{
  button.removeAttribute('aria-busy');
  buttons.forEach(el=>{el.disabled=false;});
 }
});
async function boot(){
 try {
  const configResponse=await fetch('/api/app-config');
  if(configResponse.ok){
   const config=await configResponse.json();
   document.title=config.brand+' | '+config.subtitle;
   document.querySelector('.brand-name strong').textContent=config.brand;
   document.querySelector('.brand-name small').textContent=config.subtitle;
   const loginBrand=document.querySelector('.login-brand > div');
   loginBrand.firstChild.textContent=config.brand.toUpperCase();
   for(const [id,label] of Object.entries(config.navLabels||{})) if(Object.hasOwn(pages,id)) pages[id][0]=label;
  }
 }catch(error){console.warn('Using default appearance settings');}
 try{
  const response=await fetch('/api/session'), result=await response.json();
  if(result.account) await start(result.account,location.hash.slice(1));
  else {showLogin();if(!response.ok) $('login-error').textContent=result.error;}
 }catch {showLogin();$('login-error').textContent='Could not reach the demonstration service.';}
}
boot();
function operationalCards(o){
 return '<div class="overview-label"><div><h2>Sales and operations signals</h2><p>Selected reporting period and current stock snapshot</p></div></div>'+cards([
  kpi('Units sold',number(o.sold),'Invoice line quantities','⌁','sales'),
  kpi('Stock that has not sold',pc(o.nonMoving),'Value in stock aged over 180 days','◷','ageing'),
  kpi('Returns against sold',pc(o.returnRate),number(o.returned)+' units returned','↶','returns'),
  kpi('Branches with stock but no sales',number(o.noSales),'Branches in the selected period','▧','compare'),
  kpi('Sell-through',pc(o.sellThrough),'Units sold relative to sold and on-hand units','◔','availability'),
  kpi('Products at risk of running out',number(data.inventory.atRisk),'Branch positions with fewer than three units','!','reorder','warn'),
  kpi('Late shipments',number(o.late),'Open shipments past expected arrival','▱','shipments','warn'),
  kpi('Overdue tasks',number(o.overdue),'Open tasks past due date','☑','tasks','warn'),
  kpi('Data quality score',pc(o.quality),'Checks that passed review','✓','quality')
 ]);
}
function formatCell(row,key,type){
 const value=row[key];
 if(key==='branch') return esc(names[value]??value);
 if(key==='invoice') return btn(esc(value),'invoice',value,'link-button');
 if(type==='money') return aed(value);
 if(type==='percent') return pc(value);
 if(type==='number') return number(value);
 if(type==='status') return pill(value,['Overdue','Review','High','Disconnected','Disabled','Buy'].includes(value)?'warn':'');
 return esc(value);
}
function recordButton(label,kind,key){
 return '<button data-record="'+kind+'" data-key="'+esc(key)+'">'+label+'</button>';
}
function recordActions(row){
 if(page==='tasks'&&row.status==='Open') return recordButton('Complete','task-done',row.id);
 if(page==='shipments'&&row.status!=='Received') return recordButton('Receive','receipt',row.id);
 if(page==='reorder'&&row.status==='Transfer') return btn('Approve transfer','transfer',row.id);
 if(page==='reorder'&&row.status==='Buy') return recordButton('Request purchase','reorder',row.id);
 if(page==='quality'&&row.status==='Review') return recordButton('Mark reviewed','quality-fix',row.id);
 if(page==='prices'&&account.role==='owner') return recordButton('Edit price','price',row.id);
 if(page==='budgets'&&account.role==='owner') return recordButton('Edit target','budget',row.id);
 if(page==='team'&&row.id!=='owner') return recordButton('Manage','access',row.id);
 if(page==='settings'&&row.id==='digest') return recordButton('Edit','setting',row.id);
 return '—';
}
function moduleView(module){
 const {columns,records,total,summary,actions}=module;
 const showActions=actions.length&&(!['prices','budgets'].includes(page)||account.role==='owner');
 const head=columns.map(([key,label])=>btn(esc(label)+(sort.replace(/^-/,'')===key?(sort.startsWith('-')?' ↓':' ↑'):''),'sort',key,'sort-btn'));
 const rows=records.map(r=>[...columns.map(([key,,type])=>formatCell(r,key,type)),...(showActions?[recordActions(r)]:[])]);
 const search='<form id="search" class="tools"><input aria-label="Search records" name="q" placeholder="Filter records" value="'+esc(q)+'"><button>Search</button></form>';
 const map=page==='map'?'<div class="map-canvas" aria-label="Illustrative branch positions"><small>Relative positions · illustrative UAE locations</small>'+records.map((r,i)=>'<button class="map-pin" data-branch="'+r.branch+'" style="left:'+(14+(r.lng-54.5)*71)+'%;top:'+(80-(r.lat-24.37)*51+(i%2)*8)+'%">'+esc(r.name)+'</button>').join('')+'</div>':'';
 const create=page==='tasks'&&account.role!=='warehouse'?recordButton('New task','task-create',''):'';
 const pagination='<div class="tools">'+(offset?btn('Previous','offset',Math.max(0,offset-30)):'')+(offset+30<total?btn('Next','offset',offset+30):'')+'<small>'+number(total)+' records</small></div>';
 const settingsIntro=page==='settings'?panel('Personal and application settings','Manage your demo profile and dashboard display.', '<div class="tools">'+btn('Edit profile','ui','profile')+btn('Restore dashboard widgets','ui','reset-widgets')+'<a class="settings-link" href="/admin">Open administrator settings ↗</a></div><p>Widget preferences are stored on this browser for the selected demo role. Administrator settings apply to all visitors and require the separate administrator key.</p>'):'';
 return settingsIntro+panel(esc(pages[page][0]),esc(summary),search+map+table([...head,...(showActions?['Action']:[])],rows)+pagination,create);
}
function editRecord(kind,key){
 const row=data.module.records.find(r=>r.id===key);
 let fields='';
 let title={'task-create':'Create task','task-done':'Complete task','receipt':'Receive shipment','reorder':'Request purchase','quality-fix':'Mark check reviewed','price':'Edit retail price','budget':'Edit branch target','access':'Manage account','setting':'Edit digest preference'}[kind];
 if(kind==='task-create'){
  const scope=data.scope.map(n=>names.indexOf(n));
  fields='<label>Task<input name="value" maxlength="120" required></label><label>Branch<select name="branch" id="task-branch">'+scope.map(i=>option(i,names[i])).join('')+'</select></label><label>Assignee<select name="assignee" id="task-assignee"></select></label><label>Due date<input type="date" name="due" required></label>';
 }
 if(kind==='price'||kind==='budget') fields='<label>Amount (AED)<input name="value" type="number" min="0.01" step="0.01" value="'+((kind==='price'?row.retail:row.target)/100).toFixed(2)+'" required></label>'+ (kind==='budget'?'<input name="branch" type="hidden" value="'+row.branch+'">':'');
 if(kind==='access') fields='<p>'+esc(row.name)+' · '+esc(row.label)+'</p><label>Account status<select name="value">'+option('false','Active')+option('true','Disabled')+'</select></label>'+(row.label.startsWith('Branch Manager')?'<label>Assigned branch<select name="branch">'+names.map((v,i)=>option(i,v)).join('')+'</select></label>':'');
 if(kind==='setting') fields='<label>Digest preference<select name="value">'+['Daily','Weekly','Monthly','Off'].map(x=>option(x,x)).join('')+'</select></label>';
 if(!fields) fields='<p>'+esc(row?.title??row?.description??row?.product??row?.check??key)+'</p>';
 detail(title,'<form id="record-form" class="form-grid" data-kind="'+kind+'" data-key="'+esc(key)+'">'+fields+'<button class="primary">Confirm</button></form>');
 const form=$('record-form');
 if(kind==='access'){
  form.elements.value.value=String(row.status==='Disabled');
  if(form.elements.branch) form.elements.branch.value=row.branch;
 }
 if(kind==='setting') form.elements.value.value=row.value;
 if(kind==='task-create'){
  const fill=async()=>{
   const result=await get('tasks',{directory:'1',branch:$('task-branch').value});
   $('task-assignee').innerHTML=result.directory.map(e=>option(e.id,esc(e.name))).join('');
  };
  $('task-branch').onchange=()=>fill().catch(e=>toast(e.message));
  fill().catch(e=>toast(e.message));
 }
}
async function submitRecord(form){
 const button=form.querySelector('button');button.disabled=true;
 try{
  const {kind,key}=form.dataset, values=Object.fromEntries(new FormData(form));
  if('branch' in values) values.branch=Number(values.branch);
  if(kind==='price'||kind==='budget') values.value=Math.round(Number(values.value)*100);
  if(kind==='access') values.value=values.value==='true';
  await action(kind,key,values);
  $('detail').close();
 }catch(error){toast(error.message);button.disabled=false;}
}
async function invoiceDetails(key){
 const qp=params();qp.set('key',key);
 const response=await fetch('/api/invoices?'+qp), result=await response.json();
 if(!response.ok) throw Error(result.error);
 if($('detail').open) $('detail').close();
 const rows=result.records.flatMap(r=>r.lines.map(l=>[esc(r.id),esc(r.customerName),esc(r.employee),esc(l.sku),esc(l.part),number(l.qty),aed(l.net)]));
 detail('Invoice line items','<p>'+result.records.length+' invoice records · Synthetic · AED exclusive of VAT</p>'+table(['Invoice','Customer','Employee','SKU','Part','Qty','Net'],rows));
}

async function saveProfile(form){
 const button=form.querySelector('button');
 button.disabled=true;
 try{
  const response=await fetch('/api/action?'+params(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'profile',value:new FormData(form).get('name')})});
  const result=await response.json();
  if(!response.ok) throw Error(result.error);
  account.name=result.name;
  $('identity').innerHTML=esc(account.name)+'<small>'+esc(account.label)+'</small>';
  $('detail').close();
  await route(page,false);
  toast(result.message);
 }catch(error){toast(error.message);button.disabled=false;}
}
function mcpPage(){
 const url=location.origin+'/mcp';
 const prompt='Use the Al Amoudi Control Centre MCP tools to answer my questions using the synthetic data. Confirm the reporting period and branch scope, cite supporting records, and identify the data as synthetic. Start by summarising business performance and priority actions.';
 return panel('Connect the MCP server','Use the private Site connection to access read-only synthetic business data.',
 '<label class="mcp-label" for="mcp-client">Choose your AI application</label><select id="mcp-client"><option value="chatgpt">ChatGPT or Codex</option><option value="other">Another MCP client</option></select><div id="mcp-steps"></div><label class="mcp-label" for="mcp-url">MCP server URL</label><div class="copy-row"><input id="mcp-url" readonly value="'+esc(url)+'">'+btn('Copy URL','copy','mcp-url')+'</div><label class="mcp-label" for="mcp-prompt">Prompt for your AI assistant</label><textarea id="mcp-prompt" readonly rows="5">'+esc(prompt)+'</textarea><div class="tools">'+btn('Copy prompt','copy','mcp-prompt')+'</div><p class="mcp-note">The MCP connection uses Site access and provides consolidated owner-level synthetic data. The demo role selected inside this website does not restrict MCP access.</p>')
 +panel('Available tools','Browse the server’s read-only tools and their input schemas.',table(['Tool','Purpose','Schema'],data.tools.map((t,i)=>[esc(t.name),esc(t.description),btn('View schema','schema',i)])));
}
document.addEventListener('change',event=>{
 if(event.target.id==='mcp-client') updateMcpSteps();
});
function updateMcpSteps(){
 const target=$('mcp-steps');
 if(!target) return;
 const other=$('mcp-client').value==='other';
 target.innerHTML=other
 ?'<ol><li>Copy the server URL below.</li><li>In your MCP client, add a remote server and paste the URL.</li><li>Use the client’s supported authentication flow for the private Site, then connect and discover tools.</li><li>Copy the prompt below into a conversation with the connected tools enabled.</li></ol><p>External client compatibility and authentication have not been verified. A URL alone does not grant access.</p>'
 :'<ol><li>In ChatGPT, open Plugins, then Personal, then Created by you.</li><li>Find the app created for this Site and select Install or Connect. If it is already installed, start a new chat.</li><li>Enable the app in ChatGPT or Codex and approve the connection when prompted.</li><li>Copy the prompt below into your conversation.</li></ol>';
}
