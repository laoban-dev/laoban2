import {createHash} from 'node:crypto';
import type {InstanceLogLabel,Session,SessionLogPaths} from '@laoban/session';

// Lowercase ASCII with an escaping alphabet, safe on case-insensitive Windows
// filesystems (including reserved device names); long identities use a digest.
export function portableComponent(raw:string):string{
    const encoded=Array.from(Buffer.from(raw),b=>b>=97&&b<=122||b>=48&&b<=57||b===45||b===95?String.fromCharCode(b):'%'+b.toString(16).padStart(2,'0')).join('');
    return encoded.length<=120?'id-'+encoded:'hash-'+createHash('sha256').update(raw).digest('hex');
}
/** Preserve links to existing sessions written with the former encoding. */
export const legacyInstanceLogPath=(id:string,module:string|null,project:string)=>'logs/'+(module===null?'project-'+portableComponent(project):'module-'+portableComponent(module))+'/'+portableComponent(id)+'.log';

/** Readable npm-style identities: @scope/name -> @scope_name.
 * The literal underscore and escape marker are escaped, so '/' is not
 * confused with '_'. Uppercase bytes are escaped for Windows case folding.
 * Every owner has a project-/module- prefix; bound long components. */
export function readableLogComponent(raw:string):string{
    const bytes=Buffer.from(raw);
    const encoded=Array.from(bytes,(b,i)=>
        b===47?'_':b>=97&&b<=122||b>=48&&b<=57||b===45||b===64||b===46&&i!==bytes.length-1
            ?String.fromCharCode(b):'~'+b.toString(16).padStart(2,'0')).join('');
    // '~h-' cannot be produced by byte escaping (two hex digits after '~').
    return encoded.length<=120&&encoded.length?encoded:'~h-'+createHash('sha256').update(raw).digest('hex');
}
const ordinal=(n:number)=>String(n).padStart(3,'0');
/** Concrete plan groups have unique IDs within a session. A step ID is
 * unique within its group and module; the owner directory separates modules.
 * Keep the graph identity unchanged, only give its log a readable filename. */
export function instanceLogName(id:string,label?:InstanceLogLabel):string{
    if(label===undefined)return '~i-'+readableLogComponent(id)+'.log';
    const positive=(n:number)=>Number.isSafeInteger(n)&&n>0;
    if(!positive(label.step)||!positive(label.group))throw Error('Invalid log step or group');
    return readableLogComponent(label.script)+'-step-'+ordinal(label.step)+'-group-'+ordinal(label.group)+'.log';
}
export const instanceLogPath=(id:string,module:string|null,project:string,label?:InstanceLogLabel)=>
    'logs/'+(module===null?'project-'+readableLogComponent(project):'module-'+readableLogComponent(module))+'/'+instanceLogName(id,label);

export function sessionLogPath(session:Session,path:string):string{
    if(!session.invocationId)return path;
    const slash=path.lastIndexOf('/');
    return path.slice(0,slash+1)+'~v-'+readableLogComponent(session.invocationId)+'-'+path.slice(slash+1);
}


export const localLogPaths:SessionLogPaths={portableComponent,readableLogComponent,legacyInstanceLogPath,instanceLogPath,sessionLogPath};
