const configDefaults={brand:'Al Amoudi',subtitle:'Control Centre',navLabels:{}};
const configTable='CREATE TABLE IF NOT EXISTS app_configuration (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL, updated_at TEXT NOT NULL)';
async function getAppConfig(db){
 await db.prepare(configTable).run();
 const row=(await db.prepare('SELECT value, updated_at FROM app_configuration WHERE id = 1').all()).results[0];
 if(!row)return {...configDefaults,updatedAt:null};
 try{return {...configDefaults,...JSON.parse(row.value),updatedAt:row.updated_at};}catch{return {...configDefaults,updatedAt:null};}
}
function validateAppConfig(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['brand','subtitle','navLabels'].includes(k)))throw Error('Invalid settings.');
 const clean=s=>typeof s==='string'&&s.trim().length>=1&&s.trim().length<=45&&!/[\u0000-\u001f\u007f]/.test(s);
 if(!clean(body.brand)||!clean(body.subtitle))throw Error('Brand and subtitle must contain 1–45 characters.');
 if(!body.navLabels||typeof body.navLabels!=='object'||Array.isArray(body.navLabels))throw Error('Invalid screen labels.');
 const allowed=new Set(Object.values(pageAccess).flat());const navLabels={};
 for(const [id,label] of Object.entries(body.navLabels)){if(!allowed.has(id)||!clean(label))throw Error('Invalid screen label.');navLabels[id]=label.trim();}
 return {brand:body.brand.trim(),subtitle:body.subtitle.trim(),navLabels};
}
async function adminConfig(request,env){
 if(request.method!=='POST')return reply({error:'Method not allowed.'},405);
 const key=request.headers.get('x-admin-key')??'';
 if(!env.ADMIN_ACCESS_KEY||key.length>256||await sha(key)!==await sha(env.ADMIN_ACCESS_KEY))return reply({error:'Administrator access denied.'},403);
 if(!sameOrigin(request))return denied();
 try{
  const raw=await request.text();if(raw.length>8192)return reply({error:'Settings are too large.'},413);
  let config;try{config=validateAppConfig(JSON.parse(raw));}catch{return reply({error:'Invalid settings. Check names and screen labels.'},400);}
  await env.DB.prepare(configTable).run();
  const updatedAt=new Date().toISOString();
  await env.DB.prepare('INSERT INTO app_configuration (id,value,updated_at) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(JSON.stringify(config),updatedAt).run();
  return reply({...config,updatedAt});
 }catch(e){console.error('Configuration save failed:',e.message);return reply({error:'Could not save settings.'},500);}
}
