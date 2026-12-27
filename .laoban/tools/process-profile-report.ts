import {newInMemoryProfiling,formatProfileSummary} from '../../modules/utils/observability/src';
import {testStagePrefix} from './test-stage-profile';

export interface FileProfile {
    readonly file:string;
    readonly elapsedNs:number;
    readonly samples:readonly (readonly [string,readonly number[]])[];
}
const nsToMs=(ns:number)=>(ns/1e6).toFixed(2);
const gitSamples=(name:string)=>name.startsWith('git.')||name==='shell.git';
export function formatTestProcessProfiles(files:readonly FileProfile[],elapsedNs:number):string{
    const total=newInMemoryProfiling();
    const rows=files.map(file=>{
        let gitCalls=0,gitNs=0,otherCalls=0,otherNs=0;
        const stages=new Map<string,readonly number[]>();
        for(const [name,values] of file.samples){
            if(name.startsWith(testStagePrefix)){stages.set(name.slice(testStagePrefix.length),values);continue;}
            for(const value of values)if(total.profiling.enabled)total.profiling.report(name,value);
            const duration=values.reduce((sum,value)=>sum+value,0);
            if(gitSamples(name)){gitCalls+=values.length;gitNs+=duration;}
            else{otherCalls+=values.length;otherNs+=duration;}
        }
        return {file:file.file,elapsedNs:file.elapsedNs,gitCalls,gitNs,otherCalls,otherNs,stages};
    }).sort((a,b)=>b.elapsedNs-a.elapsedNs||a.file.localeCompare(b.file));
    const sums=rows.reduce((total,r)=>({gitCalls:total.gitCalls+r.gitCalls,gitNs:total.gitNs+r.gitNs,otherCalls:total.otherCalls+r.otherCalls,otherNs:total.otherNs+r.otherNs}),
        {gitCalls:0,gitNs:0,otherCalls:0,otherNs:0});
    const width=Math.max(4,...rows.map(row=>row.file.length));
    const row=(file:string,cells:readonly string[])=>'  '+file.padEnd(width)+' '+cells.map(cell=>cell.padStart(13)).join(' ');
    const stageRows=rows.filter(r=>r.stages.size).map(r=>'\nTest stages: '+r.file+' (wall time; not included in subprocess totals)\n'+formatProfileSummary(r.stages));
    return '\nNative test process profile — '+nsToMs(elapsedNs)+'ms elapsed; '+files.length+' test process profile(s)\n'+
        'Git: '+sums.gitCalls+' calls, '+nsToMs(sums.gitNs)+'ms cumulative; other: '+sums.otherCalls+' calls, '+nsToMs(sums.otherNs)+'ms cumulative.\n'+
        'Child process lifetimes may overlap; totals are cumulative, not CPU time or additive wall time.\n'+
        formatProfileSummary(total.snapshot())+
        'Per test process (ms):\n'+row('FILE',['WALL','GIT CALLS','GIT TOTAL','OTHER CALLS','OTHER TOTAL'])+'\n'+
        rows.map(r=>row(r.file,[nsToMs(r.elapsedNs),String(r.gitCalls),nsToMs(r.gitNs),String(r.otherCalls),nsToMs(r.otherNs)])).join('\n')+'\n'+stageRows.join('');
}
