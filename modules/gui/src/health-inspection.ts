/** Narrow projections of the CLI's recorded quality and release observations.
 * These are independent: unavailable quality must not hide release evidence. */
export type QualityHealth={readonly kind:'recorded';readonly session:string;readonly finishedAt:string;
    readonly succeeded:boolean;readonly verifiedRevision:string|null}|{readonly kind:'unavailable'};
export type ReleaseHealth={readonly kind:'recorded';readonly head:string;readonly complete:boolean;readonly dirty:boolean;
    readonly baseline:string|null;readonly alternatives:readonly string[];readonly commits:number}|{readonly kind:'unavailable'};
export interface ProjectHealth {readonly quality:QualityHealth;readonly release:ReleaseHealth}
export type ProjectHealthQuery=()=>Promise<ProjectHealth>;
