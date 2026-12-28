import {flatMapErrorsOrK,mapErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {SessionDataAccess,SessionHistoryRecord} from './session-history';

export const defaultIncompleteSessionTimeoutMinutes=24*60;
export type SessionLifecycle='completed'|'incomplete'|'timed-out';
export interface SessionHistoryClock {readonly currentTime:()=>Date}
export type LoadIncompleteSessionTimeout=(root:string)=>Promise<ErrorsOr<number>>;

const minuteMs=60_000,dayMs=24*60*minuteMs;
export const validIncompleteSessionTimeoutMinutes=(minutes:unknown):minutes is number=>
    typeof minutes==='number'&&Number.isSafeInteger(minutes)&&minutes>0&&Number.isSafeInteger(minutes*minuteMs);

/** When metadata is absent the allocation date gives an upper bound, not an
 * exact start. Use the end of that UTC day so we never time out early. */
function latestPossibleStart(record:SessionHistoryRecord):number{
    const start=record.started===null?NaN:Date.parse(record.started);
    if(Number.isFinite(start))return start;
    const day=record.session.slice(0,10);
    const midnight=Date.parse(day+'T00:00:00Z');
    return Number.isFinite(midnight)&&new Date(midnight).toISOString().slice(0,10)===day?midnight+dayMs:NaN;
}

/** A timeout is absence of timely completion evidence, not a failed check.
 * An actual result takes precedence even after the timeout. */
export function sessionLifecycle(record:SessionHistoryRecord,now:Date,timeoutMinutes:number):SessionLifecycle{
    if(record.completed!==null)return 'completed';
    return now.getTime()-latestPossibleStart(record)>=timeoutMinutes*minuteMs?'timed-out':'incomplete';
}

export function classifySessionTimeout(record:SessionHistoryRecord,now:Date,timeoutMinutes:number):SessionHistoryRecord{
    if(sessionLifecycle(record,now,timeoutMinutes)==='timed-out')return {...record,timedOut:true};
    if(!record.timedOut)return record;
    const {timedOut:_,...evidence}=record;
    return evidence;
}

/** Decorate the semantic port, outside any document memo. Re-evaluate time
 * and policy on every history acquisition, without writing session evidence. */
export function withIncompleteSessionTimeout(data:SessionDataAccess,loadTimeout:LoadIncompleteSessionTimeout,clock:SessionHistoryClock):SessionDataAccess{
    return {...data,history:async (root,options)=>{
        try{
            if(options?.bypassSnapshot)return await data.history(root,options);
            return await flatMapErrorsOrK(await loadTimeout(root),async minutes=>{
                let now:Date|undefined;
                const currentTime=()=>now??=clock.currentTime();
                const history=await data.history(root,{...options,timeout:{minutes,currentTime}});
                return mapErrorsOr(history,rows=>{
                    const time=currentTime();
                    return rows.map(row=>classifySessionTimeout(row,time,minutes));
                });
            });
        }catch(e){return makeErrorFromException('Classify session timeout',e);}
    }};
}
