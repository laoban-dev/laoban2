import type {DocumentObject} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import type {MigrationInventory,MigrationPair} from './migration-evidence';
import {optionalDocumentObject} from './migration-document-validation';
import type {LegacyScriptTranslation} from './migration-script-translation';

export type ProjectConversionEvidence=Pick<MigrationInventory,'project'|'version'|'modules'|'legacyParents'|'diagnostics'>;
const requirement=(satisfied:(e:ProjectConversionEvidence)=>boolean,message:string):Validator<ProjectConversionEvidence>=>
    ()=>e=>satisfied(e)?[]:[message];
const invalidState=(p:Pick<MigrationPair,'state'>)=>p.state==='invalid'||p.state==='conflict';
const inventoryRequirements=combineValidators(
    requirement(e=>e.project.legacy.state==='valid','Project conversion requires a valid legacy laoban.json'),
    requirement(e=>e.legacyParents.every(p=>p.state==='local'||p.state==='bundled'),'Cannot resolve legacy configuration parents; see migration status --full'),
    requirement(e=>!invalidState(e.project),'Invalid or conflicting project configuration; see migration status --full'),
    requirement(e=>!e.modules.some(m=>m.legacy.state!=='missing'&&m.state!=='both'||invalidState(m)),
        'Convert all valid legacy module descriptors before project configuration'),
    requirement(e=>!e.diagnostics.some(d=>d.severity==='error'&&['scan-failed','duplicate-legacy-module','duplicate-current-module','unknown-legacy-template'].includes(d.code)),
        'Invalid or incomplete module inventory; see migration status --full'),
    requirement(e=>!invalidState(e.version)&&e.version.state!=='legacy-only','Convert the legacy version before project configuration')
)('project conversion');

/** Keep the conversion command's first-error precedence, although the
 * reusable independent requirements return all findings. */
export function validateProjectConversion(e:ProjectConversionEvidence):void{
    const first=inventoryRequirements(e)[0];
    if(first!==undefined)throw Error(first);
}

const mappedFields=new Set(['name','description','parents','properties','templates','scripts','packageManager','versionFile','templateDir','throttle','defaultEnv','log','status','profile']);
const reportingFields=['log','status','profile'];
const keys=(doc:DocumentObject)=>Object.keys(doc).sort();
const managerWarning=(manager:string,includeFollowUp:boolean)=>
    'Legacy packageManager '+manager+' is replaced by pnpm in V2 workflows. '+(includeFollowUp?'Run admin migration package-manager and review the lockfile before running them.':'Review the lockfile and retained package manager settings.');

function configurationWarnings(legacy:DocumentObject,properties:DocumentObject,manager:string,includeFollowUp:boolean):readonly string[]{
    return [
        ...(manager==='pnpm'?[]:[managerWarning(manager,includeFollowUp)]),
        ...(properties.workspaceDependencyVersion===undefined?['V2 internal dependency links use workspace:*; external dependency versions remain in properties.']:[]),
        ...(legacy.throttle===undefined?[]:['Legacy throttle not migrated; V2 uses machine-local config.yaml localWorkers.']),
        ...keys(optionalDocumentObject(legacy.defaultEnv,'defaultEnv')).map(k=>'Legacy defaultEnv.'+k+' not migrated; configure the environment separately.'),
        ...keys(legacy).filter(k=>!mappedFields.has(k)).map(k=>'Legacy configuration field '+k+' not migrated; review manually.'),
        ...reportingFields.filter(k=>legacy[k]!==undefined).map(k=>'Legacy '+k+' setting not migrated; V2 uses its own session reporting.')
    ];
}
export interface LegacyProjectInputs {
    readonly legacy:DocumentObject;
    readonly properties:DocumentObject;
    readonly scripts:DocumentObject;
    readonly legacyManager:string;
    readonly runner:'node'|'jest';
    readonly warnings:readonly string[];
}
export function legacyProjectInputs(legacy:DocumentObject,testRunner:string|undefined,includeFollowUp:boolean):LegacyProjectInputs{
    const properties=optionalDocumentObject(legacy.properties,'properties');
    const scripts=optionalDocumentObject(legacy.scripts,'scripts');
    const legacyManager=legacy.packageManager??'yarn';
    if(!nonBlank(legacyManager)||!(/^[a-zA-Z0-9_-]+$/.test(legacyManager)))throw Error('Invalid legacy packageManager');
    if(legacy.versionFile!==undefined&&legacy.versionFile!=='version.txt'&&legacy.versionFile!=='${laobanDirectory}/version.txt')
        throw Error('Custom legacy versionFile requires manual migration');
    const runner=testRunner??properties.testRunner??(Object.hasOwn(properties,'jest')?'jest':'node');
    if(runner!=='node'&&runner!=='jest')throw Error('testRunner must be node or jest');
    return {legacy,properties,scripts,legacyManager,runner,warnings:configurationWarnings(legacy,properties,legacyManager,includeFollowUp)};
}

export function projectConfigurationDocument(inputs:LegacyProjectInputs,catalogue:string,catalogNames:readonly string[],
                                             bundlePaths:readonly string[],translation:Pick<LegacyScriptTranslation,'selected'|'migrated'>){
    const {legacy,properties,runner}=inputs;
    const document:DocumentObject={
        ...(legacy.name===undefined?{}:{name:legacy.name}),...(legacy.description===undefined?{}:{description:legacy.description}),
        ...(catalogNames.length?{templates:catalogue}:{}),
        parents:bundlePaths.map(p=>p.slice('.laoban/'.length,-'.yaml'.length)),
        properties:{...properties,packageManager:'pnpm',testRunner:runner},
        ...(translation.selected.length?{scripts:translation.migrated}:{})
    };
    const warnings=properties.packageManager!==undefined&&properties.packageManager!=='pnpm'?
        ['Legacy properties.packageManager replaced by pnpm for V2 workflows.']:[];
    return {document,warnings};
}
