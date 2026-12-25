const {cleanBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const clean=require('../src');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    clean.registerCleanCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    clean.registerCleanAdminCommands(cli,root,admin,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...cleanBindings(require,clean),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
