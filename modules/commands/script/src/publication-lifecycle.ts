import {occurrence} from '@laoban/script-runner';
import type {ExecutionPlan,ReadyCandidate,RunResult} from '@laoban/script-runner';

/** These named workflows operate on the developer's checkout or its artifacts.
 * Read-only registry verification is deliberately not in this set. */
export type PublicationScript='publish'|'releasePreflight'|'preparePublish'|'commitRelease'|'publishPackages'|'tagRelease'|'cleanupRelease';
export const isPublicationScript=(name:string|undefined):name is PublicationScript=>
    name==='publish'||name==='releasePreflight'||name==='preparePublish'||name==='commitRelease'||
    name==='publishPackages'||name==='tagRelease'||name==='cleanupRelease';

export type Phase='Preflight'|'Preparation'|'Commit and push'|'Package upload'|'Tag and push'|'Cleanup';
export const phases:readonly Phase[]=['Preflight','Preparation','Commit and push','Package upload','Tag and push','Cleanup'];
interface Counts {completed:number;failed:number;blocked:number}
interface Operation extends Counts {label:string}
export interface PublicationLifecycle {
    readonly operations:readonly string[];
    readonly summary:string;
    readonly recovery:readonly string[];
}
const empty=():Counts=>({completed:0,failed:0,blocked:0});
const describe=(c:Counts)=>[
    ...(c.completed?[c.completed+' completed']:[]),
    ...(c.failed?[c.failed+' failed']:[]),
    ...(c.blocked?[c.blocked+' not run']:[])
].join(', ');

/** Only identify the documented release hooks, not arbitrary shell commands
 * in a user-defined publish script. Unknown operations still have evidence. */
export function publicationPhase(leaf:string,executor:string,command:string):Phase|undefined{
    switch(leaf){
        case 'releasePreflight':return 'Preflight';
        case 'preparePublish':return 'Preparation';
        case 'commitRelease':return 'Commit and push';
        case 'publishPackages':return command==='validate-git'?'Preflight':'Package upload';
        case 'tagRelease':return 'Tag and push';
        case 'cleanupRelease':return 'Cleanup';
    }
    if(leaf==='publish'&&executor==='shell'){
        if(/(?:^|\s)preparePublish --build$/.test(command))return 'Preparation';
        if(/(?:^|\s)publishPackages --build$/.test(command))return 'Package upload';
        if(/(?:^|\s)cleanupRelease --build$/.test(command))return 'Cleanup';
    }
    return undefined;
}
function labelFor(c:ReadyCandidate,phase:Phase|undefined):string{
    const leaf=c.path.at(-1)?.script??c.rootScript;
    if(leaf==='publish'&&phase)return phase;
    if(leaf==='releasePreflight'){
        if(c.action.command.includes(' admin metrics check '))return 'Check quality metrics';
        if(c.action.command==='preflight-git')return 'Check release Git preflight';
        if(c.action.command.includes(' symbolic-ref '))return 'Check Git branch';
        if(['git fetch --tags origin','git fetch --no-tags origin "refs/tags/v*:refs/tags/v*"'].includes(c.action.command))return 'Fetch release tags';
        if(c.action.command.startsWith('git show-ref --verify '))return 'Check release tag';
        if(c.action.command.endsWith(' publishPackages --build --dry-run'))return 'Preview package uploads';
        if(c.action.command.endsWith(' cleanupRelease --build --dry-run'))return 'Preview cleanup';
    }
    if(leaf==='commitRelease'){
        if(c.action.command==='git add -A')return 'Stage source changes';
        if(c.action.command.startsWith('git diff --cached --quiet || git commit '))return 'Commit source changes';
        if(c.action.command==='git push origin HEAD')return 'Push release commit';
    }
    if(leaf==='tagRelease'){
        if(c.action.command.startsWith('git tag -a '))return 'Create release tag';
        if(c.action.command.startsWith('git push origin refs/tags/'))return 'Push release tag';
    }
    return leaf+' (step '+c.step+')';
}
export const cleanupAdvice='Tagging completed; do not repeat publication. After confirming the remote tag, retry cleanupRelease --build if artifacts remain.';
export const tagAdvice=(session:string)=>'Inspect local and remote release tags. If the local tag is correct but not on origin, push only that tag; if neither exists, run laoban tagRelease --build --session '+session+' after confirming the release commit and registry state. Never overwrite a release tag.';
export const uploadAdvice=(session:string,version:string|undefined)=>'After checking Git, registry visibility and the exact prepared package versions'+(version?' ('+version+')':'')+', resume with laoban publishPackages --build --session '+session+' only if they still match the intended release. Already visible exact versions are skipped.';
function recoveryFor(group:ReadonlyMap<Phase,Counts>,version:string|undefined,script:string,known:boolean,session:string):string[]{
    const started=(phase:Phase)=>{const c=group.get(phase);return !!c&&(c.completed+c.failed)>0;};
    const completed=(phase:Phase)=>{const c=group.get(phase);return !!c&&c.completed>0&&!c.failed&&!c.blocked;};
    if(!known)return ['Custom or incomplete release plan: inspect the recorded operations before choosing a recovery command.'];
    if(script==='publish'&&completed('Tag and push')){
        return [cleanupAdvice];
    }
    if((script==='publish'&&completed('Package upload'))||(script==='tagRelease'&&started('Tag and push'))){
        return [script==='publish'?'Upload completed (including any versions already visible). Do not upload again just to repair a tag.':'Tagging may be partial. Do not upload again just to repair a tag.',
            tagAdvice(session)];
    }
    if(started('Package upload')){
        return ['Package upload may be partial. Retain the original dist artifacts.',
            uploadAdvice(session,version),
            'For a full release, inspect tags and complete tagging before cleanup; do not assume an upload exit code proves registry absence.'];
    }
    if(started('Commit and push'))return ['Upload did not run in this invocation. A commit or push may already have succeeded; inspect HEAD and origin before retrying the release.'];
    if(started('Preparation'))return ['Preparation may have changed managed files or artifacts. Fix the preparation failure and inspect Git state before retrying '+(script==='preparePublish'?'preparePublish --build':'publish')+'; upload did not run in this invocation.'];
    if(script==='publish'&&started('Preflight'))return ['The later release operations did not run in this invocation. Fix preflight, check the actual release state, then rerun publish if appropriate.'];
    if(script==='cleanupRelease')return ['Cleanup may be partial. Confirm the release tag and retained artifacts before retrying cleanupRelease --build.'];
    return ['Inspect the recorded operations and actual state before retrying.'];
}

/** Derive evidence from physical terminal results of this invocation only.
 * Completed means command success, not proof of new registry side effects. */
export function publicationLifecycle(script:string,version:string|undefined,plan:ExecutionPlan,result:RunResult,session='<original-session-id>'):PublicationLifecycle{
    const operations=new Map<string,Operation>(),group=new Map<Phase,Counts>();
    let known=true;
    for(const r of result.results){
        const c=plan.graph.nodes.get(r.id);
        if(!c){known=false;continue;}
        const phase=publicationPhase(c.path.at(-1)?.script??c.rootScript,c.action.executor,c.action.command),key=occurrence(c);
        if(!phase)known=false;
        const operation=operations.get(key)??{label:labelFor(c,phase),...empty()};
        const kind=r.kind==='success'?'completed':r.kind;
        operation[kind]++;
        operations.set(key,operation);
        if(phase){
            const counts=group.get(phase)??empty();
            counts[kind]++;
            group.set(phase,counts);
        }
    }
    const full=script==='publish'&&phases.every(p=>group.has(p))&&known;
    const lines=[...operations.values()].map(o=>o.label+': '+describe(o));
    // Never prescribe a recovery operation for unknown/custom full-release layouts.
    const recovery=result.succeeded?[]:recoveryFor(group,version,script,script==='publish'?full:known,session);
    const heading='Release'+(version?' '+version:'')+' operations:';
    const total=[...operations.values()].reduce((a,o)=>({completed:a.completed+o.completed,failed:a.failed+o.failed,blocked:a.blocked+o.blocked}),empty());
    const summary=full?(result.succeeded?heading+' all six phases completed.':
        heading+'\n'+phases.map(p=>'  '+p+': '+describe(group.get(p)!)).join('\n')):
        heading+' '+(describe(total)||'no terminal results')+'.';
    return {operations:lines,summary,recovery};
}
