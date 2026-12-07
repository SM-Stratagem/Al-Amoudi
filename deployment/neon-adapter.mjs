import { neon } from '@neondatabase/serverless';

// The application uses a small D1-compatible subset. Keep the translation explicit.
export function translateStatement(sql) {
 let converted=sql.replace('ORDER BY rowid DESC','ORDER BY sequence_id DESC');
 if(/^INSERT OR IGNORE INTO /i.test(converted)) converted=converted.replace(/^INSERT OR IGNORE INTO /i,'INSERT INTO ')+' ON CONFLICT DO NOTHING';
 let i=0;return converted.replace(/\?/g,()=>'$'+(++i));
}
export function createAdapter(query) {
 return {prepare(sql){let params=[];const execute=()=>query(translateStatement(sql),params);const stmt={bind(...args){params=args;return stmt;},async all(){const rows=await execute();return {results:rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,k==='count'?Number(v):v])))};},async run(){return execute();}};return stmt;}};
}
export function connectNeon(url) {
 const sql=neon(url);
 return createAdapter((statement,params)=>sql.query(statement,params));
}
export const schema=[
 `CREATE TABLE IF NOT EXISTS demo_events (sequence_id BIGSERIAL UNIQUE, id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS'))`,
 `CREATE TABLE IF NOT EXISTS demo_sessions (token_hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires_at BIGINT NOT NULL)`,
 `CREATE INDEX IF NOT EXISTS demo_sessions_expiry ON demo_sessions(expires_at)`,
 `CREATE TABLE IF NOT EXISTS app_configuration (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS operational_logs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, route TEXT NOT NULL, method TEXT NOT NULL, status INTEGER NOT NULL, duration_ms INTEGER NOT NULL, account TEXT, country TEXT, scope TEXT)`
];
export async function initialize(db){for(const statement of schema)await db.prepare(statement).run();}
