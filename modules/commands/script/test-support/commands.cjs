const {observationOptions}=require('@laoban/command-support');
const script=require('../src');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    script.registerScriptCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...script.nativeScriptServices(),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
