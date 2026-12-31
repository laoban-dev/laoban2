import type {Admission,JobResult,WorkerView} from './index';

/** Transport-neutral worker inspection contract. Neither adapter owns this model. */
export interface WorkerJobDiagnostics {
    readonly project:string|undefined;
    readonly revision:string;
    readonly script:string;
    readonly deliveryLabel?:string|undefined;
    readonly session?:string|undefined;
    readonly admission?:Admission['status']|undefined;
    readonly result?:JobResult['status']|undefined;
    readonly workerOverride?:number|undefined;
    readonly elapsedMs?:number|undefined;
    readonly lastOutputAgeMs?:number|undefined;
    readonly lastStage?:string|undefined;
}
export interface LiveWorkerDiagnostics extends WorkerView {
    readonly diagnostics:{
        readonly heartbeatAgeMs:number;
        readonly uptimeMs?:number|undefined;
        readonly job?:WorkerJobDiagnostics|undefined;
    };
}
export interface ExpiredWorkerDiagnostics extends WorkerView {
    readonly heartbeatAgeMs:number;
}
export interface WorkerPoolDiagnostics {
    readonly observedAt:number;
    readonly summary:string;
    readonly live:readonly LiveWorkerDiagnostics[];
    readonly expired:readonly ExpiredWorkerDiagnostics[];
}
export type WorkerConsoleObservation=
    | {readonly kind:'unavailable';readonly reason:string}
    | {readonly kind:'console';readonly sessionId:string;readonly text:string;readonly truncated:boolean};
export interface WorkerInspectionQueries{
    readonly pool:()=>Promise<WorkerPoolDiagnostics>;
    readonly log:(registrationId:string,sessionId?:string)=>Promise<WorkerConsoleObservation>;
}
export function formatWorkerDuration(ms:number){
    const s=Math.floor(ms/1000),hours=Math.floor(s/3600),minutes=Math.floor(s%3600/60),seconds=s%60;
    return (hours?hours+'h ':'')+(hours||minutes?minutes+'m ':'')+seconds+'s';
}
