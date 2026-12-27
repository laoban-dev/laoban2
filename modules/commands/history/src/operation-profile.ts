import {formatProfileSummary,summariseSamples} from '@laoban/observability';
import {compareTime} from '@laoban/session';
import type {ProfileRecord} from '@laoban/session';
import {historyTable} from './history-format';

export function summariseOperationProfile(records:readonly ProfileRecord[],requestedSession?:string){
    const profiled=records.filter(r=>r.operations!==undefined);
    const session=requestedSession??profiled.reduce<ProfileRecord|undefined>((latest,r)=>
        !latest||compareTime(r.finishedAt,latest.finishedAt)>0||
        compareTime(r.finishedAt,latest.finishedAt)===0&&r.session>latest.session?r:latest,undefined)?.session;
    const selected=profiled.filter(r=>r.session===session);
    const samples=new Map<string,number[]>();
    let incomplete=0;
    for(const record of selected){
        incomplete+=record.operations!.incomplete;
        for(const [name,values] of Object.entries(record.operations!.samples)){
            const target=samples.get(name)??[];
            for(const n of values)target.push(n);
            samples.set(name,target);
        }
    }
    const completed=[...samples.values()].reduce((n,values)=>n+values.length,0);
    const totalNs=[...samples.values()].reduce((n,values)=>n+(summariseSamples(values)?.sampleTotal??0),0);
    return {session,selected,samples,completed,incomplete,totalNs};
}

export function renderOperationProfile(root:string,records:readonly ProfileRecord[],requestedSession:string|undefined,json:boolean,full:boolean):string{
    const {session,selected,samples,completed,incomplete,totalNs}=summariseOperationProfile(records,requestedSession);
    if(json)return JSON.stringify({root,session:session??null,recorded:selected.length>0,completed,incomplete,totalNs,unit:'ns',
        operations:[...samples].map(([operation,values])=>({operation,...summariseSamples(values)})),
        ...(full?{records:selected}:{})})+'\n';
    if(!selected.length)return 'No Git process profile recorded'+(session?' for session '+session:'')+'\n';
    const summary='Session: '+session+'\nGit: '+completed+' completed calls; '+(totalNs/1e9).toFixed(2)+'s cumulative; '+incomplete+' trace issue(s).\n'+
        'Child process durations are cumulative, not additive wall time.\n'+formatProfileSummary(samples);
    if(!full)return summary;
    return summary+'\n'+historyTable([['DIRECTORY','SCRIPT','STEP','INSTANCE','CALLS','TRACE ISSUES'],
        ...selected.map(r=>[r.directory,r.script,String(r.step),r.instance,
            String(Object.values(r.operations!.samples).reduce((n,v)=>n+v.length,0)),String(r.operations!.incomplete)])])+'\n';
}
