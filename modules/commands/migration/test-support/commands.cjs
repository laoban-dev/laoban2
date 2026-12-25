const {projectBindings,scriptBindings,updateBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const migration=require('../src');
const script=require('@laoban/command-script');
const update=require('@laoban/command-update');

function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    const admin=cli.command(root,'admin');
    migration.registerMigrationCommands(cli,root,admin,services);
    update.registerUpdateCommands(cli,root,services);
    script.registerScriptCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput,formats){
    const {localFileAccess,nativePathOperations,inspectLocalPath,readLocalDirectoryEntries,readLocalBinaryFile,listProjectFiles,testFormats}=projectBindings(require,formats);
    const scripts=scriptBindings(require,script,testFormats);
    const {createLocalInit}=require('@laoban/node-init');
    const {localFiles,decodeArchive}=require('@laoban/zip-io');
    const init=createLocalInit(inspectLocalPath,readLocalDirectoryEntries,localFiles(listProjectFiles),decodeArchive);
    const {createLocalWalker}=require('@laoban/directory-walker-local');
    const {createLocalModuleServices}=require('@laoban/module-discovery/local');
    const {localMigrationAccess,localPackageManagerMigrationAccess}=require('@laoban/node-generation');
    return {...updateBindings(require,update,testFormats),...scripts,
        ...migration.nativeMigrationServices(localFileAccess,scripts.loadWorkspace,testFormats,nativePathOperations,scripts.executors.syntax),
        migrationWorkflowSource:()=>init.defaultDemoSource().loadDemo('typescript'),
        loadProposedMigrationWorkspace:(root,files)=>{
            if(!files.readDirectoryEntries)throw Error('Proposed workspace requires directory listings');
            const walker=createLocalWalker(files.readDirectoryEntries,async path=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(await files.readBytes(path)));
            return createLocalModuleServices(files,walker.walkProjectFilesWith,testFormats).loadLocalWorkspace(root,scripts.executors.syntax);
        },
        discoverPnpmVersion:require('@laoban/node-execution').nativePnpmVersion,
        packageManagerMigrationAccess:root=>localPackageManagerMigrationAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),
        migrationAccess:root=>localMigrationAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),
        cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};
}
module.exports={registerCommands,nativeCommandServices};
