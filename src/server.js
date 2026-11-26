const reply = (data, status=200) => Response.json(data,{status,headers:{'cache-control':'no-store'}});
const denied = () => reply({error:'This demo role cannot access that scope.'},403);
const toolDefs={
 get_business_overview:['owner','Owner sales, profitability and inventory KPIs'],
 get_branch_performance:['sales','Branch sales and target attainment'],
 get_inventory_valuation:['operations','Stock availability, valuation and ageing'],
 search_spare_parts:['stock','Find synthetic SKUs and OEM references'],
 get_replenishment_plan:['replenishment','Stock risks and transfer-first replenishment'],
 get_employee_attendance:['people','Employee attendance and invoice activity'],
 get_priority_actions:['priorities','Current operational exceptions'],
 get_data_freshness:['erp','Simulated Wisdom ERP sync status'],
 get_delayed_shipments:['shipments','Inbound purchase orders and delivery dates'],
 get_priority_tasks:['tasks','Scoped tasks and due dates'],
 get_customer_performance:['customers','Customer account sales and invoice counts'],
 get_data_quality:['quality','Source data validation results']
};
const toolList=Object.entries(toolDefs).map(([name,[,description]])=>({name,description,inputSchema:{type:'object',properties:{branch:{type:'string',enum:['all','0','1','2','3','4']},period:{type:'string',enum:['today','week','month','quarter','year']},query:{type:'string',maxLength:100}},additionalProperties:false}}));
function payload(dataset,snapshot,query,role,offset=0,events=[],sort='') {
  const {inventory,sales,branches,trend,attendance,alerts,rows,sync}=snapshot;
  const data={scope:snapshot.scope,from:snapshot.from,to:snapshot.to,synthetic:true,freshness:snapshot.freshness};
  if(['stock','products'].includes(dataset)) {
    const q=query.toLowerCase().trim();
    const matches=catalogue.filter(p=>[p.sku,p.oem,p.name,p.brand,p.make,p.category].join(' ').toLowerCase().includes(q));
    const ids=snapshot.scope.map(n=>names.indexOf(n));
    data.stock=matches.slice(offset,offset+30).map(({i,cost,...p})=>({...p,locations:names.map((branch,b)=>({branch,quantity:snapshot.stock(i,b),age:ids.includes(b)?snapshot.status(i,b):null})),...(role==='owner'?{cost}:{} )}));
    data.total=matches.length;
  }
  if(['operations','owner'].includes(dataset)) {
    Object.assign(data,{inventory,alerts,attendance:attendance.map(({invoices,...row})=>row),overview:crossOverview(snapshot,events)});
  }
  if(['operations','sales','owner','finance'].includes(dataset)) {
    data.branches=branches.map(({profit,margin,...row})=>role==='owner'?{...row,profit,margin}:row);
  }
  if(['owner','sales','finance'].includes(dataset)) {
    const {profit,margin,net,expense,cost,...commercial}=sales;
    data.sales=role==='owner'?sales:commercial;
    data.trend=trend;
    data.rows=rows.slice(offset,offset+30).map(({cost,expense,...r})=>role==='owner'?{...r,cost,expense}:r);
    data.total=rows.length;
  }
  if(['priorities','replenishment'].includes(dataset)) data.alerts=alerts;
  if(dataset==='people') data.attendance=attendance;
  if(dataset==='erp') data.sync=sync;
  if(dataset==='mcp') data.tools=toolList;
  const module=scopedModule(dataset,snapshot,events,role,query);
  if(module){
    const term=query.trim().toLowerCase();
    let records=term?module.records.filter(row=>Object.values(row).some(v=>String(v).toLowerCase().includes(term))):module.records;
    if(sort&&module.columns.some(([key])=>key===sort.replace(/^-/,'') && key in (records[0]??{}))){
      const key=sort.replace(/^-/,'');
      const direction=sort.startsWith('-')?-1:1;
      records=[...records].sort((a,b)=>direction*(typeof a[key]==='number'&&typeof b[key]==='number'?a[key]-b[key]:String(a[key]).localeCompare(String(b[key]))));
    }
    data.module={...module,total:records.length,records:records.slice(offset,offset+30)};
  }
  return data;
}
async function readEvents(db) {
  const result=await db.prepare('SELECT * FROM demo_events ORDER BY rowid DESC').all();
  return result.results.map(e=>({...e,payload:JSON.parse(e.payload)}));
}
const addEvent=(db,id,kind,data)=>db.prepare('INSERT OR IGNORE INTO demo_events (id,kind,payload) VALUES (?,?,?)').bind(id,kind,JSON.stringify(data)).run();
function authority(account,branch,period) {
  if(!['all','0','1','2','3','4'].includes(branch)||!['today','week','lastMonth','month','quarter','year'].includes(period)) return null;
  return account.branch===null||branch===String(account.branch)?{role:account.role,branch,period}:null;
}
async function change(request,db,account,events,snapshot) {
  if(!sameOrigin(request)) return denied();
  const role=account.role;
  const {action,key,value,branch,assignee,due}=await request.json();
  const ids=snapshot.scope.map(n=>names.indexOf(n));
  const actor=account.id;
  if(action==='profile'){
    if(typeof value!=='string'||value.trim().length<2||value.trim().length>60) return reply({error:'Enter a name between 2 and 60 characters.'},400);
    await addEvent(db,crypto.randomUUID(),'profile',{account:account.id,name:value.trim(),actor});
    return reply({message:'Profile updated.',name:value.trim()});
  }
  if(action==='transfer') {
    if(!['owner','operations','branch'].includes(role)) return denied();
    const a=snapshot.alerts.find(a=>a.key===key&&!a.approved&&a.from>=0);
    if(!a) return reply({error:'The transfer is no longer eligible.'},409);
    await addEvent(db,'transfer-'+a.key,'transfer',{key:a.key,i:a.i,from:a.from,to:a.branch,qty:a.qty,actor});
    return reply({message:'Transfer approved and received in the simulation.'});
  }
  if(action==='task-create'||action==='task-done'){
    if(!pageAccess[role].includes('tasks')) return denied();
    if(action==='task-done'){
      const allowed=scopedModule('tasks',snapshot,events,role,'').records;
      if(!allowed.some(r=>r.id===key&&r.status==='Open')) return reply({error:'Open task not found.'},404);
      await addEvent(db,'complete-'+key,action,{key,actor});
    }else{
      if(!ids.includes(branch)||typeof value!=='string'||!value.trim()||value.length>120||typeof due!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(due)||!employees.some(e=>e.id===assignee&&e.branch===branch)) return reply({error:'Supply a task, assigned branch, matching employee and due date.'},400);
      if(role==='warehouse') return denied();
      await addEvent(db,'TSK-'+crypto.randomUUID().slice(0,8),action,{branch,title:value.trim(),due,assignee,priority:'Normal',actor});
    }
    return reply({message:action==='task-done'?'Task completed.':'Task created.'});
  }
  if(action==='receipt'){
    if(!pageAccess[role].includes('shipments')) return denied();
    const order=shipmentsFor(events,ids).find(s=>s.id===key&&s.status!=='Received');
    if(!order) return reply({error:'Open purchase order not found.'},404);
    const p=catalogue.find(p=>p.sku===order.part);
    await addEvent(db,'receipt-'+key,action,{key,i:p.i,branch:order.branch,qty:order.qty,actor});
    return reply({message:'Purchase order received and stock updated.'});
  }
  if(action==='reorder'){
    if(!pageAccess[role].includes('reorder')) return denied();
    const a=snapshot.alerts.find(a=>a.key===key&&!a.approved&&a.from<0);
    if(!a) return reply({error:'Purchase recommendation no longer eligible.'},409);
    await addEvent(db,'reorder-'+key,action,{key,branch:a.branch,qty:a.qty,i:a.i,actor});
    return reply({message:'Purchase request recorded.'});
  }
  if(action==='quality-fix'){
    if(!pageAccess[role].includes('quality')) return denied();
    if(!checksFor(events,ids,snapshot.rows).some(r=>r.id===key&&r.status==='Review')) return reply({error:'Open validation check not found.'},404);
    await addEvent(db,'quality-'+key,action,{key,actor});
    return reply({message:'Check marked as reviewed.'});
  }
  if(role!=='owner') return denied();
  if(action==='price'||action==='budget'){
    if(!Number.isSafeInteger(value)||value<1||value>1e10) return reply({error:'Enter a valid AED amount.'},400);
    if(action==='price'&&!catalogue.some(p=>p.sku===key)) return reply({error:'Part not found.'},404);
    if(action==='budget'&&!ids.includes(branch)) return denied();
    await addEvent(db,crypto.randomUUID(),action,{key,branch,value,from:snapshot.from,to:snapshot.to,actor});
    return reply({message:action==='price'?'Price updated.':'Budget updated.'});
  }
  if(action==='access'){
    if(key==='owner'||!Object.hasOwn(accounts,key)||typeof value!=='boolean'||(accounts[key].role==='branch'&&(!Number.isInteger(branch)||branch<0||branch>4))) return reply({error:'Invalid account assignment.'},400);
    await addEvent(db,crypto.randomUUID(),action,{account:key,disabled:value,branch:accounts[key].role==='branch'?branch:accounts[key].branch,actor});
    await db.prepare('DELETE FROM demo_sessions WHERE account = ?').bind(key).run();
    return reply({message:'Account updated and existing sessions revoked.'});
  }
  if(action==='setting'){
    if(!['Daily','Weekly','Monthly','Off'].includes(value)) return reply({error:'Invalid digest preference.'},400);
    await addEvent(db,crypto.randomUUID(),action,{key:'digest',value,actor});
    return reply({message:'Digest preference saved.'});
  }
  if(action==='reset') {
    if(key!=='confirm-reset') return reply({error:'Confirm the demo reset.'},400);
    await db.prepare('DELETE FROM demo_events').run();
    return reply({message:'Demo reset to deterministic opening records.'});
  }
  if(action==='sale') {
    const base=baseDay(0,0);
    await addEvent(db,crypto.randomUUID(),'sale',{...base,revenue:745000,cost:518000,invoices:18,target:0,expense:0,lost:0,quotes:0,source:'Incremental ERP sales batch',actor});
    return reply({message:'Synthetic sales queued in the ERP source layer.'});
  }
  if(action==='fail'||action==='recover') {
    await addEvent(db,crypto.randomUUID(),action,{actor});
    return reply({message:action==='fail'?'Simulated ERP disconnected.':'Simulated ERP connection restored.'});
  }
  if(action==='sync') {
    if(snapshot.sync.isFailed) return reply({error:'ERP unavailable. Restore the simulation connection, then retry.'},409);
    const synced=new Set(events.filter(e=>e.kind==='sync').flatMap(e=>e.payload.ids));
    const ids=events.filter(e=>e.kind==='sale'&&!synced.has(e.id)).map(e=>e.id);
    await addEvent(db,crypto.randomUUID(),'sync',{ids,count:ids.length,actor});
    return reply({message:ids.length+' new source records imported.'});
  }
  return reply({error:'Unknown action.'},400);
}
async function mcp(request,env) {
  if(request.method!=='POST') return new Response(null,{status:405,headers:{allow:'POST'}});
  const message=await request.json();
  const respond=(result,error)=>reply({jsonrpc:'2.0',id:message.id??null,...(error?{error}:{result})});
  if(message.method==='server/discover') return respond({supportedVersions:['2026-07-28'],capabilities:{tools:{}}});
  if(message.method==='initialize') return respond({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'al-amoudi-control-centre',version:'1.0.0'}});
  if(message.method==='notifications/initialized') return new Response(null,{status:202});
  if(message.method==='ping') return respond({});
  if(message.method==='tools/list') return respond({tools:toolList});
  if(message.method!=='tools/call') return respond(null,{code:-32601,message:'Method not found'});
  if(!request.headers.get('oai-authenticated-user-id')) return respond(null,{code:-32001,message:'Authenticated Sites identity required'});
  const def=Object.hasOwn(toolDefs,message.params?.name)&&toolDefs[message.params.name];
  const input=message.params?.arguments??{};
  const scope=authority(accounts.owner,input.branch??'all',input.period??'month');
  if(!def||!scope||Object.keys(input).some(k=>!['branch','period','query'].includes(k))||typeof(input.query??'')!=='string'||(input.query??'').length>100) return respond(null,{code:-32602,message:'Invalid tool or arguments'});
  const events=await readEvents(env.DB);
  const result=payload(def[0],model(events,scope.branch,scope.period,'owner'),input.query??'','owner',0,events);
  return respond({content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result});
}
async function handleRequest(request,env) {
 try {
  const url=new URL(request.url);
  if(url.pathname==='/api/app-config'&&request.method==='GET') return reply(await getAppConfig(env.DB));
  if(url.pathname==='/api/admin/config') return await adminConfig(request,env);
  if(url.pathname==='/api/admin') return await adminApi(request,env);
  if(url.pathname==='/mcp') return await mcp(request,env);
  if(request.method==='GET' && Object.hasOwn(assets,url.pathname)) return new Response(assets[url.pathname][1],{headers:{'content-type':assets[url.pathname][0],'x-content-type-options':'nosniff','cache-control':'no-cache','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'"}});
  if(!['/api/data','/api/action','/api/session','/api/login','/api/demo-login','/api/logout','/api/invoices'].includes(url.pathname)) return reply({error:'Not found.'},404);
  const events=await readEvents(env.DB);
  if(url.pathname==='/api/login'&&request.method==='POST') return await login(request,env.DB,events);
  if(url.pathname==='/api/demo-login'&&request.method==='POST') return await demoLogin(request,env.DB,events);
  const account=await currentAccount(request,env.DB,events);
  if(url.pathname==='/api/session'&&request.method==='GET') return reply({account});
  if(!account) return reply({error:'Sign in to access this demonstration.'},401);
  if(url.pathname==='/api/logout'&&request.method==='POST'&&sameOrigin(request)) {
    await env.DB.prepare('DELETE FROM demo_sessions WHERE token_hash = ?').bind(await sha(tokenFrom(request))).run();
    return sessionReply({message:'Signed out.'});
  }
  const role=account.role, branch=url.searchParams.get('branch')??(account.branch==null?'all':String(account.branch)), period=url.searchParams.get('period')??'month';
  if(!authority(account,branch,period)) return denied();
  const snapshot=model(events,branch,period,role,account.employee);
  if(url.pathname==='/api/action'&&request.method==='POST') return await change(request,env.DB,account,events,snapshot);
  if(url.pathname==='/api/invoices'&&request.method==='GET'){
    if(!pageAccess[role].includes('sales')) return denied();
    const key=url.searchParams.get('key')??'';
    const match=key.match(/^(.*)-INV-(\d+)$/);
    const row=snapshot.rows.find(r=>r.id===(match?.[1]??key));
    if(!row) return reply({error:'Source sale was not found in your current scope.'},404);
    const start=match?Number(match[2])-1:0;
    if(start<0||start>=row.invoices) return reply({error:'Invoice not found.'},404);
    const records=Array.from({length:match?1:row.invoices},(_,i)=>{
      const {cost,lines,...sale}=invoice(row,start+i);
      return role==='owner'?{...sale,cost,lines}:{...sale,lines:lines.map(({cost,...item})=>item)};
    });
    return reply({records,from:snapshot.from,to:snapshot.to,synthetic:true});
  }
  if(url.pathname!=='/api/data'||request.method!=='GET') return reply({error:'Method not allowed.'},405);
  const page=url.searchParams.get('page')??account.home;
  if(!pageAccess[role].includes(page)) return denied();
  if(page==='tasks'&&url.searchParams.get('directory')==='1') return reply({directory:employees.filter(e=>snapshot.scope.includes(names[e.branch])).map(({id,name})=>({id,name}))});
  const offset=Number(url.searchParams.get('offset')??'0');
  if(!Number.isSafeInteger(offset)||offset<0) return reply({error:'Invalid page offset.'},400);
  return reply({...payload(page,snapshot,(url.searchParams.get('q')??'').slice(0,100),role,offset,events,url.searchParams.get('sort')??''),isFailed:snapshot.sync.isFailed});
 } catch(error) {
  console.error(error.message);
  return reply({error:'The demonstration service could not process the request.'},500);
 }
}
export default {async fetch(request,env) {
 const started=Date.now();
 const response=await handleRequest(request,env);
 await logRequest(request,env,response,Date.now()-started);
 return response;
}};
