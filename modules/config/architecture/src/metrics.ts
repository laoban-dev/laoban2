import {policies} from './policies';
import type {ArchitectureModule,ArchitectureReport} from './policies';
import type {MetricDefinition,MetricDefinitions,MetricMeasurement,MetricMeasurements} from '@laoban/quality-metrics';

const count:MetricDefinition={direction:'lower',target:0,kind:'count'};
export const architectureMetricDefinitions:MetricDefinitions={architecture:Object.fromEntries(policies.map(p=>[p,count]))};
/** Component names beginning with @ are escaped, leaving reserved scopes
 * distinct from authored names (including a component called workspace). */
const componentScope=(component:string|null):string=>component===null?'@unassigned':
    component.startsWith('@')?'@component:'+component:component;

/** Pure projection of a report; acquisition failures remain evidence, never
 * count as architectural debt or establish a complete measurement. */
export function architectureMeasurements(report:ArchitectureReport,modules:readonly ArchitectureModule[],
                                         declared:Iterable<string>):MetricMeasurements{
    const scopes=new Set(['@workspace',...Array.from(declared,componentScope),...modules.map(m=>componentScope(m.component))]);
    const owners=new Map(modules.map(m=>[m.name,componentScope(m.component)]));
    const entries:[string,MetricMeasurement][]=report.policies.map(policy=>{
        const values=new Map([...scopes].sort().map(scope=>[scope,0]));
        const problems:string[]=[];
        for(const finding of report.violations.filter(v=>v.policy===policy)){
            if(finding.code==='acquisition-failed'){problems.push(finding.message);continue;}
            const scope=finding.module===undefined?'@workspace':owners.get(finding.module);
            if(scope===undefined){problems.push('No owner for finding in '+finding.module);continue;}
            values.set(scope,(values.get(scope)??0)+1);
        }
        return [policy,{values:Object.fromEntries(values),...(problems.length?{errors:problems}:{})}];
    });
    return {architecture:Object.fromEntries(entries)};
}
