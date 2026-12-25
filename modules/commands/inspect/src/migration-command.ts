import {renderPackageCompatibility} from './migration-package-compatibility';
import {findMigrationRoot,discoverMigration} from './migration-inventory';
import type {MigrationInventory,MigrationCounts,MigrationPair} from './migration-inventory';
import type {InspectCommandServices} from './index';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {errors,makeErrorFromException} from '@laoban/errors';

export interface MigrationStatusOptions {readonly directory?:string;readonly full?:boolean;readonly json?:boolean;readonly clip?:boolean}
const title=(status:MigrationInventory['status'])=>({
    'not-started':'Not started','in-progress':'In progress','new-only':'New only','partial':'Partial'
})[status];
const pairText=(pair:MigrationPair)=>pair.state+' (V1: '+pair.legacy.state+', V2: '+pair.current.state+')';
export function renderMigrationStatus(inventory:MigrationInventory,full=false):string{
    const {summary:s}=inventory;
    const line=(name:string,count:Pick<MigrationCounts,'legacy'|'current'>)=>name.padEnd(25)+String(count.legacy).padStart(10)+String(count.current).padStart(12);
    const lines=[
        'Migration status: '+title(inventory.status),'Project: '+inventory.root,'',
        ''.padEnd(25)+'  Laoban 1    Laoban 2',
        line('Project configuration',s.project),line('Module descriptors',s.modules),line('Templates (known)',s.templates),line('Version configuration',s.version),'',
        'Module pairs: '+s.modules.both+' both, '+s.modules.legacyOnly+' legacy only, '+s.modules.newOnly+' new only, '+s.modules.invalid+' invalid, '+s.modules.conflict+' conflict',
        'Legacy configuration references: '+inventory.legacyParents.length,
        'Legacy template references: '+inventory.legacyTemplateReferences.length,
        'Legacy script declarations: '+inventory.legacyScripts.length,
        'Diagnostics: '+s.errors+' error(s), '+s.warnings+' warning(s)'
    ];
    if(inventory.packageManager){
        const pm=inventory.packageManager;
        lines.push('Package manager: '+(pm.declared??'not declared')+'; pnpm workspace: '+pm.workspace+'; lockfiles: '+(pm.lockfiles.join(', ')||'none'));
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
        for(const d of inventory.diagnostics)lines.push('  '+d.severity.toUpperCase()+' ['+d.code+'] '+d.path+': '+d.message);
    }
    return lines.join('\n')+'\n';
}

export async function migrationStatus(context:ExecutionContext,services:InspectCommandServices,options:MigrationStatusOptions):Promise<void>{
    const root=reportOutcome(await findMigrationRoot(services.configFiles,services.migrationPaths,options.directory??services.cwd()),services.error);
    const inventory=await discoverMigration(services.configFiles,services.migrationPaths,services.formats,root,services.loadWorkspace,services.executors?.syntax,services.legacyResources,true);
    const text=options.json?JSON.stringify(inventory)+'\n':renderMigrationStatus(inventory,!!options.full);
    context.output(text);
    if(options.clip){
        if(!services.copyToClipboard)reportOutcome(errors('Clipboard output is unavailable in this environment'),services.error);
        try{await services.copyToClipboard!(text);}
        catch(e){reportOutcome(makeErrorFromException('Copy migration status to clipboard',e),services.error);}
    }
}
