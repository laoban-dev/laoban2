import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {positive} from '../delivery/validation';
import {acquireReleaseHistory} from './acquire';
import type {ReleaseNotesCommandServices} from './notes-command';
import {registerReleaseNotesCommands} from './notes-command';
import {formatReleaseHistory,formatReleaseComparison,formatReleasePatch,releaseNotesPrompt} from './presentation';

export type ReleaseCommandServices=ReleaseNotesCommandServices;
interface Options {directory?:string;json?:boolean;since?:string;prompt?:boolean}
const common=[{flags:'--directory <path>',description:'Directory within the target Git repository'},{flags:'--json',description:'Structured release data, including complete commit messages'}];
const json=(data:unknown)=>JSON.stringify(data,null,2)+'\n';
const patchNumber=(text:string)=>{
    const number=Number(text);
    if(!/^[1-9][0-9]*$/.test(text)||!positive(number))throw Error('Expected a positive patch number');
    return number;
};

export function registerReleaseCommands<C>(cli:CliTypeclass<C>,root:C,s:ReleaseCommandServices){
    const parent=cli.command(root,'release');cli.description(parent,'Inspect Git release history and prepare release notes');
    const run=<T>(o:Options,action:(history:Awaited<ReturnType<typeof acquireReleaseHistory>>)=>T,format:(data:T)=>string)=>
        runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(o.json&&o.prompt)throw Error('Choose either --json or --prompt');
            const data=action(await acquireReleaseHistory(s.releaseAccess,o.directory??s.cwd()));
            s.output(o.json?json(data):format(data));
        });
    registerReleaseNotesCommands(cli,root,parent,s);
    registerCommand(cli,parent,{name:'history',description:'List local release tags',options:common,
        action:async(_args:[],o:Options)=>run(o,h=>h.history(),formatReleaseHistory)});
    registerCommand(cli,parent,{name:'show',description:'Inspect commits introduced by a tagged release',options:common,
        arguments:[{syntax:'<version>',description:'Exact release version (without v)'}],
        action:async([version]:[string],o:Options)=>run(o,h=>h.show(version),formatReleaseComparison)});
    registerCommand(cli,parent,{name:'changes',description:'Inspect commits since the previous reachable release',
        options:[...common,{flags:'--since <version>',description:'Compare against an explicit ancestral release'},{flags:'--prompt',description:'AI drafting evidence only; use release notes prepare for a delivery'}],
        action:async(_args:[],o:Options)=>run(o,h=>h.changes(o.since),o.prompt?releaseNotesPrompt:formatReleaseComparison)});
    registerCommand(cli,parent,{name:'patch',description:'Find which tagged releases contain an integrated patch',options:common,
        arguments:[{syntax:'<number>',description:'Recorded patch number'}],
        action:async([number]:[string],o:Options)=>run(o,h=>h.patch(patchNumber(number)),formatReleasePatch)});
}
