import {registerServeCommand} from './serve-command';
import {serveWorkbench} from '@laoban/gui';
import type {WorkbenchRequest} from '@laoban/gui';
import {versionReport} from './version';
import {nativeReleaseNotesAccess} from './release-notes-access';
import {registerSmbCommands} from './smb-command';
import {nativeImpactService} from './impact-service';
import {nativeScriptExecutor} from './worker-dispatch';
import {registerWorkerCommands,nativeWorkerServices} from './worker-command';
import type {WorkerCommandServices} from './worker-command';
import {localCwd,runCommandApplication} from '@laoban/cli-commander';
import type {WorkerScriptLauncher} from '@laoban/node-worker';
import {typescriptArchitecture,typescriptComplexity} from '@laoban/architecture-typescript';
import {nativeArchitectureSources} from '@laoban/architecture-local';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {systemClock} from '@laoban/observability';
import type {Output,Clock} from '@laoban/observability';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import {mapErrorsOr} from '@laoban/errors';
import {observationSystems,observationOptions,runWithObservability} from '@laoban/command-support';
import type {GlobalOptions,ClipboardWriter} from '@laoban/command-support';
import {registerZipCommands,nativeZipServices,observedZip} from '@laoban/command-zip';
import type {ZipCommandServices} from '@laoban/command-zip';
import {registerInitCommands} from '@laoban/command-init';
import type {InitCommandServices} from '@laoban/command-init';
import {registerCleanCommands,registerCleanAdminCommands,nativeCleanServices,nativeRemovalAccess} from '@laoban/command-clean';
import type {CleanCommandServices} from '@laoban/command-clean';
import {registerInspectCommands,registerInspectAdminCommands,registerQualityMetricsCommands,nativeInspectServices} from '@laoban/command-inspect';
import type {InspectCommandServices} from '@laoban/command-inspect';
import {registerMigrationCommands,nativeMigrationServices} from '@laoban/command-migration';
import type {MigrationCommandServices} from '@laoban/command-migration';
import {registerUpdateCommands,nativeUpdateServices} from '@laoban/command-update';
import type {UpdateCommandServices} from '@laoban/command-update';
import {registerScriptCommands,nativeScriptServices,invokeScript} from '@laoban/command-script';
import type {ScriptCommandServices} from '@laoban/command-script';
import {registerHistoryCommands} from '@laoban/command-history';
import type {HistoryCommandServices} from '@laoban/command-history';
import {nativeExecutors,nativeFileAccess,nativePnpmVersion,nativeExecutionDefaults} from '@laoban/node-execution';
import {createLocalWalker} from '@laoban/directory-walker-local';
import {nativePathOperations,localFileAccess,inspectLocalPath,inspectLocalFileRevision,inspectLocalTarget,readLocalDirectoryEntries,readLocalTextFile,readLocalBinaryFile,replaceLocalTextFile,createLocalTextFile,renameLocalFile} from '@laoban/filesystem-local';
import {createLocalModuleServices} from '@laoban/module-discovery/local';
import {createLocalInit,nativeInitServices} from '@laoban/node-init';
import {gitProjectRoot,localGitChanges,localGitSnapshot,nativeDeliveryAccess,localReleaseTags,profileGitProcesses,nativeOnboardGit} from '@laoban/node-git';
import {copyLocalClipboard} from '@laoban/node-clipboard';
import {localUpdateAccess,localMigrationAccess,localPackageManagerMigrationAccess} from '@laoban/node-generation';
import {localFiles,zipWriter,decodeArchive,archiveContainsMember} from '@laoban/zip-io';
import {localSessionStore,localInstanceLogStore,localObservationStore,localLogPaths,localSessionEnvironment,decodeLocalOutput,localSessionHistorySnapshotStore} from '@laoban/node-session';
import {registerPatchCommands,registerReleaseCommands,patchSessions,compactDeliveryHistoryRecord,registerOnboardCommands} from '@laoban/command-patch';
import type {PatchServices,OnboardAccess,ReleaseCommandServices} from '@laoban/command-patch';
import {standardFileFormats} from '@laoban/config-discovery';
import {yamlFileFormat} from '@laoban/yaml-format';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import {filesystemSessionData,withIncompleteSessionTimeout} from '@laoban/session';
import type {ByteOutput} from '@laoban/session';

export type CommandServices=WorkerCommandServices & ZipCommandServices & InitCommandServices & CleanCommandServices &
    Pick<PatchServices,'patchAccess'|'decodeDelivery'|'hasDeliveryManifest'|'rebaseArchive'|'impactService'> & ReleaseCommandServices & InspectCommandServices & MigrationCommandServices & UpdateCommandServices & ScriptCommandServices & Omit<HistoryCommandServices,'list'> & {readonly copyToClipboard?:ClipboardWriter;readonly onboard:OnboardAccess;readonly serveWorkbench:(request:WorkbenchRequest)=>Promise<void>};

export function registerCommands<C>(cli:CliTypeclass<C>,root:C,services:CommandServices):void{
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    cli.option(root,'--clip','Copy output to clipboard');
    const patches={...services,...patchSessions(services)};
    registerPatchCommands(cli,root,patches);
    registerReleaseCommands(cli,root,{...services,releaseAccess:{...services.releaseAccess,
        // Omit project/registry numbering and avoid creating a history snapshot.
        deliverySessions:async directory=>patches.readDeliverySessions(await patches.patchAccess.root(directory),undefined,undefined,{bypassSnapshot:true})}});
    const admin=cli.command(root,'admin');
    cli.description(admin,'Inspect and maintain Laoban projects');
    registerOnboardCommands(cli,root,admin,patches);
    // Register the same handlers in admin and retain the previous paths invisibly.
    for(const [parent,hidden] of [[admin,false],[root,true]] as const){
        registerZipCommands(cli,root,services,parent,hidden);
        registerInitCommands(cli,root,services,parent,hidden);
        registerCleanCommands(cli,root,services,parent,hidden);
        registerInspectCommands(cli,root,services,parent,hidden);
        registerUpdateCommands(cli,root,services,parent,hidden);
    }
    registerSmbCommands(cli,admin,services.output);
    registerWorkerCommands(cli,root,admin,services,launchWorkerScript);
    registerCleanAdminCommands(cli,root,admin,services);
    registerMigrationCommands(cli,root,admin,services);
    registerInspectAdminCommands(cli,root,admin,services);
    const metrics=registerHistoryCommands(cli,root,admin,{sessionData:services.sessionData,configFiles:services.configFiles,loadProject:services.loadProject,list:directory=>services.cleanup.list(directory),
        observationSource:services.observationSource,logPaths:services.logPaths,cwd:services.cwd,output:services.output,error:services.error,
        ...(services.currentSession?{currentSession:services.currentSession}:{}),
        ...(services.inheritedSession?{inheritedSession:services.inheritedSession}:{})});
    registerQualityMetricsCommands(cli,root,metrics,services);
    registerCommand(cli, admin, {
        name: 'systems', description: 'List observation systems',
        action: async () => {
            // Validate global options consistently, even for this read-only command.
            await runWithObservability(cli.options<GlobalOptions>(root), services.output, async context => {
                for (const [name, description] of Object.entries(observationSystems))
                    context.output(name + ': ' + description + '\n');
            });
        }
    });
    cli.helpGroups(admin,[
        {title:'Project maintenance',commands:['init','onboard','migration','update','clean','clean-empty','zip']},
        {title:'Project knowledge',commands:['config','components','modules','module-graph','variables','scripts','templates']},
        {title:'Quality',commands:['quality','architecture','debt','validate']},
        {title:'Execution history',commands:['log','status','sessions','profile','metrics']},
        {title:'Infrastructure',commands:['smb','worker','systems']}
    ]);
    registerCommand(cli,root,{name:'version',description:'Show Laoban, runtime and project versions (also --version, -V)',
        action:async()=>{services.output(await versionReport(services));}});
    registerServeCommand(cli,root,patches);
    registerScriptCommands(cli,root,services);
}

export const nativeCommandServices=(output:Output,error:Output,scriptOutput?:ByteOutput,formats:StructuredFileFormats=standardFileFormats(yamlFileFormat),clock:Pick<Clock,'currentTime'>=systemClock,discoverPool=nativeWorkerServices.discoverPool):CommandServices=>{
    const {walkProjectFilesWith,listProjectFiles,walkAllFiles}=createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
    const {discoverLocalProject,loadLocalWorkspace}=createLocalModuleServices(localFileAccess,walkProjectFilesWith,formats);
    const files=nativeFileAccess(nativePathOperations,inspectLocalPath,readLocalDirectoryEntries);
    const executors=nativeExecutors(files,inspectLocalTarget);
    const loadWorkspace=(directory:string)=>loadLocalWorkspace(directory,executors.syntax);
    const inspect=nativeInspectServices(localFileAccess,discoverLocalProject,loadWorkspace,formats,executors.syntax);
    const cleanup={...files,readText:readLocalTextFile,readBytes:readLocalBinaryFile,replaceText:replaceLocalTextFile};
    const init=createLocalInit(inspectLocalPath,readLocalDirectoryEntries,localFiles(listProjectFiles),decodeArchive);
    const patchAccess=nativeDeliveryAccess(gitProjectRoot);
    const services:CommandServices={...nativeWorkerServices,discoverPool,impactService:nativeImpactService(localFileAccess,formats,discoverLocalProject),patchAccess,releaseAccess:{...patchAccess,releaseTags:localReleaseTags},releaseNotesAccess:nativeReleaseNotesAccess(formats),decodeDelivery:decodeArchive,hasDeliveryManifest:file=>archiveContainsMember(file,'change.yaml'),
        rebaseArchive:async(context,directory,handover)=>{
            const modifiedAt=context.clock.currentTime(),extra=(handover?.members??[]).map(member=>({...member,modifiedAt}));
            if(handover?.sessionId&&/^[A-Za-z0-9_-]+$/.test(handover.sessionId)){
                // Only this check's existing session evidence, not the
                // developer's entire log history or machine configuration.
                const marker=nativePathOperations.join(directory,'.laoban');
                const sessionRoot=nativePathOperations.join(marker,'sessions');
                const sessions=nativePathOperations.join(sessionRoot,handover.sessionId);
                if(await inspectLocalPath(marker)==='directory'&&await inspectLocalPath(sessionRoot)==='directory'&&await inspectLocalPath(sessions)==='directory'){
                    const source=localFiles(root=>walkAllFiles(()=>true,root));
                    let remaining=16*1024*1024;const omitted:string[]=[];
                    const paths=[...await source.listFiles(sessions)].sort((a,b)=>Number(!/(?:(?:session|result)\.json|laoban-failure-[^/]+\.md)$/.test(a))-Number(!/(?:(?:session|result)\.json|laoban-failure-[^/]+\.md)$/.test(b))||a.localeCompare(b));
                    for(const path of paths){
                        if(remaining<=0){omitted.push(path);continue;}
                        const content=await source.readFileContent(sessions,path);
                        if(content.bytes.length>remaining){omitted.push(path);continue;}
                        remaining-=content.bytes.length;
                        extra.push({...content,path:'.laoban/handover/sessions/'+handover.sessionId+'/'+path});
                    }
                    if(omitted.length)extra.push({path:'.laoban/handover/evidence-omitted.txt',bytes:new TextEncoder().encode('Session evidence exceeds 16 MiB; retained locally. Omitted:\n'+omitted.join('\n')),modifiedAt});
                }
            }
            return observedZip(context,directory,walkProjectFilesWith,gitProjectRoot,localFiles,clock=>{
                const writer=zipWriter(clock);return (root,files)=>writer(root,[...files,...extra]);
            },localGitSnapshot);
        },
        ...nativeZipServices(walkProjectFilesWith,gitProjectRoot,localFiles,zipWriter,localGitSnapshot),init:nativeInitServices(init),...inspect,
        ...nativeMigrationServices(localFileAccess,loadWorkspace,formats,nativePathOperations,executors.syntax),
        completionAccess:nativeRemovalAccess(cleanup),
        onboard:{...nativeOnboardGit,...nativeRemovalAccess(cleanup),resources:()=>init.defaultDemoSource().loadDemo('typescript'),
            createConfig:(root,path,bytes)=>localMigrationAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries).create('.',path,bytes),
            createText:createLocalTextFile,replaceText:replaceLocalTextFile},
        migrationWorkflowSource:()=>init.defaultDemoSource().loadDemo('typescript'),
        loadProposedMigrationWorkspace:(root,files)=>{
            if(!files.readDirectoryEntries)throw Error('Proposed workspace requires directory listings');
            const walker=createLocalWalker(files.readDirectoryEntries,async path=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(await files.readBytes(path)));
            return createLocalModuleServices(files,walker.walkProjectFilesWith,formats).loadLocalWorkspace(root,executors.syntax);
        },
        discoverPnpmVersion:nativePnpmVersion,
        packageManagerMigrationAccess:root=>localPackageManagerMigrationAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),
        migrationAccess:root=>localMigrationAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),
        architectureSources:nativeArchitectureSources(inspect.configFiles,walkProjectFilesWith),
        replaceQualityFile:replaceLocalTextFile,createQualityReport:createLocalTextFile,
        architectureLanguages:()=>new Map([['typescript',typescriptArchitecture]]),
        complexityLanguages:()=>new Map([['typescript',typescriptComplexity]]),
        ...nativeUpdateServices(localFileAccess,loadWorkspace,root=>localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),formats),
        ...nativeScriptServices(localFileAccess,loadWorkspace,executors,cleanup,root=>({sessions:localSessionStore(root),logs:localInstanceLogStore(root,renameLocalFile)}),root=>localObservationStore(root,cleanup),formats,localGitChanges,localGitSnapshot,{...nativeExecutionDefaults,...localSessionEnvironment,profileGitProcesses,logPaths:localLogPaths,decodeOutput:decodeLocalOutput},
            nativeScriptExecutor({...nativeWorkerServices,discoverPool,defaultWorkers:nativeExecutionDefaults.defaultWorkers},invokeScript)),
        ...nativeCleanServices(localFileAccess,cleanup,filesystemSessionData({...cleanup,fileRevision:inspectLocalFileRevision},localSessionHistorySnapshotStore(renameLocalFile),compactDeliveryHistoryRecord)),
        serveWorkbench,
        cwd:localCwd,output,error,copyToClipboard:copyLocalClipboard,...(scriptOutput?{scriptOutput}:{})};
    return {...services,sessionData:withIncompleteSessionTimeout(services.sessionData,async root=>
        mapErrorsOr(await loadRuntimeConfig(localFileAccess,root,formats,nativeExecutionDefaults.defaultWorkers),
            runtime=>runtime.sessionHistory.incompleteTimeoutMinutes),clock)};
};

/** Use the same command application as the process entrypoint, with a fresh
 * service composition scoped to the job. The worker never reloads its CLI. */
const launchWorkerScript:WorkerScriptLauncher=(args,output,scope)=>
    runCommandApplication(args,output,(out,error,bytes)=>({
        ...nativeCommandServices(out,error,bytes),
        cwd:()=>scope.cwd,
        currentSession:()=>scope.session.session,
        inheritedSession:()=>scope.session
    }),registerCommands);
