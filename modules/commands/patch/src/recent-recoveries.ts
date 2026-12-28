import type {VerificationAssessment} from './planner/failures';
import {checkedRevision} from './attention';
import type {Verification} from './attention';
import type {ResolutionLink,TaskPatch} from './task-activity';

export interface Recovery {
    patch:TaskPatch;
    failureSession:string;
    failure:string;
    kind:'resolved'|'green'|'rebased';
    proof:{session?:string|undefined;revision:string;number?:number|undefined;filename?:string|undefined;attempt?:number|undefined};
}

/** Report positive evidence, not guessed causality. Prefer the earliest later completed passing evidence; a descendant
 * can also have completed before the original failure on parallel workers. */
export async function recentRecoveries(history:readonly TaskPatch[],evidence:readonly Verification[],
    links:readonly ResolutionLink[],head:string,isAncestor:(a:string,b:string)=>Promise<boolean>,limit=5,assessment?:VerificationAssessment):Promise<Recovery[]>{
    const latest=new Map<string,Verification>();
    for(const e of evidence)if((e.state==='passed'||e.state==='failed')&&!latest.has(e.revision))latest.set(e.revision,e);
    const proofByCheckedRevision=new Map<string,Verification>();
    for(const e of evidence)if((e.state==='passed'||e.state==='failed')&&!proofByCheckedRevision.has(checkedRevision(e)))proofByCheckedRevision.set(checkedRevision(e),e);
    const passes=[...proofByCheckedRevision.values()].filter(e=>e.state==='passed').reverse();
    const cache=new Map<string,Promise<boolean>>();
    const ancestor=(a:string,b:string)=>{
        if(a===b)return Promise.resolve(true);
        const key=a+'/'+b;
        let result=cache.get(key);
        if(!result){result=isAncestor(a,b);cache.set(key,result);}
        return result;
    };
    const byRevision=(revision:string)=>history.find(p=>p.revision===revision);
    const proof=(e:Verification)=>{
        const p=history.find(p=>p.session===(e.batch?.session??e.session))??byRevision(checkedRevision(e));
        return {session:e.batch?.session??e.session,revision:checkedRevision(e),number:p?.number,filename:p?.filename,attempt:p?.manifest?.change.attempt};
    };
    // Retain direct receipt failures; an independent check at its revision
    // does not establish that the delivery was the candidate.
    const candidates=history.flatMap<{patch:TaskPatch;failureSession:string;failure:string;e:Verification|undefined}>(p=>{
        if(p.state==='rebase required')return [{patch:p,failureSession:p.session,failure:p.state,e:undefined}];
        const e=evidence.find(e=>e.revision===p.revision&&e.state==='failed'&&(e.session===p.session||e.filename!==undefined||e.batch!==undefined));
        return e?[{patch:p,failureSession:e.session??p.session,failure:'check failed',e}]:[];
    });
    const rows:Recovery[]=[],seen=new Set<string>();
    for(const {patch,failureSession,failure,e} of candidates){
        if(seen.has(patch.key))continue;
        seen.add(patch.key);
        const link=links.find(l=>l.state==='verified'&&l.target.session===failureSession&&l.target.key===patch.key&&l.target.number===patch.number);
        if(link?.response.revision){
            rows.push({patch,failureSession,failure,kind:'resolved',proof:{session:link.proof?.session??link.response.batch?.session??link.response.session,revision:link.proof?.revision??link.response.batch?.revision??link.response.revision,
                number:link.response.number,filename:link.response.filename,attempt:link.response.manifest.change.attempt}});
            continue;
        }
        if(failure==='rebase required'){
            const replacement=history.find(p=>p.key===patch.key&&p.revision&&
                (p.manifest?.change.attempt??0)>(patch.manifest?.change.attempt??0)&&latest.get(p.revision)?.state==='passed'&&proofByCheckedRevision.get(checkedRevision(latest.get(p.revision)!))?.state==='passed');
            if(replacement?.revision&&await ancestor(checkedRevision(latest.get(replacement.revision)!),head)){
                rows.push({patch,failureSession,failure,kind:'rebased',proof:proof(latest.get(replacement.revision)!)});
            }
            continue;
        }
        if(!e||!passes.length||!await ancestor(checkedRevision(e),head))continue;
        const failureIndex=evidence.indexOf(e);
        const later=passes.filter(p=>evidence.indexOf(p)<failureIndex);
        const earlier=passes.filter(p=>evidence.indexOf(p)>=failureIndex);
        const sameObservation=(v:{session:string;revision:string},row:Verification)=>v.session===(row.batch?.session??row.session)&&v.revision===checkedRevision(row);
        // Modern symptoms consume the exact retained proof; legacy rows still
        // use the existing ancestry-based recovery rule.
        const unresolved=assessment?.outstanding.some(f=>sameObservation(f.observation,e)&&f.failure.definition!==undefined);
        if(unresolved)continue;
        const symptoms=assessment?.recovered.filter(f=>sameObservation(f.occurrence.observation,e)&&f.occurrence.failure.definition!==undefined)??[];
        for(const pass of [...later,...earlier]){
            if(!symptoms.every(f=>f.proofs.some(v=>sameObservation(v,pass))))continue;
            if(checkedRevision(pass)===checkedRevision(e)&&evidence.indexOf(pass)>=failureIndex)continue;
            if(!await ancestor(checkedRevision(e),checkedRevision(pass))||!await ancestor(checkedRevision(pass),head))continue;
            rows.push({patch,failureSession,failure,kind:'green',proof:proof(pass)});
            break;
        }
    }
    // A verified explicit response may address a standalone check at a later
    // revision than the selected candidate delivery. Its exact reference is
    // evidence; do not infer blame from the checked revision alone.
    for(const link of links){
        if(link.state!=='verified'||!link.response.revision||rows.some(r=>r.patch.key===link.target.key))continue;
        const failure=evidence.find(e=>e.session===link.target.session&&e.state==='failed');
        const patch=history.find(p=>p.key===link.target.key&&p.number===link.target.number&&!!p.manifest);
        if(!failure||!patch)continue;
        rows.push({patch,failureSession:link.target.session,failure:'check failed',kind:'resolved',
            proof:{session:link.proof?.session??link.response.batch?.session??link.response.session,
                revision:link.proof?.revision??link.response.batch?.revision??link.response.revision,
                number:link.response.number,filename:link.response.filename,attempt:link.response.manifest.change.attempt}});
    }
    const completed=new Map(evidence.flatMap(e=>e.session&&e.completed?[[e.session,e.completed] as const]:[]));
    const proofTime=(r:Recovery)=>completed.get(r.proof.session??'')??history.find(p=>p.session===r.proof.session)?.completed??'';
    const groups=new Map<string,Recovery[]>();
    for(const row of rows){
        const key=row.proof.session??row.proof.revision;
        const group=groups.get(key)??[];group.push(row);groups.set(key,group);
    }
    const index=new Map(history.map((p,i)=>[p.session,i]));
    return [...groups.entries()].sort(([a,x],[b,y])=>proofTime(y[0]!).localeCompare(proofTime(x[0]!))||b.localeCompare(a))
        .flatMap(([,group])=>group.sort((a,b)=>(index.get(a.patch.session)??0)-(index.get(b.patch.session)??0))).slice(0,limit);
}
export function recoveryStatus(r:Recovery):string{
    const p=r.proof,at=p.number!==undefined?'#'+p.number+(r.kind==='rebased'&&p.attempt?' attempt '+p.attempt:''):
        p.session??p.revision.slice(0,12);
    return r.failure+' → '+(r.kind==='resolved'?'resolved by ':r.kind==='rebased'?'rebased by ':'green at ')+at;
}
