const {updateBindings,inspectBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const update=require('../src');
const inspect=require('@laoban/command-inspect');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    update.registerUpdateCommands(cli,root,services);
    inspect.registerInspectCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    inspect.registerInspectAdminCommands(cli,root,admin,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...updateBindings(require,update),...inspectBindings(require,inspect),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
