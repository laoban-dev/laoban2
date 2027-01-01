import {latestQualitySample} from '@laoban/command-history';
import {acquireReleaseHistory} from '@laoban/command-patch';
import {isValue} from '@laoban/errors';
import type {ProjectHealthQuery,QualityHealth,ReleaseHealth} from '@laoban/gui';
import type {CommandServices} from './commands';

type Services=Pick<CommandServices,'configFiles'|'observationSource'|'releaseAccess'>;
const unavailable={kind:'unavailable'} as const;

async function qualityHealth(s:Services,root:string):Promise<QualityHealth>{
    try{
        const statuses=await s.observationSource(s.configFiles.paths.join(root,'.laoban')).readStatus();
        if(!isValue(statuses))return unavailable;
        const sample=await latestQualitySample(s.configFiles,root,statuses.value.filter(r=>r.script==='qualityCheck'));
        if(!isValue(sample))return unavailable;
        const {session,finishedAt,succeeded,verifiedRevision}=sample.value;
        return {kind:'recorded',session,finishedAt,succeeded,verifiedRevision};
    }catch{return unavailable;}
}
async function releaseHealth(s:Services,root:string):Promise<ReleaseHealth>{
    try{
        // Release comparison membership is derived by the CLI operation;
        // patch provenance is not required for the count.
        const comparison=(await acquireReleaseHistory(s.releaseAccess,root)).changes();
        return {kind:'recorded',head:comparison.head,complete:comparison.complete,dirty:comparison.dirty,
            baseline:comparison.baseline?.tag??null,alternatives:comparison.baselineAlternatives.map(t=>t.tag),commits:comparison.commits.length};
    }catch{return unavailable;}
}
export const projectHealthQuery=(s:Services,root:string):ProjectHealthQuery=>async()=>{
    const [quality,release]=await Promise.all([qualityHealth(s,root),releaseHealth(s,root)]);
    return {quality,release};
};
