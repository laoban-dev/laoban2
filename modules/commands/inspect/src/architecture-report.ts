import type {ArchitectureModule,ArchitectureReport,Violation} from '@laoban/architecture';
import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

export const architectureGroupings = ['component','module','defect'] as const;
export type ArchitectureGrouping = typeof architectureGroupings[number];
export interface ArchitectureOptions {
    readonly directory?:string;
    readonly json?:boolean;
    readonly by?:string;
    readonly summary?:boolean;
}
type ModuleLocation = Pick<ArchitectureModule,'name'|'component'|'directory'>;

export function architectureGrouping(options:ArchitectureOptions):ErrorsOr<ArchitectureGrouping>{
    const by=options.by??'component';
    if(!architectureGroupings.some(group=>group===by))
        return errors('Unknown architecture grouping: '+by+'. Expected '+architectureGroupings.join(', '));
    if(options.json&&(options.by!==undefined||options.summary))
        return errors('--by and --summary are text report options; use --json on its own');
    return value(by as ArchitectureGrouping);
}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const defect=(finding:Violation)=>finding.policy+'/'+finding.code;
const count=(n:number,word:string)=>n+' '+word+(n===1?'':'s');
function groupBy(findings:readonly Violation[],key:(finding:Violation)=>string):[string,Violation[]][]{
    const groups=new Map<string,Violation[]>();
    for(const finding of findings){
        const name=key(finding),group=groups.get(name)??[];
        group.push(finding);
        groups.set(name,group);
    }
    return [...groups].sort(([a,as],[b,bs])=>bs.length-as.length||compare(a,b));
}
const orderedFindings=(findings:readonly Violation[])=>[...findings].sort((a,b)=>
    compare(a.file??'',b.file??'')||(a.line??0)-(b.line??0)||compare(defect(a),defect(b))||compare(a.message,b.message));

/** Presentation only: group the full, already evaluated report using the
 * owning modules' metadata, not directory naming conventions. */
export function renderArchitectureReport(report:ArchitectureReport,modules:readonly ModuleLocation[],
                                         by:ArchitectureGrouping='component',summary=false):string{
    if(!report.policies.length)return 'Architecture checks disabled\n';
    const metadata=new Map(modules.map(module=>[module.name,module]));
    const moduleFor=(finding:Violation)=>finding.module===undefined?undefined:metadata.get(finding.module);
    const workspace='Workspace-level findings';
    const component=(finding:Violation)=>{
        if(finding.module===undefined)return workspace;
        const module=moduleFor(finding);
        return !module?'Unknown component':module.component===null?'Unassigned modules':'Component: '+module.component;
    };
    const moduleName=(finding:Violation)=>finding.module===undefined?workspace:'Module: '+finding.module;
    const moduleHeading=(findings:readonly Violation[],withComponent:boolean)=>{
        const first=findings[0]!,module=moduleFor(first);
        if(!module)return moduleName(first);
        const ownership=withComponent?(module.component??'(unassigned)')+' | ':'';
        return moduleName(first)+' ['+ownership+module.directory+']';
    };
    const findingLine=(finding:Violation,withDefect:boolean)=>{
        const module=moduleFor(finding),prefix=module?.directory==='.'?undefined:module?.directory;
        const file=finding.file&&prefix&&finding.file.startsWith(prefix+'/')
            ?finding.file.slice(prefix.length+1):finding.file;
        const location=file?file+(finding.line===undefined?'':':'+finding.line)+': ':'';
        return location+(withDefect?'['+defect(finding)+'] ':'')+finding.message;
    };
    const affected=new Set(report.violations.flatMap(f=>f.module!==undefined?[f.module]:[])).size;
    const lines=['Architecture: '+count(report.violations.length,'violation')+
        ' across '+count(report.moduleCount,'checked module')+' ('+affected+' affected)'];
    const addFindings=(findings:readonly Violation[],indent:string,withDefect:boolean)=>{
        for(const finding of orderedFindings(findings))lines.push(indent+findingLine(finding,withDefect));
    };
    const grouping=by==='component'?component:by==='module'?moduleName:defect;
    for(const [key,findings] of groupBy(report.violations,grouping)){
        const title=by==='module'?moduleHeading(findings,true):by==='defect'?'Defect: '+key:key;
        if(!summary)lines.push('');
        lines.push(title+' ('+count(findings.length,'violation')+')');
        if(summary)continue;
        if(by==='module'||key===workspace)addFindings(findings,'  ',true);
        else for(const [,memberFindings] of groupBy(findings,moduleName)){
            lines.push('  '+moduleHeading(memberFindings,by==='defect')+' ('+count(memberFindings.length,'violation')+')');
            addFindings(memberFindings,'    ',by!=='defect');
        }
    }
    if(report.exceptions.length){
        lines.push('','Approved exceptions ('+report.exceptions.length+')');
        if(!summary)for(const e of [...report.exceptions].sort((a,b)=>compare(a.file,b.file)||compare(a.policy,b.policy)||compare(a.name,b.name)))
            lines.push('  ['+e.policy+'] '+e.file+' '+e.name+': '+e.why);
    }
    return lines.join('\n')+'\n';
}
