export type {ProjectOverview,ProjectOverviewQuery} from '@laoban/module-discovery';
export type {WorkbenchRequest} from './host';
import type {WorkbenchRequest} from './host';

/** Ordinary CLI invocation must not load Express or the browser build tooling. */
export function serveWorkbench(request:WorkbenchRequest):Promise<void>{
    const host=require('./host') as typeof import('./host');
    return host.serveWorkbench(request);
}
export type {ReleaseInspectionQueries,ReleaseNotes} from './release-inspection';
export type {ProjectHealthQuery,QualityHealth,ReleaseHealth} from './health-inspection';
