const {scriptBindings,projectBindings}=require('../../support/test-support/native-bindings.cjs');
const {observationOptions}=require('@laoban/command-support');
const patch=require('../src');
const script=require('@laoban/command-script');
function registerCommands(cli,root,services){
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    patch.registerPatchCommands(cli,root,{...services,...patch.patchSessions(services)});
    script.registerScriptCommands(cli,root,services);
}
function nativeCommandServices(output,error,scriptOutput,formats){
    const git=require('@laoban/node-git'),zip=require('@laoban/zip-io');
    const services=scriptBindings(require,script,formats);
    const {walkProjectFilesWith}=projectBindings(require,formats);
    return {...services,sessionData:require('@laoban/session').filesystemSessionData(services.cleanup),patchAccess:git.nativeDeliveryAccess(git.gitProjectRoot),
        decodeDelivery:zip.decodeArchive,hasDeliveryManifest:file=>zip.archiveContainsMember(file,'change.yaml'),
        rebaseArchive:(context,directory,handover)=>require('@laoban/command-zip').observedZip(context,directory,walkProjectFilesWith,git.gitProjectRoot,
            zip.localFiles,clock=>{
                const writer=zip.zipWriter(clock);
                const extra=(handover?.members??[]).map(member=>({...member,modifiedAt:context.clock.currentTime()}));
                return (root,files)=>writer(root,[...files,...extra]);
            },git.localGitSnapshot),
        cwd:()=>process.cwd(),output,error,...(scriptOutput?{scriptOutput}:{})};
}
module.exports={registerCommands,nativeCommandServices};
