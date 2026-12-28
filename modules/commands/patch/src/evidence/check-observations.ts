import {failureKey} from './failure-identity';
import {isDocumentObject} from '@laoban/config-discovery';
import type {StatusRecord} from '@laoban/session';
import type {Evidence} from '@laoban/module-discovery';
import type {CheckFact,FailureIdentity} from './contract';

const portable=(s:string)=>s.replace(/\\/g,'/');
function relativeFile(file:string,directory:string):string|undefined{
    const path=portable(file).replace(/^file:\/\//,'').replace(/^\/([A-Za-z]:\/)/,'$1');
    const root=portable(directory).replace(/\/$/,'');
    if(path.startsWith(root+'/'))return path.slice(root.length+1);
    // Session display directories are usually project-relative while Node
    // reports absolute paths. Use an unambiguous module-directory boundary.
    const marker='/'+root+'/';
    const offset=path.indexOf(marker);
    if(root!=='.'&&root!==''&&!/^([A-Za-z]:|\/)/.test(root)&&offset>=0&&offset===path.lastIndexOf(marker))return path.slice(offset+marker.length);
    if(!/^([A-Za-z]:|\/)/.test(path)&&!path.split('/').includes('..')&&path!=='unknown file')return path;
    return undefined;
}
const checkId=(r:StatusRecord)=>r.script+':'+r.step;
// Report location within the project is part of the observed scope, never
// the producer's selection, worker, invocation or report archive.
const reportScope=(r:StatusRecord):string|undefined=>r.reportSource&&r.attribution?.module!=null?
    JSON.stringify([portable(r.directory).replace(/\/$/,''),portable(r.reportSource.file)]):undefined;
/** Reporters already emit diagnostics; recognise their existing stable file
 * syntax. Unrecognised/truncated diagnostics remain observation-specific
 * rather than accidentally grouping a different underlying failure. */
export function failureIdentity(record:StatusRecord,message:string,index:number):FailureIdentity{
    const check=checkId(record),module=record.attribution?.module??null;
    const first=message.split(/\r?\n/,1)[0]??'';
    const node=/^.* — (.+):(?:\d+|\?):(?:\d+|\?)$/.exec(first);
    const compiler=/^(.+)\(\d+,\d+\): error (TS\d+):\s*(.*)$/.exec(first);
    const file=relativeFile(node?.[1]??compiler?.[1]??'',record.directory);
    const stable=!!record.reportSource&&module!==null&&!!file&&!!(node||compiler);
    const fields=stable?[check,module,file,...(compiler?[compiler[2],compiler[3]]:[])]:[check,module,record.session,record.instance,index];
    const scope=reportScope(record);
    return {id:JSON.stringify(record.checkDefinition?[...fields,record.checkDefinition]:fields),check,module,stable,...(scope?{reportScope:scope}:{}),...(record.checkDefinition?{definition:record.checkDefinition}:{}),...(stable&&file?{label:file+(compiler?' ('+compiler[2]+')':'')}:{})};
}
/** Use the actual recorded check session, not today's latest module status.
 * Multiple invocations of the same name cannot be safely combined. */
export const isCheckObservation=(r:StatusRecord)=>r.invocationId!==undefined?/^\d+-check$/.test(r.invocationId):r.invocation==='check';
export function checkObservations(records:readonly StatusRecord[],session:string,project:string):Evidence<readonly CheckFact[]>{
    const eligible=records.filter(r=>r.session===session&&isCheckObservation(r)&&r.attribution?.project===project);
    // A generic nonzero producer exit is already explained by its failed
    // structured reports. Keep real acquisition/infrastructure errors.
    const explained=new Set(eligible.filter(r=>r.reportSource&&!r.succeeded).map(r=>r.reportSource!.instance));
    const relevant=eligible.filter(r=>r.reportSource||!explained.has(r.instance)||r.succeeded||
        !r.errors.every(e=>/^Process exited with code \d+$/.test(e)));
    if(!relevant.length)return {kind:'missing',reasons:['No recorded check observations']};
    if(new Set(relevant.map(r=>r.invocationId??'root')).size>1)return {kind:'missing',reasons:['Ambiguous check invocations in session']};
    const groups=new Map<string,StatusRecord[]>();
    for(const r of relevant){
        const k=JSON.stringify([checkId(r),r.attribution?.module??null,r.checkDefinition??null,reportScope(r)??null]);
        const group=groups.get(k)??[];group.push(r);groups.set(k,group);
    }
    return {kind:'known',value:[...groups].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,group])=>{
        const first=group[0]!,reports=group.filter(r=>r.reportSource),observed=reports.length?reports:group;
        const failed=observed.filter(r=>!r.succeeded),outcome=failed.some(r=>!r.reportSource&&r.exitCode===null)?'unknown' as const:failed.length?'failed' as const:'passed' as const;
        const failures=failed.flatMap(r=>r.errors.map((e,i)=>failureIdentity(r,e,i)));
        const scope=reportScope(first);
        return {check:checkId(first),module:first.attribution?.module??null,...(scope?{reportScope:scope}:{}),...(first.checkDefinition?{definition:first.checkDefinition}:{}),outcome,
            failures:failed.some(r=>!r.errors.length)?{kind:'missing',reasons:['Failed observation has no diagnostic identities']}:
                {kind:'known',value:[...new Map(failures.map(f=>[failureKey(f),f])).values()].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)}};
    })};
}

/** Terminal command IDs are existing serialised execution instance identities.
 * A blocked command is not an observation of any dependent report/module. */
export function blockedChecks(raw:unknown):CheckFact[]{
    if(typeof raw!=='object'||raw===null||!('commands' in raw))return [];
    const commands=raw.commands;
    if(typeof commands!=='object'||commands===null||!('value' in commands))return [];
    const value=commands.value;
    if(typeof value!=='object'||value===null||!('results' in value)||!Array.isArray(value.results))return [];
    return value.results.flatMap((result:unknown):CheckFact[]=>{
        if(typeof result!=='object'||result===null||!('kind' in result)||result.kind!=='blocked'||!('id' in result)||typeof result.id!=='string')return [];
        try{
            const id:unknown=JSON.parse(result.id);
            if(!Array.isArray(id)||id.length!==5||typeof id[0]!=='string'||typeof id[2]!=='number'||!(id[4]===null||typeof id[4]==='string'))return [];
            const last:unknown=Array.isArray(id[1])?id[1].at(-1):undefined;
            const check=isDocumentObject(last)&&typeof last.script==='string'?last.script:id[0];
            return [{check:check+':'+id[2],module:id[4],outcome:'blocked',failures:{kind:'missing',reasons:['Failed prerequisite']}}];
        }catch{return [];}
    });
}
