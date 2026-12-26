const {scriptBindings,cleanBindings,inspectBindings,projectBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const clean=require('@laoban/command-clean');
const script=require('@laoban/command-script');
const history=require('@laoban/command-history');
const inspect=require('@laoban/command-inspect');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    clean.registerCleanCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    clean.registerCleanAdminCommands(cli,root,admin,services);
    inspect.registerInspectAdminCommands(cli,root,admin,services);
    const metrics=history.registerHistoryCommands(cli,root,admin,{...services,list:directory=>services.cleanup.list(directory)});
    inspect.registerQualityMetricsCommands(cli,root,metrics,services);
    script.registerScriptCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput,formats){
    const {localFileAccess,walkProjectFilesWith,replaceLocalTextFile,createLocalTextFile,testFormats}=projectBindings(require,formats);
    return {...inspectBindings(require,inspect,testFormats),...scriptBindings(require,script,testFormats),...cleanBindings(require,clean),
        architectureSources:require('@laoban/architecture-local').nativeArchitectureSources(localFileAccess,walkProjectFilesWith),
        architectureLanguages:()=>new Map([['typescript',require('@laoban/architecture-typescript').typescriptArchitecture]]),
        complexityLanguages:()=>new Map([['typescript',require('@laoban/architecture-typescript').typescriptComplexity]]),
        replaceQualityFile:replaceLocalTextFile,createQualityReport:createLocalTextFile,cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
