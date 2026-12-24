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
