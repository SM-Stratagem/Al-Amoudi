import {mkdir,readFile,writeFile,cp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from './components/ui/button.mjs';

const controls = {
  'menu-close': ['Close', {'aria-label':'Close navigation'}],
  notifications: ['Priority alerts'],
  'sign-out': ['Sign out'],
  'sidebar-collapse': ['◧ Collapse', {'aria-label':'Collapse sidebar','aria-controls':'sidebar','aria-expanded':true}],
  menu: ['Menu', {'aria-label':'Open navigation','aria-controls':'sidebar','aria-expanded':false}],
};
let html = await readFile('src/index.html','utf8');
const favicon = (await readFile('src/assets/favicon.png')).toString('base64');
html = html.replace('</head>', '<link rel="icon" type="image/png" href="data:image/png;base64,'+favicon+'"></head>');
for (const [id,[label,props]] of Object.entries(controls)) {
  html = html.replace('<!--'+id+'-->',renderToStaticMarkup(createElement(Button,{id,...props},label)));
}
const client = await build({entryPoints:['src/app.js'],bundle:true,format:'esm',minify:true,write:false});
const adminClient=await readFile('src/admin-client.js','utf8');
const mainCss=await readFile('src/style.css','utf8');
const adminCss=await readFile('src/admin.css','utf8');
const version=content=>createHash('sha256').update(content).digest('hex').slice(0,12);
html=html.replace('/app.js"','/app.js?v='+version(client.outputFiles[0].text)+'"').replace('/style.css"','/style.css?v='+version(mainCss)+'"');
const adminHtml=(await readFile('src/admin.html','utf8')).replace('/admin.js"','/admin.js?v='+version(adminClient)+'"').replace('/admin.css"','/admin.css?v='+version(adminCss)+'"');
const assets = {
  '/': ['text/html; charset=utf-8',html],
  '/style.css': ['text/css; charset=utf-8',mainCss],
  '/admin': ['text/html; charset=utf-8',adminHtml],
  '/admin.css': ['text/css; charset=utf-8',adminCss],
  '/admin.js': ['text/javascript; charset=utf-8',adminClient],
  '/app.js': ['text/javascript; charset=utf-8',client.outputFiles[0].text],
};
await mkdir('dist/server',{recursive:true});
await mkdir('dist/.openai',{recursive:true});
await cp('.openai/hosting.json','dist/.openai/hosting.json');
const modules=await Promise.all(['model','auth','modules','app-config','admin','server'].map(file=>readFile('src/'+file+'.js','utf8')));
await writeFile('dist/server/index.js','const assets='+JSON.stringify(assets)+';\n'+modules.join('\n'));
