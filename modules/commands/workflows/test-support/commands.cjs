const {observationOptions}=require('@laoban/command-support');
const clean=require('@laoban/command-clean');
const script=require('@laoban/command-script');
const history=require('@laoban/command-history');
const {discoverLocalProject}=require('@laoban/module-discovery/local');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    clean.registerCleanCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    clean.registerCleanAdminCommands(cli,root,admin,services);
    history.registerHistoryCommands(cli,root,admin,{...services,list:directory=>services.cleanup.list(directory)});
    script.registerScriptCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput){return {...script.nativeScriptServices(),...clean.nativeCleanServices(),loadProject:discoverLocalProject,cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};}
module.exports={registerCommands,nativeCommandServices};
