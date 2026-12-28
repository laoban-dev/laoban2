import {posix,win32} from 'node:path';
import {jsonFileFormat} from '@laoban/config-discovery';
import type {LocalFileAccess,PathOperations,DocumentObject} from '@laoban/config-discovery';
import {migrationSourceAccess} from '../src/migration-source-access';

export const root='/repo';
export const paths:PathOperations={...posix,windowsIsAbsolute:win32.isAbsolute};
type Kind=NonNullable<Awaited<ReturnType<LocalFileAccess['inspect']>>>;
export const inventoryFixture=(resources:ReadonlyMap<string,string>=new Map())=>{
    const entries=new Map<string,Kind>([[root,'directory']]),contents=new Map<string,string>(),reads:string[]=[],inspected:string[]=[],listed:string[]=[],failedLists=new Set<string>();
    const put=(relative:string,kind:Kind,text?:string)=>{
        const path=paths.join(root,relative);
        for(let parent=paths.dirname(path);parent!==root;parent=paths.dirname(parent))if(!entries.has(parent))entries.set(parent,'directory');
        entries.set(path,kind);if(text!==undefined)contents.set(path,text);return path;
    };
    const doc=(relative:string,content:DocumentObject)=>put(relative,'file',JSON.stringify(content));
    const files:LocalFileAccess={
        paths,canonicalPath:async path=>path,pathIdentity:path=>path,
        inspect:async path=>entries.get(path),inspectEntry:async path=>{inspected.push(path);return entries.get(path);},
        readDirectoryEntries:async path=>{
            listed.push(path);if(failedLists.has(path))throw Error('cannot list '+path);
            return [...entries].filter(([name])=>name!==path&&paths.dirname(name)===path).map(([name,kind])=>({name:paths.basename(name),kind}));
        },
        readBytes:async path=>{reads.push(path);const text=contents.get(path);if(text===undefined)throw Error('unexpected resource read '+path);return new TextEncoder().encode(text);}
    };
    const formats=new Map([['json',jsonFileFormat],['yaml',jsonFileFormat]]);
    const source=migrationSourceAccess(files,paths,formats,root,resources);
    return {source,files,formats,put,doc,reads,inspected,listed,failedLists};
};
