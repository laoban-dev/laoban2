import type {ResolutionAction,NextAction} from './attention-outcomes';
import {formatNextAction,itemTask} from './attention-actions';

export function recommendation(result:ResolutionAction){
    if(result.kind==='none')return undefined;
    const item=result.kind==='guide'?result.outcome.item:result.item;
    const action:NextAction=result.kind==='guide'?result.outcome.action:{kind:'resolve',number:item.number};
    return {filename:item.filename,number:item.number,task:itemTask(item),session:item.session,action,
        resolves:result.kind==='guide'?result.outcome.resolves:[]};
}
export function formatRecommendation(next:ReturnType<typeof recommendation>):string{
    if(!next)return '';
    const command=formatNextAction(next.action);
    const target=next.action.kind==='verify'?' — verify current HEAD':next.resolves.length?' — correction for '+next.resolves.map(n=>'#'+n).join(', '):
        next.number===undefined?' — '+next.filename:' — #'+next.number+' '+next.task;
    return 'Next: '+(/^(task|patch) /.test(command)?'laoban '+command:command)+target+'\n';
}
