const {zipBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const zip=require('../src');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    zip.registerZipCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...zipBindings(require,zip),cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
