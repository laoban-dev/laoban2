const {inspectBindings,projectBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const inspect=require('../src');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    inspect.registerInspectCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    inspect.registerInspectAdminCommands(cli,root,admin,services);
}
function nativeCommandServices(output,error,scriptOutput,formats){
    const {localFileAccess,walkProjectFilesWith,replaceLocalTextFile,createLocalTextFile,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries,testFormats}=projectBindings(require,formats);
    return {...inspectBindings(require,inspect,testFormats),
        updateAccess:root=>require('@laoban/node-generation').localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries),
        architectureSources:require('@laoban/architecture-local').nativeArchitectureSources(localFileAccess,walkProjectFilesWith),
        architectureLanguages:()=>new Map([['typescript',require('@laoban/architecture-typescript').typescriptArchitecture]]),
        complexityLanguages:()=>new Map([['typescript',require('@laoban/architecture-typescript').typescriptComplexity]]),
        replaceQualityFile:replaceLocalTextFile,createQualityReport:createLocalTextFile,
        cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};
}
module.exports={registerCommands,nativeCommandServices};
