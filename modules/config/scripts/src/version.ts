import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

const number='(?:0|[1-9][0-9]*)';
const identifier='(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const pattern=new RegExp('^('+number+')\\.('+number+')\\.('+number+')(?:-('+identifier+'(?:\\.'+identifier+')*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$');
export function releaseVersion(input:string):ErrorsOr<string>{
    return pattern.test(input)&&!/[\r\n]/.test(input)?value(input):errors('Invalid SemVer version: '+JSON.stringify(input));
}
export type VersionBump='patch'|'minor'|'major';
export function bumpVersion(current:string,bump:VersionBump):ErrorsOr<string>{
    const valid=releaseVersion(current);if('errors' in valid)return valid;
    const match=pattern.exec(current)!;
    const [major,minor,patch]=match.slice(1,4).map(BigInt) as [bigint,bigint,bigint];
    return value(bump==='major'? (major+1n)+'.0.0':bump==='minor'?major+'.'+(minor+1n)+'.0':major+'.'+minor+'.'+(patch+1n));
}

export const releaseStages=['alpha','beta','rc'] as const;
export type ReleaseStage=typeof releaseStages[number];
export interface VersionState {
    readonly version:string;
    readonly alpha:number;
    readonly beta:number;
    readonly rc:number;
}
export interface VersionChange {
    readonly bump?:VersionBump;
    readonly stage?:ReleaseStage;
    readonly release?:boolean;
    readonly setVersion?:string;
}
const fresh=(version:string):VersionState=>({version,alpha:0,beta:0,rc:0});
const base=(version:string)=>pattern.exec(version)!.slice(1,4).join('.');
const prerelease=(version:string)=>pattern.exec(version)![4];
/** The distribution tag for an already validated SemVer version. Build metadata is not a prerelease. */
export const releaseTag=(version:string):'next'|'latest'=>prerelease(version)===undefined?'latest':'next';
const stageCounter=(version:string):ErrorsOr<{stage:ReleaseStage;count:number}|undefined>=>{
    const match=/^(alpha|beta|rc)\.(0|[1-9][0-9]*)$/.exec(prerelease(version)??'');
    if(!match)return value(undefined);
    const count=Number(match[2]);
    return Number.isSafeInteger(count)?value({stage:match[1] as ReleaseStage,count}):errors('Prerelease counter exceeds the safe integer range: '+version);
};
/** Seed initial versions, or preserve the high-water marks when explicitly
 * setting an exact version on the same numeric base. */
export function setVersionState(version:string,previous?:VersionState):ErrorsOr<VersionState>{
    const valid=releaseVersion(version);if('errors' in valid)return valid;
    const seed=previous&&base(previous.version)===base(version)?{...previous,version}:fresh(version);
    const counter=stageCounter(version);if('errors' in counter)return counter;
    return value(counter.value?{...seed,[counter.value.stage]:Math.max(seed[counter.value.stage],counter.value.count)}:seed);
}
/** Strict persisted schema; reject corrupt high-water marks rather than risk
 * reusing version numbers. An explicit exact set can move backwards safely. */
export function parseVersionState(input:unknown):ErrorsOr<VersionState>{
    if(input===null||typeof input!=='object'||Array.isArray(input))return errors('Expected version state object');
    const fields=input as Record<string,unknown>;
    if(Object.keys(fields).some(k=>!['version',...releaseStages].includes(k)))return errors('Unexpected version state field');
    if(typeof fields.version!=='string')return errors('Expected a version string');
    for(const stage of releaseStages)
        if(typeof fields[stage]!=='number'||!Number.isSafeInteger(fields[stage])||(fields[stage] as number)<0)
            return errors('Expected a non-negative safe integer counter: '+stage);
    const state={version:fields.version,alpha:fields.alpha as number,beta:fields.beta as number,rc:fields.rc as number};
    const seeded=setVersionState(state.version);if('errors' in seeded)return seeded;
    return releaseStages.some(stage=>state[stage]<seeded.value[stage])?errors('Prerelease counter is below the current version'):value(state);
}
/** No enforced stage ordering. Only numeric base changes reset the counters. */
export function changeVersionState(current:VersionState,change:VersionChange):ErrorsOr<VersionState>{
    if((change.setVersion!==undefined&&(change.bump||change.stage||change.release))||
        (change.release&&(change.bump||change.stage)))return errors('Exact set, release, and bump/stage options are mutually exclusive');
    if(change.setVersion!==undefined)return setVersionState(change.setVersion,current);
    if(change.release)return setVersionState(base(current.version),current);
    let next=current;
    // A new prerelease from a stable version targets the next minor by default.
    const bump=change.bump??(change.stage&&!prerelease(current.version)?'minor':undefined);
    if(bump){
        const bumped=bumpVersion(current.version,bump);if('errors' in bumped)return bumped;
        next=fresh(bumped.value);
    }
    if(!change.stage)return value(next);
    const count=next[change.stage]+1;
    if(!Number.isSafeInteger(count))return errors('Prerelease counter exhausted: '+change.stage);
    return value({...next,[change.stage]:count,version:base(next.version)+'-'+change.stage+'.'+count});
}
/** Canonical YAML is intentionally tiny; only SemVer and integer values are
 * emitted, so there is no user-authored YAML syntax to escape. */
export const encodeVersionState=(state:VersionState):Uint8Array=>new TextEncoder().encode(
    'version: '+JSON.stringify(state.version)+'\n'+releaseStages.map(stage=>stage+': '+state[stage]+'\n').join(''));
