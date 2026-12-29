import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import type {OnboardServices} from './onboard-access';
import {entry,onboardingStatus} from './onboard-access';
import {onboardStart} from './onboard-start';
import {onboardRemove} from './onboard-remove';

export type {OnboardAccess,OnboardServices} from './onboard-access';
interface Options {directory?:string;json?:boolean;full?:boolean;dryRun?:boolean}
async function selectRoot(s:OnboardServices,options:Options){
    const start=options.directory??s.cwd(),root=await s.patchAccess.root(start);
    const files=s.configFiles,{paths}=files;
    for(let dir=await files.canonicalPath(start);files.pathIdentity(dir)!==files.pathIdentity(root);dir=paths.dirname(dir)){
        if(await entry(files,paths.join(dir,'.laoban'))!==undefined)throw Error('Nested Laoban workspace; onboarding operates on a Git repository root');
        if(paths.dirname(dir)===dir)throw Error('Directory is outside the selected Git repository');
    }
    return root;
}
async function showStatus(s:OnboardServices,root:string,o:Options){
    const status=await onboardingStatus(s,root);
    if(o.json){s.output(JSON.stringify(status,null,2)+'\n');return;}
    s.output('Project onboarding: '+status.project+'\nRepository: '+root+'\n'+
        (status.legacy?'Laoban 1 metadata present — use admin migration':status.configured?'Laoban configuration present':status.marker?'Partial Laoban metadata':'Not onboarded')+'\n'+
        'Git working tree: '+(status.dirty?'dirty':'clean')+'\n'+
        'Package managers: '+(status.packageManagers.join(', ')||'not detected')+(status.packageManagerPin?' (declared '+status.packageManagerPin+')':'')+'\n'+
        'Possible languages: '+(status.languages.join(', ')||'not detected')+'\n'+
        'package.json files: '+status.packageManifests.length+'\nTypeScript configs: '+status.typescriptConfigs.length+
        '\nBuild manifest candidates: '+status.candidates.length+'\nModule descriptors: '+status.moduleDescriptors.length+
        '\nConventional template folders: '+status.templates.length+'\nComponents: '+status.componentNames.length+' (file '+(status.components?'present':'missing')+')'+
        '\nDebt inventory: '+(status.debt?'present':'missing')+'\n');
    if(o.full)for(const candidate of status.candidates)s.output('  '+candidate+'\n');
}
export function registerOnboardCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,s:OnboardServices){
    const parent=cli.command(admin,'onboard');cli.description(parent,'Onboard an existing Git project with AI');
    const directory={flags:'--directory <path>',description:'Directory within the target Git repository'};
    registerCommand(cli,parent,{name:'status',description:'Inspect native build and Laoban metadata without writing',
        options:[directory,{flags:'--json',description:'Structured inventory'},{flags:'--full',description:'List build manifest candidates'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>showStatus(s,await selectRoot(s,o),o))});
    registerCommand(cli,parent,{name:'start',description:'Commit a minimal bootstrap and prepare an AI onboarding task',
        options:[directory],action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,
            async context=>onboardStart(s,context,await selectRoot(s,o)))});
    registerCommand(cli,parent,{name:'remove',description:'Remove Laoban metadata while preserving native project files',
        options:[directory,{flags:'--dry-run',description:'Preview the removal without changing files or tags'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,
            async()=>onboardRemove(s,await selectRoot(s,o),!!o.dryRun))});
}
