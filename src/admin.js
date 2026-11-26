// Operational telemetry deliberately excludes request bodies, query strings, cookies and IP addresses.
const telemetrySchema = 'CREATE TABLE IF NOT EXISTS operational_logs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, route TEXT NOT NULL, method TEXT NOT NULL, status INTEGER NOT NULL, duration_ms INTEGER NOT NULL, account TEXT, country TEXT, scope TEXT)';
async function logRequest(request, env, response, duration) {
 try {
  const url=new URL(request.url);
  if(!url.pathname.startsWith('/api/') && url.pathname!=='/mcp') return;
  await env.DB.prepare(telemetrySchema).run();
  const token=tokenFrom(request);
  let account=null;
  if(token){const rows=await env.DB.prepare('SELECT account FROM demo_sessions WHERE token_hash = ? AND expires_at > ?').bind(await sha(token),Date.now()).all(); account=rows.results[0]?.account??null;}
  const country=request.cf?.country ?? request.headers.get('cf-ipcountry');
  const page=url.searchParams.get('page');
  const scope=page && /^[a-z]{1,30}$/.test(page)?page:null;
  await env.DB.prepare('INSERT INTO operational_logs (id,created_at,route,method,status,duration_ms,account,country,scope) VALUES (?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),new Date().toISOString(),url.pathname,request.method,response.status,Math.round(duration),account, /^[A-Z]{2}$/.test(country??'')?country:null,scope).run();
 } catch(e) { console.error('Telemetry write failed:',e.message); }
}
async function adminApi(request,env){
 if(request.method!=='GET') return reply({error:'Method not allowed.'},405);
 const key=request.headers.get('x-admin-key')??'';
 if(!env.ADMIN_ACCESS_KEY || key.length>256 || await sha(key)!==await sha(env.ADMIN_ACCESS_KEY)) return reply({error:'Administrator access denied.'},403);
 try {
  await env.DB.prepare(telemetrySchema).run();
  const logs=(await env.DB.prepare('SELECT created_at,route,method,status,duration_ms,account,country,scope FROM operational_logs ORDER BY created_at DESC LIMIT 200').all()).results;
  const events=(await env.DB.prepare('SELECT COUNT(*) AS count FROM demo_events').all()).results[0].count;
  return reply({synthetic:true,logs,events,config:await getAppConfig(env.DB),retention:'Latest 200 displayed; database records require periodic deletion.',limitations:['Role names are shared demo identities, not verified people.','Country is approximate and may be unavailable.','Only API and MCP requests are recorded; requests before enabling logging are not included.','The Wisdom ERP connection is simulated.']});
 } catch(error) { console.error('Admin query failed:',error.message); return reply({error:'Unable to read operational records.'},500); }
}
