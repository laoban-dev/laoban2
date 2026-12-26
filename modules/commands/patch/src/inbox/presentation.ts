import type {Output} from '@laoban/observability';
import {rebaseRequestMessage} from './recorded-rebases';
import type {Candidate} from './candidate';

export interface InboxPresentation {
    readonly output:Output;
    readonly patchAccess:{fileName(path:string):string};
}
export function show(s:InboxPresentation,rows:readonly Candidate[],o:{full?:boolean}){
    if(!rows.length)s.output('No actionable delivery packages found\n');
    for(const row of rows){
        const label=row.rebaseRequested?'REBASE ALREADY REQUESTED':row.state==='already-applied'?'ALREADY APPLIED':row.state==='likely-applied'?'LIKELY ALREADY APPLIED':row.state.toUpperCase();
        s.output(label+'  '+s.patchAccess.fileName(row.path)+'\n');
        if(row.rebaseRequested)s.output(rebaseRequestMessage(row.rebaseRequested));
        if(row.subject)s.output('  Commit: '+row.subject+'\n');
        if(row.alreadyPresent?.length)s.output('  Already present: '+row.alreadyPresent.length+' file(s)\n');
        if(row.matchedCommit)s.output('  Existing commit: '+row.matchedCommit.revision.slice(0,12)+' '+row.matchedCommit.subject+(row.matchedCommit.evidence==='subject'?' (subject match; not proven)':'')+'\n');
        if(o.full){
            s.output('  File: '+row.path+'\n');
            if(row.manifest){s.output('  Thread: '+row.manifest.thread.id+'/'+row.manifest.change.id+' #'+row.manifest.change.attempt+'\n');if(row.manifest.supersedes?.length)s.output('  Supersedes: '+row.manifest.supersedes.join(', ')+'\n');}
            if(row.alreadyPresent?.length)s.output('  '+row.alreadyPresent.join('\n  ')+'\n');
            if(row.reason)s.output('  '+row.reason.replace(/\n/g,'\n  ')+'\n');
        }else if(row.reason&&row.state!=='conflict'&&row.state!=='likely-applied')s.output('  '+row.reason.split(/\r?\n/)[0]+'\n');
    }
}
