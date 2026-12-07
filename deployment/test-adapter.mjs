import assert from 'node:assert/strict';
import {translateStatement,createAdapter,schema} from './neon-adapter.mjs';
assert.equal(translateStatement('SELECT * FROM demo_events ORDER BY rowid DESC'),'SELECT * FROM demo_events ORDER BY sequence_id DESC');
assert.equal(translateStatement('INSERT OR IGNORE INTO demo_events (id,kind,payload) VALUES (?,?,?)'),'INSERT INTO demo_events (id,kind,payload) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING');
let captured;const db=createAdapter(async(sql,args)=>{captured={sql,args};return [{count:'42'}]});
assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM demo_events WHERE kind = ?').bind('sale').all()).results[0].count,42);
assert.deepEqual(captured,{sql:'SELECT COUNT(*) AS count FROM demo_events WHERE kind = $1',args:['sale']});
assert.ok(schema.some(s=>s.includes('expires_at BIGINT')));
console.log('Pass: Neon SQL adapter, parameters and schema.');
