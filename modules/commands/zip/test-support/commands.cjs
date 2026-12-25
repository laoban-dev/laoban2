const {observationOptions}=require('@laoban/command-support');
const zip=require('../src');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    zip.registerZipCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...zip.nativeZipServices(),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
