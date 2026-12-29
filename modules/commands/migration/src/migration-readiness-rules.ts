import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import {validationGroups} from '@laoban/generation';
import type {UpdatePlan,ValidationResult} from '@laoban/generation';
import type {MigrationInventory} from './migration-evidence';
import {pinnedPnpm} from './migration-pnpm-version';
import type {DevelopmentEvidence} from './migration-development-evidence';

export interface MigrationReadiness {
    readonly state:'not-started'|'incomplete'|'blocked'|'ready-for-verification'|'not-applicable';
    readonly reasons:readonly string[];
    readonly pendingFiles:readonly string[];
    readonly validation?:ValidationResult;
}
export type ReadinessEvidence=Pick<MigrationInventory,'root'|'status'|'summary'|'project'|'version'|'modules'|'templates'|'packageManager'>;
type PackageManager=ReadinessEvidence['packageManager'];

const result=(state:MigrationReadiness['state'],reasons:readonly string[]=[],pendingFiles:readonly string[]=[]):MigrationReadiness=>
    ({state,reasons:[...reasons],pendingFiles:[...pendingFiles]});
export const blocked=(...reasons:string[])=>result('blocked',reasons);
export const incomplete=(reason:string)=>result('incomplete',[reason]);

const hasConflict=(e:ReadinessEvidence)=>e.version.state==='conflict'||e.project.state==='conflict'||e.modules.some(m=>m.state==='conflict');

/** First matching state wins. New-only is not historical migration evidence,
 * even when its own metadata contains errors. */
const initialRules:readonly {matches:(e:ReadinessEvidence)=>boolean;state:MigrationReadiness['state'];reasons:readonly string[]}[]=[
    {matches:e=>e.status==='new-only',state:'not-applicable',reasons:[]},
    {matches:e=>!!e.summary.errors,state:'blocked',reasons:['Resolve migration errors.']},
    {matches:e=>e.status==='not-started',state:'not-started',reasons:['Convert the legacy project.']},
    {matches:hasConflict,state:'blocked',reasons:['Reconcile conflicting legacy and current metadata.']}
];

const templatesConverted=(e:ReadinessEvidence)=>{
    const valid=new Set(e.templates.current.filter(t=>t.state==='valid').map(t=>t.name));
    return e.templates.currentComplete&&e.templates.legacy.every(t=>t.state==='valid'&&valid.has(t.name));
};
const managedRoot=(pm:PackageManager)=>pm?.rootFiles.manifest==='managed'&&pm.rootFiles.workspace==='managed';
const requireEvidence=(satisfied:(e:ReadinessEvidence)=>boolean,reason:string):Validator<ReadinessEvidence>=>
    ()=>e=>satisfied(e)?[]:[reason];

/** Independent conversion requirements accumulate in presentation order. */
const conversionRequirements=combineValidators(
    requireEvidence(e=>e.project.current.state==='valid','Convert the project configuration.'),
    requireEvidence(e=>e.version.state!=='legacy-only','Convert the legacy version configuration.'),
    requireEvidence(e=>e.modules.every(m=>m.current.state==='valid'),'Convert all legacy module descriptors.'),
    requireEvidence(templatesConverted,'Convert and resolve all legacy templates.'),
    requireEvidence(e=>managedRoot(e.packageManager),'Register the managed workspace root using admin migration package-manager.')
)('migration readiness');

/** Undefined means there is sufficient inventory evidence to plan generation,
 * not that the migration has already been verified. */
export function readinessFromInventory(e:ReadinessEvidence):MigrationReadiness|undefined{
    const matched=initialRules.find(rule=>rule.matches(e));
    if(matched)return result(matched.state,matched.reasons);
    const reasons=conversionRequirements(e);
    return reasons.length?result('incomplete',reasons):undefined;
}

/** A valid current descriptor must participate in generation. Check this before
 * reading proposed manifests, which would otherwise hide omitted modules. */
export function readinessFromPlan(e:ReadinessEvidence,plan:UpdatePlan):MigrationReadiness|undefined{
    const included=new Set(plan.modules.filter(m=>m.template!==undefined).map(m=>m.directory));
    const omitted=e.modules.filter(m=>m.current.state==='valid'&&!included.has(m.directory));
    return omitted.length?blocked('Modules excluded from generation or missing a template: '+omitted.map(m=>m.directory).join(', ')):undefined;
}

function manifestFindings(validation:ValidationResult):MigrationReadiness|undefined{
    return validation.findings.length?{...result('blocked',[
        ...validationGroups(validation).map(g=>g.message+' ('+g.count+' affected).'),
        'Run laoban admin migration status --full for proposed-manifest details.']),validation}:undefined;
}

function pendingGeneration(plan:UpdatePlan):MigrationReadiness|undefined{
    const pending=plan.modules.flatMap(m=>m.files.filter(f=>f.action==='create'||f.action==='replace')
        .map(f=>m.directory==='.'?f.target:m.directory+'/'+f.target)).sort();
    return pending.length?result('incomplete',['Run laoban admin update to generate or refresh planned files.'],pending):undefined;
}

const validPackageManager=(pm:PackageManager)=>!!pm?.declared&&pinnedPnpm.test(pm.declared)&&pm.manifest==='valid'&&pm.workspace==='valid';
const rootPackageManager=(pm:PackageManager)=>validPackageManager(pm)?undefined:
    blocked('Review the managed workspace root template; expected an exact pnpm pin and valid root files.');

/** Findings beat drift, which beats the check of the actual root metadata.
 * Only after all three checks pass can development readiness be inspected. */
export function readinessFromValidation(e:ReadinessEvidence,plan:UpdatePlan,validation:ValidationResult):MigrationReadiness|undefined{
    return manifestFindings(validation)??pendingGeneration(plan)??rootPackageManager(e.packageManager);
}

/** Development configuration is checked only after generation and the actual
 * root package manager pass. Errors take precedence over missing resources. */
export function readinessFromDevelopment(development:DevelopmentEvidence):MigrationReadiness{
    if(development.errors.length)return blocked(...development.errors);
    if(development.missing.length)return result('incomplete',[...development.missing,
        'Run laoban admin migration development to supply missing development configuration.']);
    return result('ready-for-verification');
}
