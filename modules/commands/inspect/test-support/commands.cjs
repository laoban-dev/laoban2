const {observationOptions}=require('@laoban/command-support');
const inspect=require('../src');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    inspect.registerInspectCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    inspect.registerInspectAdminCommands(cli,root,admin,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...inspect.nativeInspectServices(),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
