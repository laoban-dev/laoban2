// Test compositions use the same concrete functions as the CLI, but do not
// depend on the CLI package. Resolve using the caller's declared dependencies.
const testFormats=require('../../../config/contributions/src/structured-formats').standardFileFormats();
function walkerBindings(require){
    const fs=require('@laoban/filesystem-local');
    const walker=require('@laoban/directory-walker-local').createLocalWalker(fs.readLocalDirectoryEntries,fs.readLocalTextFile);
    return {...fs,...walker};
}
function projectBindings(require){
    const bindings=walkerBindings(require);
    return {...bindings,...require('@laoban/module-discovery/local').createLocalModuleServices(bindings.localFileAccess,bindings.walkProjectFilesWith,testFormats)};
}
function fileBindings(require){
    const fs=require('@laoban/filesystem-local');
    const execution=require('@laoban/node-execution');
    const files=execution.nativeFileAccess(fs.inspectLocalPath,fs.readLocalDirectoryEntries);
    const cleanup={...files,readText:fs.readLocalTextFile,readBytes:fs.readLocalBinaryFile,replaceText:fs.replaceLocalTextFile};
    return {...fs,files,cleanup};
}
function scriptBindings(require,script){
    const {localFileAccess,loadLocalWorkspace,discoverLocalProject}=projectBindings(require);
    const {files,cleanup,inspectLocalTarget,renameLocalFile}=fileBindings(require);
    const exec=require('@laoban/node-execution').nativeExecutors(files,inspectLocalTarget);
    const session=require('@laoban/session/local');
    return {...script.nativeScriptServices(localFileAccess,directory=>loadLocalWorkspace(directory,exec.syntax),exec,cleanup,
        root=>session.localInstanceLogStore(root,renameLocalFile),root=>session.localObservationStore(root,cleanup),testFormats),loadProject:discoverLocalProject};
}
function initBindings(require,init){
    const {inspectLocalPath,readLocalDirectoryEntries,listProjectFiles}=walkerBindings(require);
    const {localFiles,decodeArchive}=require('@laoban/zip-io');
    const local=require('@laoban/init/local').createLocalInit(inspectLocalPath,readLocalDirectoryEntries,localFiles(listProjectFiles),decodeArchive);
    return init.nativeInitServices(local);
}
function updateBindings(require,update){
    const {localFileAccess,loadLocalWorkspace,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=projectBindings(require);
    const {localUpdateAccess}=require('@laoban/node-generation');
    return update.nativeUpdateServices(localFileAccess,loadLocalWorkspace,root=>localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),testFormats);
}
function inspectBindings(require,inspect){
    const {nativePathOperations,localFileAccess,discoverLocalProject,loadLocalWorkspace}=projectBindings(require);
    return inspect.nativeInspectServices(localFileAccess,discoverLocalProject,loadLocalWorkspace,testFormats,nativePathOperations);
}
function cleanBindings(require,clean){
    const {localFileAccess,cleanup}=fileBindings(require);
    return clean.nativeCleanServices(localFileAccess,cleanup);
}
function zipBindings(require,zip){
    const {gitProjectRoot,localFiles,zipWriter}=require('@laoban/zip-io');
    return zip.nativeZipServices(walkerBindings(require).walkProjectFilesWith,gitProjectRoot,localFiles,zipWriter);
}
module.exports={walkerBindings,projectBindings,fileBindings,scriptBindings,initBindings,updateBindings,inspectBindings,cleanBindings,zipBindings};
