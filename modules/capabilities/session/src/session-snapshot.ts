import type {SessionHistoryRecord} from './session-history';
import {validObservationSession} from './observation';
import {sessionLifecycle} from './session-timeout';
import {validSessionTimestamp as utc} from './history';

export interface SessionHistorySnapshot {
    readonly version:1;
    readonly capturedAt:string;
    readonly records:readonly SessionHistoryRecord[];
}
export interface SessionHistorySnapshotStore {
    open(root:string):Promise<{
        readonly snapshot:unknown;
        publish(snapshot:SessionHistorySnapshot):Promise<void>;
    }|undefined>;
}
export interface SessionHistoryReadOptions {
    /** Cleanup must neither use nor populate disposable history. */
    readonly bypassSnapshot?:boolean;
    readonly timeout?:{readonly minutes:number;readonly currentTime:()=>Date};
}
const object=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x);
const nullableBoolean=(x:unknown)=>x===null||typeof x==='boolean';
function record(x:unknown):x is SessionHistoryRecord{
    return object(x)&&typeof x.session==='string'&&validObservationSession(x.session)&&
        (x.started===null||utc(x.started))&&(x.completed===null||utc(x.completed))&&
        nullableBoolean(x.succeeded)&&nullableBoolean(x.commandsSucceeded)&&nullableBoolean(x.evidenceSucceeded)&&
        (x.started===null?x.invocation===null:object(x.invocation))&&
        (x.completed===null?x.succeeded===null&&x.commandsSucceeded===null&&x.evidenceSucceeded===null:typeof x.succeeded==='boolean')&&
        !('timedOut' in x);
}
export function decodeSessionHistorySnapshot(input:unknown):SessionHistorySnapshot|undefined{
    if(!object(input)||input.version!==1||!utc(input.capturedAt)||!Array.isArray(input.records))return undefined;
    const records:readonly unknown[]=input.records;
    if(!records.every(record)||new Set(records.map(r=>r.session)).size!==records.length)return undefined;
    return {version:1,capturedAt:input.capturedAt,records};
}
export function snapshotRecordAction(row:SessionHistoryRecord|undefined,now:Date,minutes:number):'read'|'reuse'|'probe'{
    if(!row)return 'read';
    const lifecycle=sessionLifecycle(row,now,minutes);
    return lifecycle==='completed'?'reuse':lifecycle==='timed-out'?'probe':'read';
}
export function snapshotUnchanged(previous:SessionHistorySnapshot|undefined,records:readonly SessionHistoryRecord[]):boolean{
    if(!previous||previous.records.length!==records.length)return false;
    const known=new Map(previous.records.map(row=>[row.session,row]));
    return records.every(row=>known.get(row.session)===row||JSON.stringify(known.get(row.session))===JSON.stringify(row));
}
