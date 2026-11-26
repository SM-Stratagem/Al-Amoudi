import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Candidate canonical columns; no assumption is made about vendor column names.
export const schemas={
 branches:{required:['company_id','branch_id','branch_name'],key:['company_id','branch_id']},
 products:{required:['company_id','product_id','sku','description','unit'],key:['company_id','product_id']},
 stock:{required:['company_id','warehouse_id','product_id','quantity','snapshot_at'],key:['company_id','warehouse_id','product_id','snapshot_at'],decimals:['quantity'],timestamps:['snapshot_at']},
 sales:{required:['company_id','branch_id','document_id','line_id','document_date','product_id','quantity','net_amount','currency','document_status'],key:['company_id','document_id','line_id'],decimals:['quantity','net_amount'],dates:['document_date']}
};
export function parseCsv(input){
 const text=input.replace(/^\uFEFF/,''); let rows=[],row=[],field='',quoted=false,closed=false;
 for(let i=0;i<text.length;i++){const c=text[i]; if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;} if(closed&&c!==','&&c!=='\n'&&c!=='\r')throw Error('Unexpected character after closing quote'); if(c==='"'){if(field)throw Error('Unexpected quote in CSV field');quoted=true;}else if(c===','){row.push(field);field='';closed=false;}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);rows.push(row);row=[];field='';closed=false;}else field+=c; }
 if(quoted)throw Error('Unclosed quoted CSV field');if(field||row.length||closed){row.push(field);rows.push(row);}return rows;
}
const validDate=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;const d=new Date(s+'T00:00:00Z');return !isNaN(d)&&d.toISOString().slice(0,10)===s;};
const validTimestamp=s=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(s)&&validDate(s.slice(0,10))&&!Number.isNaN(Date.parse(s));
export function validateCsv(dataset,input,mapping){
 const schema=schemas[dataset];if(!schema)throw Error('Unknown dataset');if(!mapping||typeof mapping!=='object'||Array.isArray(mapping))throw Error('Mapping must be an object');
 const rows=parseCsv(input);if(!rows.length)throw Error('Empty CSV');const header=rows.shift().map(h=>h.trim());if(header.some(x=>!x)||new Set(header).size!==header.length)throw Error('CSV headers must be non-empty and unique');
 for(const name of schema.required){if(typeof mapping[name]!=='string'||!header.includes(mapping[name]))throw Error('Missing mapped column: '+name);} if(new Set(schema.required.map(x=>mapping[x])).size!==schema.required.length)throw Error('Each required field must map to a different source column');
 const indexes=Object.fromEntries(schema.required.map(k=>[k,header.indexOf(mapping[k])]));let errors=[],seen=new Set();
 rows.forEach((row,i)=>{const line=i+2,issues=[];if(row.length!==header.length)issues.push('column_count');const v={};for(const key of schema.required){v[key]=(row[indexes[key]]??'').trim();if(!v[key])issues.push('missing:'+key);}for(const key of schema.decimals??[])if(v[key]&&!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v[key]))issues.push('invalid_decimal:'+key);for(const key of schema.dates??[])if(v[key]&&!validDate(v[key]))issues.push('invalid_date:'+key);for(const key of schema.timestamps??[])if(v[key]&&!validTimestamp(v[key]))issues.push('invalid_timestamp:'+key);if(dataset==='sales'&&v.currency&&!/^[A-Z]{3}$/.test(v.currency))issues.push('invalid_currency:currency');const composite=JSON.stringify(schema.key.map(k=>v[k]));if(schema.key.every(k=>v[k])){if(seen.has(composite))issues.push('duplicate_key');else seen.add(composite);}if(issues.length)errors.push({row:line,issues});});
 return {dataset,mode:'offline-validation-only',total_rows:rows.length,valid_rows:rows.length-errors.length,invalid_rows:errors.length,errors,notes:['No records were imported or sent anywhere.','Validation covers format and duplicate keys only; mappings, completeness, cross-file joins, business rules and ERP reconciliation require review.']};
}
async function main(){const [dataset,csvPath,mappingPath]=process.argv.slice(2);if(!dataset||!csvPath||!mappingPath)throw Error('Usage: node integration/validate.mjs <dataset> <csv-file> <mapping.json>');const [csv,mapping]=await Promise.all([readFile(csvPath,'utf8'),readFile(mappingPath,'utf8')]);const report=validateCsv(dataset,csv,JSON.parse(mapping));console.log(JSON.stringify(report,null,2));if(report.invalid_rows)process.exitCode=2;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
