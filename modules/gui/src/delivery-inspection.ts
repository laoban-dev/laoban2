/** Inbound workbench contract. The command composition root supplies the
 * planner's existing JSON projections; the adapter makes no decisions. */
type Optional<T> = T|undefined;
interface Manifest {
    thread:{id:string;title:string};
    change:{id:string;attempt:number};
    supersedes?:Optional<readonly string[]>;
    resolves?:Optional<readonly {number:number;session:string;key:string}[]>;
}
interface Batch {revision:string;session:string;members:readonly {session:string;filename:string;revision:string}[]}
export interface DeliveryRow {
    number?:Optional<number>;filename:string;state:string;message?:Optional<string>;subject?:Optional<string>;
    session?:Optional<string>;deliverySession?:Optional<string>;inspectSession?:Optional<string>;
    revision?:Optional<string>;checkedRevision?:Optional<string>;matchedRevision?:Optional<string>;
    manifest?:Optional<Manifest>;reason?:Optional<string>;batch?:Optional<Batch>;
}
export interface ActionRow {
    filename:string;number?:Optional<number>;status:string;message?:Optional<string>;subject?:Optional<string>;
    session?:Optional<string>;deliverySession?:Optional<string>;taskId?:Optional<string>;task:string;nextAction:string;
}
export interface OverviewAction {
    delivery:string;status:string;next:string;session?:Optional<string>;deliverySession?:Optional<string>;message?:Optional<string>;
}
interface OverviewRow {
    id:string;title:string;closed:boolean;latest:string;result:string;message?:Optional<string>;actions:readonly OverviewAction[];
}
interface ResolutionLink {
    target:{number:number;session:string;key:string};response:{filename:string;session?:Optional<string>};state:string;proof?:Optional<{session:string;revision:string}>;
}
export interface TaskRow {
    id:string;title:string;history:readonly DeliveryRow[];attention:readonly DeliveryRow[];links:readonly ResolutionLink[];
    resolutions:readonly {number:number;filename:string;session:string;targetSession:string;copied:boolean;ignored?:Optional<boolean>;noChange?:Optional<{reason:string}>}[];
}
export interface InspectionHead {
    revision:string;check:string;dirty:boolean;headMoved:boolean;session?:Optional<string>;
}
export interface CommitRow {revision:string;message:string;delivery?:Optional<{thread:string;change:string;attempt:number;patchNumber?:Optional<number>;filename?:Optional<string>}>}
export type TaskActivityBoundary={kind:'unavailable'}|{kind:'recorded';head:string;tag:string|null;alternatives:readonly string[];complete:boolean};
export interface TaskActivityCommit {revision:string;subject:string;number?:Optional<number>;attempt:number}
export interface TaskActivityRow {
    id:string;title:string;closed:boolean;patchCount:number|null;commits:readonly TaskActivityCommit[];
    actions:readonly (OverviewAction & {subject?:Optional<string>})[];
}
export interface ActivityHistoryCommit {revision:string;subject:string;taskId?:Optional<string>;number?:Optional<number>;attempt?:Optional<number>}
export interface TaskActivityInspection {boundary:TaskActivityBoundary;rows:readonly TaskActivityRow[];history:readonly ActivityHistoryCommit[]}
export interface IgnoredDelivery {
    row:DeliveryRow;taskId?:Optional<string>;task:string;status:string;
    kind:'already-present'|'investigation';ignoreSession?:Optional<string>;responses:readonly ResolutionLink[];
}
export interface DeliveryInspection {
    activity?:Optional<TaskActivityInspection>;
    ignored:readonly IgnoredDelivery[];
    tasks:{head:InspectionHead;overview:{rows:readonly OverviewRow[];failedScopes:readonly string[];otherActions:readonly OverviewAction[];ignored:number};tasks:readonly TaskRow[]};
    patches:InspectionHead & {items:readonly DeliveryRow[];actions:Readonly<Record<string,readonly ActionRow[]>>;recent:readonly DeliveryRow[];recovered:readonly {patch:DeliveryRow;failureSession:string;proof:{session?:Optional<string>;revision:string}}[];links:readonly ResolutionLink[]};
    threads:readonly {id:string;title:string;state:string;revision?:Optional<string>;summary:string}[];
    next:string;
    commits:readonly CommitRow[];
    history:readonly DeliveryRow[];
    verification:readonly {revision:string;session?:Optional<string>;state:string;wholeProject?:Optional<boolean>}[];
}
export type DeliveryInspectionQuery=(includeActivity?:boolean)=>Promise<DeliveryInspection>;
