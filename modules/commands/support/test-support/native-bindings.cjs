// Test compositions use the same concrete functions as the CLI, but do not
// depend on the CLI package. Resolve using the caller's declared dependencies.
function walkerBindings(require){
    const fs=require('@laoban/filesystem-local');
    const walker=require('@laoban/directory-walker-local').createLocalWalker(fs.readLocalDirectoryEntries,fs.readLocalTextFile);
    return {...fs,...walker};
}
function projectBindings(require,formats){
    const bindings=walkerBindings(require);
    const testFormats=formats??require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
    return {...bindings,testFormats,...require('@laoban/module-discovery/local').createLocalModuleServices(bindings.localFileAccess,bindings.walkProjectFilesWith,testFormats)};
}
function fileBindings(require){
    const fs=require('@laoban/filesystem-local');
    const execution=require('@laoban/node-execution');
    const files=execution.nativeFileAccess(fs.nativePathOperations,fs.inspectLocalPath,fs.readLocalDirectoryEntries);
    const cleanup={...files,readText:fs.readLocalTextFile,readBytes:fs.readLocalBinaryFile,fileRevision:fs.inspectLocalFileRevision,replaceText:fs.replaceLocalTextFile};
    return {...fs,files,cleanup};
}
function scriptBindings(require,script,formats){
    const {localFileAccess,loadLocalWorkspace,discoverLocalProject,testFormats}=projectBindings(require,formats);
    const {files,cleanup,inspectLocalTarget,renameLocalFile}=fileBindings(require);
    const execution=require('@laoban/node-execution');
    const exec=execution.nativeExecutors(files,inspectLocalTarget);
    const session=require('@laoban/node-session');
    const {localGitChanges,localGitSnapshot}=require('@laoban/node-git');
    return {...script.nativeScriptServices(localFileAccess,directory=>loadLocalWorkspace(directory,exec.syntax),exec,cleanup,
        root=>({sessions:session.localSessionStore(root),logs:session.localInstanceLogStore(root,renameLocalFile)}),root=>session.localObservationStore(root,cleanup),testFormats,localGitChanges,localGitSnapshot,{...execution.nativeExecutionDefaults,...session.localSessionEnvironment,logPaths:session.localLogPaths,decodeOutput:session.decodeLocalOutput}),loadProject:discoverLocalProject};
}
function initBindings(require,init){
    const {inspectLocalPath,readLocalDirectoryEntries,listProjectFiles}=walkerBindings(require);
    const {localFiles,decodeArchive}=require('@laoban/zip-io');
    const {createLocalInit,nativeInitServices}=require('@laoban/node-init');
    const local=createLocalInit(inspectLocalPath,readLocalDirectoryEntries,localFiles(listProjectFiles),decodeArchive);
    return {init:nativeInitServices(local)};
}
function updateBindings(require,update,formats){
    const {localFileAccess,loadLocalWorkspace,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries,testFormats}=projectBindings(require,formats);
    const {localUpdateAccess}=require('@laoban/node-generation');
    return update.nativeUpdateServices(localFileAccess,loadLocalWorkspace,root=>localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),testFormats);
}
function inspectBindings(require,inspect,formats){
    const {nativePathOperations,localFileAccess,discoverLocalProject,loadLocalWorkspace,testFormats}=projectBindings(require,formats);
    return inspect.nativeInspectServices(localFileAccess,discoverLocalProject,loadLocalWorkspace,testFormats);
}
function cleanBindings(require,clean){
    const {localFileAccess,cleanup}=fileBindings(require);
    return clean.nativeCleanServices(localFileAccess,cleanup,require('@laoban/session').filesystemSessionData(cleanup));
}
function zipBindings(require,zip){
    const {localFiles,zipWriter}=require('@laoban/zip-io');
    const {gitProjectRoot,localGitSnapshot}=require('@laoban/node-git');
    return zip.nativeZipServices(walkerBindings(require).walkProjectFilesWith,gitProjectRoot,localFiles,zipWriter,localGitSnapshot);
}
module.exports={walkerBindings,projectBindings,fileBindings,scriptBindings,initBindings,updateBindings,inspectBindings,cleanBindings,zipBindings};
