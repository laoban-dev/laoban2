import {canonicaliseContribution} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {nonBlank,parseProject,readVersionSnapshot,rootTemplateContext} from '@laoban/module-discovery';
import {releaseVersion} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';
import {isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {inspectPackageCompatibility} from './migration-package-compatibility';
import {discoverLegacyProject} from './migration-legacy-project-inventory';
import {discoverLegacyTemplates} from './migration-legacy-template-inventory';
import {discoverMigrationModules} from './migration-module-inventory';
import {currentCatalogueDeclaration,currentCatalogueExclusion,discoverCurrentCatalogue} from './migration-current-template-inventory';
import type {LoadWorkspace} from './index';
import {assessMigrationReadiness} from './migration-readiness';
import type {UpdateAccess} from '@laoban/generation';
import {migrationPair,migrationCounts,present,migrationStatus,rootFileManagement,migrationFindings} from './migration-evidence';
import type {MigrationDiagnostic,MigrationFile,MigrationInventory,RootFileManagement} from './migration-evidence';
import {migrationSourceAccess,slash} from './migration-source-access';
import type {MigrationPaths} from './migration-source-access';
import {validateLegacyConfig} from './migration-document-validation';

export {migrationPair,migrationCounts} from './migration-evidence';
export type {MigrationState,MigrationDiagnostic,MigrationFile,MigrationPair,MigrationModule,MigrationTemplate,MigrationReference,MigrationTemplateReference,MigrationCounts,MigrationInventory} from './migration-evidence';
export {bundledTarget,findMigrationRoot} from './migration-source-access';
export type {MigrationPaths} from './migration-source-access';

/** Read-only acquisition. Each bad input becomes a finding, rather than
 * aborting discovery of the rest of the workspace. No document contents are
 * included in output (in particular template .env/.npmrc contents). */
export async function discoverMigration(files:LocalFileAccess,paths:MigrationPaths,formats:StructuredFileFormats,root:string,
                                        loadWorkspace:LoadWorkspace,syntax?:ExecutorSyntax,legacyResources:ReadonlyMap<string,string>=new Map(),packageCompatibility=false,readinessAccess?:Pick<UpdateAccess,'observe'>):Promise<MigrationInventory>{
    const {join}=paths;
    const source=migrationSourceAccess(files,paths,formats,root,legacyResources);
    const {label,ordinary,inspect}=source;
    const diagnostics:MigrationDiagnostic[]=[];
    const add=(severity:MigrationDiagnostic['severity'],code:string,path:string,message:string)=>diagnostics.push({severity,code,path:label(path),message});
    const err=(code:string,path:string,message:string)=>add('error',code,path,message);
    const warn=(code:string,path:string,message:string)=>add('warning',code,path,message);
    const report=(code:string,path:string,result:ErrorsOr<unknown>)=>{
        diagnostics.push(...migrationFindings(code,label(path),result));
        return !isErrors(result);
    };
    const document:typeof source.document=async(path,...validations)=>{
        const evidence=await source.document(path,...validations);
        diagnostics.push(...evidence.diagnostics);
        return evidence;
    };
    const legacyPath=join(root,'laoban.json'),currentPath=join(root,'.laoban','laoban.yaml');
    const legacy=await document(legacyPath,d=>validateLegacyConfig(label(legacyPath),d));
    const current=await document(currentPath,
        d=>migrationFindings('invalid-current-config',label(currentPath),parseProject(files.paths,root,d)),
        d=>migrationFindings('invalid-current-config',label(currentPath),canonicaliseContribution(currentPath,d,syntax)));
    const legacyProject=await discoverLegacyProject(source,legacyPath,legacy);
    diagnostics.push(...legacyProject.diagnostics);
    const identityConflict=nonBlank(legacy.file.name)&&nonBlank(current.file.name)&&legacy.file.name!==current.file.name;
    if(identityConflict)err('project-identity-conflict',currentPath,'Legacy and current project names differ');
    const project=migrationPair(legacy.file,current.file,identityConflict);
    const legacyCatalogue=await discoverLegacyTemplates(source,root,legacy.file,legacyProject.registrations);
    diagnostics.push(...legacyCatalogue.diagnostics);
    const {templates:legacyTemplates,registrations:legacyRegistrations,references:legacyTemplateReferences,excluded}=legacyCatalogue;
    const {parents:legacyParents,scripts:legacyScripts,parentsUnresolved:legacyParentsUnresolved}=legacyProject;
    const oldVersion=join(root,'version.txt'),newVersion=join(root,'.laoban','version.yaml');
    async function legacyVersion():Promise<MigrationFile>{
        const path=label(oldVersion);
        try{
            const kind=await ordinary(oldVersion);
            if(kind===undefined)return {path,state:'missing'};
            if(kind!=='file'){err('invalid-version',oldVersion,'Expected ordinary version file');return {path,state:'invalid'};}
            const version=new TextDecoder('utf-8',{fatal:true}).decode(await files.readBytes(oldVersion)).trim();
            const checked=releaseVersion(version);
            return report('invalid-version',oldVersion,checked)?{path,state:'valid',version}:{path,state:'invalid'};
        }catch(e){err('invalid-version',oldVersion,String(e));return {path,state:'invalid'};}
    }
    async function currentVersion():Promise<MigrationFile>{
        const path=label(newVersion);
        try{
            if(await ordinary(newVersion)===undefined)return {path,state:'missing'};
            const snapshot=await readVersionSnapshot(files,root,formats);
            if(isErrors(snapshot)){report('invalid-version',newVersion,snapshot);return {path,state:'invalid'};}
            return snapshot.value?{path,state:'valid',version:snapshot.value.state.version}:{path,state:'missing'};
        }catch(e){err('invalid-version',newVersion,String(e));return {path,state:'invalid'};}
    }
    const v1=await legacyVersion(),v2=await currentVersion();
    const versionConflict=v1.state==='valid'&&v2.state==='valid'&&v1.version!==v2.version;
    if(versionConflict)warn('version-difference',newVersion,'Legacy and current versions differ');
    const version=migrationPair(v1,v2,versionConflict);
    const declaration=currentCatalogueDeclaration(paths,currentPath,current.document?.templates);
    const excludedDirectories=new Set([...excluded,...currentCatalogueExclusion(source,root,declaration)]);
    const moduleInventory=await discoverMigrationModules(source,root,excludedDirectories,
        {registrations:legacyRegistrations,parentsUnresolved:legacyParentsUnresolved},packageCompatibility);
    diagnostics.push(...moduleInventory.diagnostics);
    const {modules,packageDescriptors}=moduleInventory;
    const catalogue=await discoverCurrentCatalogue(source,paths,root,currentPath,current,declaration,loadWorkspace);
    diagnostics.push(...catalogue.diagnostics);
    const {templates:currentTemplates,currentComplete,loadedWorkspace}=catalogue;
    const manifest=await document(join(root,'package.json'));
    const pnpmWorkspace=await document(join(root,'pnpm-workspace.yaml'));
    const lockfiles:string[]=[];
    for(const lock of ['yarn.lock','package-lock.json','pnpm-lock.yaml']){
        try{const kind=await ordinary(join(root,lock));if(kind!==undefined)lockfiles.push(lock);}
        catch(e){warn('package-manager-lock-inspection',join(root,lock),String(e));}
    }
    const manager=manifest.document?.packageManager;
    // The manifest may contain private settings. Expose only a bounded package-manager identifier.
    const declared=typeof manager==='string'&&/^[a-zA-Z0-9@.+-]{1,150}$/.test(manager)?manager:undefined;
    const rootTemplate=current.document?.template;
    const rootContext=loadedWorkspace&&rootTemplateContext(files.paths,loadedWorkspace.projects[0]);
    if(rootContext&&isErrors(rootContext))report('invalid-root-template',currentPath,rootContext);
    const effective=rootContext&&!isErrors(rootContext)?rootContext.value?.module.effectiveTemplate:undefined;
    const rootFile=(target:string):RootFileManagement=>rootFileManagement({
        currentState:current.file.state,workspaceLoaded:!!loadedWorkspace,contextInvalid:!!rootContext&&isErrors(rootContext),files:effective?.files
    },target);
    const packageManager=manifest.file.state==='missing'&&pnpmWorkspace.file.state==='missing'&&!lockfiles.length&&rootTemplate===undefined?undefined:{
        ...(declared===undefined?{}:{declared}),manifest:manifest.file.state,workspace:pnpmWorkspace.file.state,lockfiles,
        ...(typeof rootTemplate==='string'?{rootTemplate}:{}),rootFiles:{manifest:rootFile('package.json'),workspace:rootFile('pnpm-workspace.yaml')}
    };
    if(packageCompatibility){
        diagnostics.push(...await inspectPackageCompatibility(files,formats,loadedWorkspace,packageDescriptors,{
            observe:async(directory,target)=>{
                const path=join(root,directory,target);
                const kind=await ordinary(path);
                if(kind===undefined)return {kind:'missing'};
                if(kind==='directory')return {kind:'directory'};
                if(kind!=='file')throw Error('Nonordinary package preview target');
                return {kind:'file',bytes:await files.readBytes(path)};
            }
        },current.file.state!=='missing'&&!loadedWorkspace));
    }
    const anyOld=present(legacy.file)||present(v1)||legacyTemplates.length>0||modules.some(m=>present(m.legacy));
    const anyNew=await inspect(join(root,'.laoban'))!==undefined||present(current.file)||present(v2)||currentTemplates.length>0||modules.some(m=>present(m.current));
    if(!present(legacy.file)&&anyOld)err('missing-legacy-root',legacyPath,'Legacy artifacts exist without a legacy project configuration');
    if(!present(current.file)&&anyNew)err('missing-current-root',currentPath,'Current artifacts exist without a current project configuration');
    const status=migrationStatus({legacy:legacy.file,current:current.file,anyOld,anyNew});
    const evidence:Omit<MigrationInventory,'readiness'>={root:slash(root),status,legacyCleanup:anyOld||lockfiles.some(l=>l!=='pnpm-lock.yaml')?'pending':'not-detected',project,version,modules,templates:{legacy:legacyTemplates,current:currentTemplates,currentComplete},
        ...(packageManager?{packageManager}:{}),legacyParents,legacyTemplateReferences,legacyScripts,diagnostics,summary:{project:migrationCounts([project]),version:migrationCounts([version]),modules:migrationCounts(modules),
            templates:{legacy:legacyTemplates.length,current:currentTemplates.length},errors:diagnostics.filter(d=>d.severity==='error').length,warnings:diagnostics.filter(d=>d.severity==='warning').length}};
    return {...evidence,readiness:await assessMigrationReadiness(evidence,files,formats,loadedWorkspace,readinessAccess)};
}
