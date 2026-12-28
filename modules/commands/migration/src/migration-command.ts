import {packageCompatibilityCode,packageCompatibilityUnavailable,renderPackageCompatibility} from './migration-package-compatibility';
import {findMigrationRoot,discoverMigration} from './migration-inventory';
import type {MigrationInventory,MigrationCounts,MigrationPair,MigrationDiagnostic} from './migration-inventory';
import type {MigrationCommandServices} from './index';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';

export interface MigrationStatusOptions {readonly directory?:string;readonly full?:boolean;readonly diagnostics?:boolean;readonly json?:boolean}
const title=(status:MigrationInventory['status'])=>({
    'not-started':'Not started','in-progress':'In progress','new-only':'New only','partial':'Partial'
})[status];
const pairText=(pair:MigrationPair)=>pair.state+' (V1: '+pair.legacy.state+', V2: '+pair.current.state+')';
const diagnosticCount=(inventory:MigrationInventory)=>
    'Diagnostics: '+inventory.summary.errors+' error(s), '+inventory.summary.warnings+' warning(s)'+
    (inventory.readiness.validation?'; '+inventory.readiness.validation.findings.length+' project validation finding(s)':'');

function diagnosticAction(d:MigrationDiagnostic):string{
    switch(d.code){
        case packageCompatibilityCode:
            return d.sourceKind==='url'||d.sourceKind==='git'
                ?'Review the dependency source. Prefer a registry version, or set blockExoticSubdeps: false in pnpm-workspace.yaml (edit its source template if managed) after reviewing the workspace-wide security implications.'
                :'Review the dependency source and use a supported, portable pnpm specifier.';
        case packageCompatibilityUnavailable:
            return 'Resolve workspace settings, template or manifest generation issues, then rerun migration status to check effective dependencies.';
        case 'unsupported-post-processor':
        case 'unsupported-templating':
        case 'unsupported-template-directory':
            return 'Review the legacy template behaviour and reproduce it in V2 if still needed.';
        case 'missing-template-source':
        case 'missing-current-template-source':
        case 'unresolved-template-source':
        case 'external-current-template-source':
        case 'unresolved-post-processor-input':
            return 'Locate the intended source file and correct its reference; do not invent missing template contents.';
        case 'missing-legacy-parent':
        case 'unresolved-legacy-parent':
        case 'unresolved-legacy-template-parent':
        case 'unresolved-legacy-template':
            return 'Make the referenced configuration or template available locally and correct the reference if needed.';
        case 'unknown-legacy-template':
        case 'unresolved-module-template':
        case 'unregistered-legacy-template':
        case 'unregistered-current-template':
            return 'Check the template registrations and the module template names.';
        case 'module-identity-conflict':
        case 'project-identity-conflict':
            return 'Compare the V1 and V2 descriptors and reconcile their names before continuing.';
        case 'version-difference':
            return 'Decide which version is intended and reconcile the version files.';
        case 'missing-current-root':
            return 'Review the project conversion; run admin migration project if the V2 configuration has not been created.';
        case 'missing-legacy-root':
            return 'Check whether the legacy root configuration was removed intentionally or needs restoring.';
        case 'invalid-root-template':
        case 'current-workspace-validation':
            return 'Correct the reported V2 configuration or template validation issues and rerun status.';
        default:
            return 'Review the reported issue at the indicated path and rerun migration status.';
    }
}
function diagnosticLines(inventory:MigrationInventory):string[]{
    if(!inventory.diagnostics.length)return ['  No migration diagnostics.'];
    return inventory.diagnostics.flatMap(d=>[
        '  '+d.severity.toUpperCase()+' ['+d.code+'] '+d.path+': '+d.message,
        '    Action: '+diagnosticAction(d)
    ]);
}
export function renderMigrationDiagnostics(inventory:MigrationInventory):string{
    return ['Migration diagnostics: '+inventory.root,diagnosticCount(inventory),
        ...(inventory.readiness.reasons.length?['',inventory.readiness.validation?'Proposed project validation:':'Conversion readiness:',...inventory.readiness.reasons.map(r=>'  '+r)]:[]),
        '',...diagnosticLines(inventory)].join('\n')+'\n';
}
export function renderMigrationStatus(inventory:MigrationInventory,full=false,showHints=true):string{
    const {summary:s}=inventory;
    const line=(name:string,count:Pick<MigrationCounts,'legacy'|'current'>)=>name.padEnd(25)+String(count.legacy).padStart(10)+String(count.current).padStart(12);
    const readiness=inventory.readiness;
    const readinessTitle=({'not-started':'Not started','incomplete':'Incomplete','blocked':'Blocked','ready-for-verification':'Ready for verification','not-applicable':'Not applicable (new-only project)'})[readiness.state];
    const statusTitle=readiness.state==='ready-for-verification'?readinessTitle:title(inventory.status);
    const lines=[
        'Migration status: '+statusTitle,'Project: '+inventory.root,
        ...(statusTitle===readinessTitle?[]:['Conversion readiness: '+readinessTitle]),'Legacy cleanup: '+(inventory.legacyCleanup==='pending'?'Pending (legacy files retained)':'No known legacy artifacts detected'),
        ...readiness.reasons.map(r=>'  '+r),
        ...(full&&readiness.validation?readiness.validation.findings.map(f=>'    '+f.directory+'/'+f.file+': '+f.message):[]),
        ...(readiness.pendingFiles.length?['Files awaiting generation: '+readiness.pendingFiles.length,...(full?readiness.pendingFiles.map(p=>'  '+p):[])]:[]),'',
        ''.padEnd(25)+'  Laoban 1    Laoban 2',
        line('Project configuration',s.project),line('Module descriptors',s.modules),line('Templates (known)',s.templates),line('Version configuration',s.version),'',
        'Module pairs: '+s.modules.both+' both, '+s.modules.legacyOnly+' legacy only, '+s.modules.newOnly+' new only, '+s.modules.invalid+' invalid, '+s.modules.conflict+' conflict',
        'Legacy configuration references: '+inventory.legacyParents.length,
        'Legacy template references: '+inventory.legacyTemplateReferences.length,
        'Legacy script declarations: '+inventory.legacyScripts.length,
        diagnosticCount(inventory)
    ];
    if(inventory.packageManager){
        const pm=inventory.packageManager;
        lines.push('Package manager: '+(pm.declared??'not declared')+'; pnpm workspace: '+pm.workspace+'; lockfiles: '+(pm.lockfiles.join(', ')||'none'));
        lines.push('Root files: package.json '+pm.rootFiles.manifest+'; pnpm-workspace.yaml '+pm.rootFiles.workspace+(pm.rootTemplate?' (template '+pm.rootTemplate+')':''));
    }
    lines.push(renderPackageCompatibility(inventory.diagnostics,false).trimEnd()+
        (!inventory.templates.currentComplete?' (literal declarations only; convert project for generated preview)':''));
    if(!inventory.templates.currentComplete&&(inventory.project.current.state!=='missing'||inventory.templates.current.length>0))lines.push('Current template inventory is incomplete; see diagnostics.');
    if(full){
        lines.push('','Project configuration: '+pairText(inventory.project),
            '  '+inventory.project.legacy.path,'  '+inventory.project.current.path,
            'Version configuration: '+pairText(inventory.version),
            '  '+inventory.version.legacy.path+(inventory.version.legacy.version?' = '+inventory.version.legacy.version:''),
            '  '+inventory.version.current.path+(inventory.version.current.version?' = '+inventory.version.current.version:''),
            '', 'Modules:');
        for(const m of inventory.modules){
            lines.push('  '+m.directory+': '+pairText(m));
            if(m.legacy.state!=='missing')lines.push('    V1 '+m.legacy.path+(m.legacy.name?' ('+m.legacy.name+')':'')+(m.legacy.template?' template='+m.legacy.template:''));
            if(m.current.state!=='missing')lines.push('    V2 '+m.current.path+(m.current.name?' ('+m.current.name+')':'')+(m.current.template?' template='+m.current.template:''));
        }
        for(const side of ['legacy','current'] as const){
            lines.push('',side==='legacy'?'Legacy templates:':'Current templates:');
            for(const t of inventory.templates[side])lines.push('  '+t.name+' ['+t.state+'] '+t.path,...t.sources.map(s=>'    '+s));
        }
        lines.push('','Legacy configuration references:');
        for(const ref of inventory.legacyParents)lines.push('  '+ref.from+' -> '+ref.reference+' ['+ref.state+']');
        lines.push('','Legacy template references:');
        for(const ref of inventory.legacyTemplateReferences)lines.push('  '+ref.from+' -> '+ref.reference+' ['+ref.kind+', '+ref.state+']');
        lines.push('','Legacy script declarations:');
        for(const script of inventory.legacyScripts)lines.push('  '+script.name+' ['+script.from+']');
        lines.push('','Diagnostics:');
        lines.push(...diagnosticLines(inventory));
    }else if(showHints&&inventory.diagnostics.length){
        lines.push('','Run with --diagnostics to see the issues and suggested actions.',
            'Run with --full for the complete migration report.');
    }
    return lines.join('\n')+'\n';
}

export async function migrationStatus(context:ExecutionContext,services:MigrationCommandServices,options:MigrationStatusOptions):Promise<void>{
    const root=reportOutcome(await findMigrationRoot(services.configFiles,services.migrationPaths,options.directory??services.cwd()),services.error);
    const inventory=await discoverMigration(services.configFiles,services.migrationPaths,services.formats,root,services.loadWorkspace,services.executors?.syntax,services.legacyResources,true,services.updateAccess?.(root));
    const text=options.json?JSON.stringify(inventory)+'\n':
        options.diagnostics&&!options.full?renderMigrationDiagnostics(inventory):renderMigrationStatus(inventory,!!options.full);
    context.output(text);
}
