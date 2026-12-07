import worker from '../dist/server/index.js';
import {connectNeon,initialize} from '../deployment/neon-adapter.mjs';
export const config={api:{bodyParser:false}};
let ready;
async function database(){
 if(!process.env.DATABASE_URL)throw Error('DATABASE_URL is not configured');
 if(!ready){const db=connectNeon(process.env.DATABASE_URL);ready=initialize(db).then(()=>db).catch(err=>{ready=null;throw err;});}
 return ready;
}
export default async function handler(req,res){
 try{
  const headers=new Headers();for(const [k,v] of Object.entries(req.headers)){if(v!==undefined&&!k.toLowerCase().startsWith('oai-authenticated-'))headers.set(k,Array.isArray(v)?v.join(', '):v);}
  const host=headers.get('x-forwarded-host')?.split(',')[0]?.trim()||headers.get('host');
  const protocol=headers.get('x-forwarded-proto')?.split(',')[0]?.trim()||'https';
  const url=new URL(req.url,`${protocol}://${host}`);
  // The Sites identity header is not an authentication mechanism on Vercel.
  if(url.pathname==='/mcp')return res.status(503).json({error:'MCP is unavailable on this deployment until separate authentication is configured.'});
  const chunks=[];if(!['GET','HEAD'].includes(req.method))for await(const chunk of req)chunks.push(chunk);
  const request=new Request(url,{method:req.method,headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})});
  const response=await worker.fetch(request,{DB:await database(),ADMIN_ACCESS_KEY:process.env.ADMIN_ACCESS_KEY});
  res.statusCode=response.status;response.headers.forEach((value,key)=>res.setHeader(key,value));res.end(Buffer.from(await response.arrayBuffer()));
 }catch(error){console.error('Vercel request failed:',error.message);res.status(503).json({error:'The demonstration service is not configured or temporarily unavailable.'});}
}
