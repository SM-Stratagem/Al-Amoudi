const accounts = {
 owner:{name:'Maha Al Noor',label:'Business Owner',role:'owner',branch:null,code:'AAM-Owner-2864'},
 operations:{name:'Kareem Haddad',label:'Operations Manager',role:'operations',branch:null,code:'AAM-Ops-7135'},
 sales:{name:'Nadia Nasser',label:'Sales Manager',role:'commercial',branch:null,code:'AAM-Sales-4908'},
 branch:{name:'Amina Haddad',label:'Branch Manager · Deira',role:'branch',branch:0,code:'AAM-Deira-6251'},
 sharjah:{name:'Farah Karim',label:'Branch Manager · Sharjah',role:'branch',branch:2,code:'AAM-Sharjah-8342'},
 employee:{name:'Omar Haddad',label:'Sales Employee · Deira',role:'employee',branch:0,employee:'EMP-002',code:'AAM-Employee-3752'},
 warehouse:{name:'Hassan Haddad',label:'Warehouse Employee · Deira',role:'warehouse',branch:0,employee:'EMP-014',code:'AAM-Warehouse-5826'}
};
const homes={owner:'owner',operations:'operations',commercial:'sales',branch:'sales',employee:'people',warehouse:'stock'};
const sha=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
const publicAccount=(id,account)=>({id,name:account.name,label:account.label,role:account.role,branch:account.branch,employee:account.employee,home:homes[account.role],pages:pageAccess[account.role]});
const tokenFrom=request=>request.headers.get('cookie')?.match(/(?:^|;\s*)aa_session=([a-f0-9-]{72})(?:;|$)/)?.[1];
async function currentAccount(request,db,events){
 const token=tokenFrom(request);
 if(!token) return null;
 const row=(await db.prepare('SELECT account FROM demo_sessions WHERE token_hash = ? AND expires_at > ?').bind(await sha(token),Date.now()).all()).results[0];
 if(!row||!Object.hasOwn(accounts,row.account)) return null;
 const account=accountFor(row.account,events);
 return account.disabled?null:publicAccount(row.account,account);
}
function accountFor(id,events){
 const base=accounts[id];
 const assignment=events.find(e=>e.kind==='access'&&e.payload.account===id)?.payload;
 const profile=events.find(e=>e.kind==='profile'&&e.payload.account===id)?.payload;
 return {...base,...(assignment?{branch:assignment.branch,disabled:assignment.disabled}:{}),...(profile?{name:profile.name}:{})};
}
function sessionReply(data,token='',age=0){
 return new Response(JSON.stringify(data),{headers:{'content-type':'application/json','cache-control':'no-store','set-cookie':'aa_session='+token+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+age}});
}
const sameOrigin=request=>request.headers.get('origin')===new URL(request.url).origin&&request.headers.get('content-type')?.startsWith('application/json');
async function login(request,db,events){
 if(!sameOrigin(request)) return denied();
 const {user,code}=await request.json();
 if(typeof user!=='string'||typeof code!=='string'||code.length>80||!Object.hasOwn(accounts,user)) return reply({error:'Invalid demo account or access code.'},401);
 const account=accountFor(user,events);
 if(account.disabled||await sha(code)!==await sha(account.code)) return reply({error:'Invalid demo account or access code.'},401);
 return createSession(request,db,user,account);
}
async function demoLogin(request,db,events){
 if(!sameOrigin(request)) return denied();
 const {user}=await request.json();
 if(typeof user!=='string'||!Object.hasOwn(accounts,user)) return reply({error:'Demo account not found.'},404);
 const account=accountFor(user,events);
 if(account.disabled) return reply({error:'This demo account is disabled.'},403);
 return createSession(request,db,user,account);
}
async function createSession(request,db,user,account){
 const previous=tokenFrom(request);
 if(previous) await db.prepare('DELETE FROM demo_sessions WHERE token_hash = ?').bind(await sha(previous)).run();
 const token=crypto.randomUUID()+crypto.randomUUID(), age=8*3600;
 await db.prepare('DELETE FROM demo_sessions WHERE expires_at <= ?').bind(Date.now()).run();
 await db.prepare('INSERT INTO demo_sessions (token_hash,account,expires_at) VALUES (?,?,?)').bind(await sha(token),user,Date.now()+age*1000).run();
 return sessionReply(publicAccount(user,account),token,age);
}
