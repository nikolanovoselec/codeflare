import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const root=new URL('../../../preseed/agents/pi/extensions/',import.meta.url),modules=new Map();
function moduleUrl(name){
 if(modules.has(name))return modules.get(name);
 const file=new URL(name+'.ts',root);
 let source=stripTypeScriptTypes(readFileSync(file,'utf8'));
 source=source.replace(/from "\.\/([a-z-]+)(?:\.[jt]s)?"/g,(_match,dependency)=>`from "${moduleUrl(dependency)}"`);
 source=source.replace(/from "(\.\/[^"]+\.mjs)"/g,(_match,dependency)=>`from "${new URL(dependency,root).href}"`);
 // Keep failure reports bounded: an inlined dependency tree can exceed 500 KB per frame.
 source+=`\n//# sourceURL=${file.href}\n`;
 const url='data:text/javascript;base64,'+Buffer.from(source).toString('base64');modules.set(name,url);return url;
}
// Test-only module resolution: production Pi/Jiti and bundler use extensionless imports.
export const importPiExtension=(name,instance='')=>import(moduleUrl(name)+(instance?'#'+encodeURIComponent(instance):''));
