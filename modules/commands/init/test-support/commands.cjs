const {initBindings,updateBindings,scriptBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const init=require('../src');
const update=require('@laoban/command-update');
const script=require('@laoban/command-script');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    init.registerInitCommands(cli,root,services);
    update.registerUpdateCommands(cli,root,services);
    script.registerScriptCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...initBindings(require,init),...updateBindings(require,update),...scriptBindings(require,script),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
