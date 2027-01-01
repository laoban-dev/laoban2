// Inbound structural contract, supplied by the CLI release application.
// No Git ancestry or provenance interpretation belongs in the HTTP/browser adapter.
export interface ReleaseTag {readonly tag:string;readonly version:string;readonly revision:string;readonly date:string}
export interface ReleaseEvidence {
    readonly head:string;readonly complete:boolean;readonly dirty:boolean;
    readonly tagScope:'local';readonly sessionEvidence:'available'|'unavailable';
}
export interface ReleaseHistory extends ReleaseEvidence {
    readonly releases:readonly (ReleaseTag & {readonly reachableFromHead:boolean})[];
}
export interface ReleaseCommit {
    readonly revision:string;readonly subject:string;readonly message:string;
    readonly delivery:{readonly thread:string;readonly change:string;readonly attempt:number;readonly patchNumber?:number;readonly filename?:string}|null;
    readonly sessionProvenance?:{readonly patchNumber?:number;readonly filename?:string;readonly sessions:readonly string[]};
}
export interface ReleaseComparison extends ReleaseEvidence {
    readonly revision:string;readonly target:ReleaseTag|null;readonly baseline:ReleaseTag|null;
    readonly baselineAlternatives:readonly ReleaseTag[];readonly commits:readonly ReleaseCommit[];
}
export type ReleaseNotes={readonly kind:'recorded';readonly version:string;readonly path:string;readonly text:string}|
    {readonly kind:'missing'|'unavailable';readonly version?:string;readonly path?:string};
export interface ReleaseDetail {readonly comparison:ReleaseComparison;readonly notes:ReleaseNotes}
export interface ReleasePatch extends ReleaseEvidence {
    readonly number:number;readonly commitsWithoutPatchNumber:number;
    readonly matches:readonly {readonly commit:ReleaseCommit;readonly reachableFromHead:boolean;readonly releases:readonly ReleaseTag[];readonly firstReleases:readonly ReleaseTag[]}[];
}
export interface ReleaseInspectionQueries {
    readonly history:()=>Promise<ReleaseHistory>;
    readonly changes:(since?:string)=>Promise<ReleaseDetail>;
    readonly show:(version:string)=>Promise<ReleaseDetail>;
    readonly patch:(number:number)=>Promise<ReleasePatch>;
}
