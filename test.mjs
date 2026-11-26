import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from './dist/server/index.js';

const sql=new DatabaseSync(':memory:');
for(const file of ['0001_demo','0002_sessions']) sql.exec(readFileSync('drizzle/'+file+'.sql','utf8'));
const DB={prepare(statement){
 const query=sql.prepare(statement);
 let args=[];
 const bindable={bind(...v){args=v;return bindable;},async all(){return {results:query.all(...args)};},async run(){return query.run(...args);}};
 return bindable;
}};
const origin='https://demo.test';
const call=(path,options)=>worker.fetch(new Request(origin+path,options),{DB});
const post=(path,value,cookie)=>call(path,{method:'POST',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(value)});
async function signIn(user,code,home){
 const response=await post('/api/login',{user,code});
 assert.equal(response.status,200);
 assert.equal((await response.json()).home,home);
 return response.headers.get('set-cookie').split(';')[0];
}
assert.equal((await call('/')).status,200);
assert.equal((await call('/api/data')).status,401);
assert.equal((await post('/api/login',{user:'owner',code:'wrong'})).status,401);
const owner=await signIn('owner','AAM-Owner-2864','owner');
const ops=await signIn('operations','AAM-Ops-7135','operations');
const sales=await signIn('sales','AAM-Sales-4908','sales');
const branch=await signIn('branch','AAM-Deira-6251','sales');
const sharjah=await signIn('sharjah','AAM-Sharjah-8342','sales');
const employee=await signIn('employee','AAM-Employee-3752','people');
const warehouse=await signIn('warehouse','AAM-Warehouse-5826','stock');
const api=(route='',cookie=owner)=>call('/api/data?'+route,{headers:{cookie}});
const get=(route='',cookie=owner)=>api(route,cookie).then(async r=>{assert.equal(r.status,200,await r.clone().text());return r.json()});
const action=(action,key,cookie=owner,values={})=>post('/api/action',{action,key,...values},cookie);
const base=await get();
assert.equal(base.branches.length,5);
assert.equal(base.inventory.active,12500);
assert.equal(base.sales.revenue,base.branches.reduce((a,b)=>a+b.revenue,0));
assert.equal(base.sales.revenue-base.sales.cost,base.sales.profit);
assert.equal(base.inventory.valuation,base.inventory.bins.reduce((a,b)=>a+b,0));
assert.equal((await api('page=operations&branch=1&role=owner',branch)).status,403);
assert.equal((await api('page=finance&role=owner',branch)).status,403);
assert.equal((await api('page=owner&role=owner',ops)).status,403);
assert.equal((await api('page=operations',sales)).status,403);
assert.equal((await get('page=sales',sharjah)).branches[0].branch,2);
assert.equal((await get('',employee)).attendance[0].id,'EMP-002');
assert.ok((await get('',warehouse)).stock.length);
for(const page of ['tasks','shipments','suppliers','reorder','availability','ageing','customers','compare','prices','budgets','missed','supply','map','trends','returns','quality','team','locations','settings','status','audit']){
 const r=await get('page='+page);
 assert.ok(r.module.columns.length);
}
const row=base.rows[0];
const getInvoices=(key,cookie=owner)=>call('/api/invoices?'+new URLSearchParams({key}),{headers:{cookie}});
const docs=(await (await getInvoices(row.id)).json()).records;
assert.equal(docs.reduce((total,d)=>total+d.net,0),row.revenue);
assert.ok(docs.every(d=>d.lines.reduce((total,l)=>total+l.net,0)===d.net));
assert.equal((await getInvoices(base.rows.find(r=>r.branch===1).id,branch)).status,404);
assert.equal((await get('page=customers',sales)).module.total,3500);
const part=async key=>(await get('page=stock&q='+key)).stock[0].locations.map(l=>l.quantity);
const before=await part('AA-00001');
assert.equal((await action('transfer','AA-00001-0',branch)).status,200);
const after=await part('AA-00001');
assert.equal(before.reduce((a,b)=>a+b,0),after.reduce((a,b)=>a+b,0));
assert.ok(after[0]>before[0]&&after[1]<before[1]);
assert.equal((await action('task-create','',branch,{branch:0,value:'Verify synthetic ledger',assignee:'EMP-001',due:'2026-11-18'})).status,200);
const task=(await get('page=tasks&q=Verify synthetic ledger',branch)).module.records[0];
assert.equal((await action('task-done',task.id,branch)).status,200);
assert.equal((await get('page=tasks&q=Verify synthetic ledger',branch)).module.records[0].status,'Complete');
const shipment=(await get('page=shipments',branch)).module.records[0];
const opening=(await part(shipment.part))[0];
assert.equal((await action('receipt',shipment.id,branch)).status,200);
assert.equal((await part(shipment.part))[0]-opening,shipment.qty);
assert.equal((await action('receipt',shipment.id,branch)).status,404);
assert.equal((await action('price','AA-00001',owner,{value:15000})).status,200);
assert.equal((await get('page=prices&q=AA-00001')).module.records[0].retail,15000);
assert.equal((await action('budget','BR-01',owner,{branch:0,value:90000000})).status,200);
assert.equal((await get('page=budgets&branch=0')).module.records[0].target,90000000);
assert.equal((await get('branch=0')).sales.target,(await get('page=budgets&branch=0')).module.records[0].achievement);
const check=(await get('page=quality')).module.records.find(r=>r.status==='Review');
assert.equal((await action('quality-fix',check.id,ops)).status,200);
assert.equal((await get('page=quality&q='+check.id)).module.records[0].status,'Passed');
assert.equal((await action('access','sharjah',owner,{value:false,branch:3})).status,200);
assert.equal((await api('',sharjah)).status,401);
const reassigned=await signIn('sharjah','AAM-Sharjah-8342','sales');
assert.equal((await get('',reassigned)).branches[0].branch,3);
assert.equal((await action('sale')).status,200);
assert.equal((await get()).sales.revenue,base.sales.revenue);
await action('fail');
assert.equal((await action('sync')).status,409);
await action('recover');
assert.equal((await action('sync')).status,200);
const imported=(await get()).sales.revenue;
assert.ok(imported>base.sales.revenue);
await action('sync');
assert.equal((await get()).sales.revenue,imported);
const rpc=(method,params,auth=true)=>call('/mcp',{method:'POST',headers:{'content-type':'application/json',...(auth?{'oai-authenticated-user-id':'demo-owner'}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}).then(r=>r.json());
assert.equal((await rpc('server/discover')).result.supportedVersions.length,1);
assert.equal((await rpc('tools/list')).result.tools.length,12);
assert.ok((await rpc('tools/call',{name:'get_business_overview'},false)).error);
assert.equal((await rpc('tools/call',{name:'get_business_overview'})).result.structuredContent.sales.revenue,imported);
await action('reset','confirm-reset');
assert.deepEqual(await part('AA-00001'),before);
assert.equal((await get()).sales.revenue,base.sales.revenue);
await post('/api/logout',{},branch);
assert.equal((await api('',branch)).status,401);
console.log('Pass: seven account logins, server-scoped routes, 21 data modules, invoice reconciliation, task workflow, receipts, transfer, prices, budgets, data quality, role reassignment, ERP retry and reset, and MCP.');

const landing=await (await call('/')).text();
assert.equal((landing.match(/data-login=/g)??[]).length,7);
assert.equal((landing.match(/Powered by SM-Stratagem/g)??[]).length,2);
assert.equal((await post('/api/demo-login',{user:'owner'})).status,200);
assert.equal((await call('/api/demo-login',{method:'POST',headers:{origin:'https://other.test','content-type':'application/json'},body:JSON.stringify({user:'owner'})})).status,403);
const choose=(user,cookie)=>call('/api/demo-login',{method:'POST',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify({user})});
let prior;
for(const [user,home] of [['owner','owner'],['operations','operations'],['sales','sales'],['branch','sales'],['sharjah','sales'],['employee','people'],['warehouse','stock']]) {
 const response=await choose(user,prior);
 assert.equal(response.status,200,user);
 assert.equal((await response.json()).home,home);
 if(prior) assert.equal((await api('',prior)).status,401);
 prior=response.headers.get('set-cookie').split(';')[0];
 assert.equal((await api('',prior)).status,200);
}
assert.equal((await choose('unknown')).status,404);
await action('access','sharjah',owner,{value:true,branch:2});
assert.equal((await choose('sharjah')).status,403);
console.log('Pass: all seven role buttons, session rotation, disabled-account enforcement, public access, cross-origin protection and updated branding.');

const profileSession=await signIn('branch','AAM-Deira-6251','sales');
assert.equal((await action('profile','',profileSession,{value:'Branch Demo Manager'})).status,200);
assert.equal((await call('/api/session',{headers:{cookie:profileSession}}).then(r=>r.json())).account.name,'Branch Demo Manager');
assert.equal((await action('profile','',profileSession,{value:' '})).status,400);
assert.equal((await call('/api/session',{headers:{cookie:owner}}).then(r=>r.json())).account.name,'Maha Al Noor');
console.log('Pass: profile changes persist per account and invalid names are rejected.');

const adminEnv={DB,ADMIN_ACCESS_KEY:'unit-test-long-random-admin-key'};
const admin=(key,method='GET')=>worker.fetch(new Request(origin+'/api/admin',{method,headers:key?{'x-admin-key':key}:{}}),adminEnv);
assert.equal((await admin()).status,403);
assert.equal((await admin('incorrect')).status,403);
assert.equal((await admin('unit-test-long-random-admin-key','POST')).status,405);
const adminResult=await admin('unit-test-long-random-admin-key');
assert.equal(adminResult.status,200);
const adminData=await adminResult.json();
assert.ok(adminData.logs.some(x=>x.route==='/api/data'));
assert.ok(adminData.logs.every(x=>!Object.hasOwn(x,'ip')&&!Object.hasOwn(x,'query')));
assert.equal((await call('/admin')).status,200);
console.log('Pass: admin access, telemetry and credential redaction.');

const configRequest=(payload,access='unit-test-long-random-admin-key',site=origin)=>worker.fetch(new Request(origin+'/api/admin/config',{method:'POST',headers:{origin:site,'content-type':'application/json','x-admin-key':access},body:JSON.stringify(payload)}),adminEnv);
const sampleConfig={brand:'Al Amoudi Test',subtitle:'Operations',navLabels:{stock:'Parts Finder'}};
assert.equal((await configRequest(sampleConfig,'wrong')).status,403);
assert.equal((await configRequest(sampleConfig,undefined,'https://other.test')).status,403);
assert.equal((await configRequest({...sampleConfig,navLabels:{unknown:'No'}})).status,400);
assert.equal((await configRequest({...sampleConfig,brand:''})).status,400);
assert.equal((await configRequest(sampleConfig)).status,200);
const publicConfig=await (await call('/api/app-config')).json();
assert.equal(publicConfig.brand,'Al Amoudi Test');assert.equal(publicConfig.navLabels.stock,'Parts Finder');
assert.equal((await api('page=finance',ops)).status,403);
assert.equal((await configRequest({brand:'Al Amoudi',subtitle:'Control Centre',navLabels:{}})).status,200);
console.log('Pass: protected application settings, validation, persistence and unchanged role access.');

await action('reset','confirm-reset',owner);
for (const id of ['owner','operations','sales','branch','sharjah','employee','warehouse']) {
 const login=await post('/api/demo-login',{user:id});assert.equal(login.status,200,id);
 const session=await login.json(),cookie=login.headers.get('set-cookie').split(';')[0];
 const branchScope=session.branch===null?'all':String(session.branch);
 for(const page of session.pages){
  const response=await api('page='+encodeURIComponent(page)+'&branch='+branchScope,cookie);
  assert.equal(response.status,200,id+' / '+page+': '+await response.clone().text());
  const body=await response.json();assert.equal(body.synthetic,true,id+' / '+page);
 }
}
console.log('Pass: every allowed screen endpoint loads for all seven demo roles.');
