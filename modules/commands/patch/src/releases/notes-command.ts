import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import type {ReleaseAccess} from './acquire';
import type {ReleaseNotesAccess} from './notes';
import {acquireReleaseHistory} from './acquire';
import {approvedMarkdown,plannedReleaseVersion,prepareReleaseNotes,preparedReleaseNotesPrompt,releaseNotesPath} from './notes';

export interface ReleaseNotesCommandServices {
    readonly releaseAccess:ReleaseAccess;readonly releaseNotesAccess:ReleaseNotesAccess;
    readonly cwd:()=>string;readonly output:Output;
}
interface NotesOptions {directory?:string;version?:string;since?:string;json?:boolean}
const options=[
    {flags:'--directory <path>',description:'Directory within the target Git repository'},
    {flags:'--version <version>',description:'Intended release version (defaults to .laoban/version.yaml)'}
];

export function registerReleaseNotesCommands<C>(cli:CliTypeclass<C>,root:C,parent:C,s:ReleaseNotesCommandServices){
    const notes=cli.command(parent,'notes');cli.description(notes,'Prepare and retain reviewed release notes');
    const run=(o:NotesOptions,action:(directory:string,version:string)=>Promise<void>)=>
        runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const directory=await s.releaseNotesAccess.root(o.directory??s.cwd());
            const version=plannedReleaseVersion(o.version??await s.releaseNotesAccess.configuredVersion(directory));
            await action(directory,version);
        });
    registerCommand(cli,notes,{name:'prepare',description:'Prepare AI release-note input for the intended release',
        options:[...options,{flags:'--since <version>',description:'Compare against an explicit ancestral release'},{flags:'--json',description:'Structured evidence for the intended release'}],
        action:async(_args:[],o:NotesOptions)=>run(o,async(directory,version)=>{
            const history=await acquireReleaseHistory(s.releaseAccess,directory);
            const data=prepareReleaseNotes(history.changes(o.since),version);
            s.output(o.json?JSON.stringify(data,null,2)+'\n':preparedReleaseNotesPrompt(data));
        })});
    registerCommand(cli,notes,{name:'save',description:'Save developer-approved Markdown without overwriting existing notes',
        options,arguments:[{syntax:'<file>',description:'Reviewed Markdown file (relative to the invoking directory)'}],
        action:async([file]:[string],o:NotesOptions)=>run(o,async(directory,version)=>{
            const path=releaseNotesPath(version);
            const markdown=approvedMarkdown(await s.releaseNotesAccess.readDraft(s.cwd(),file));
            await s.releaseNotesAccess.createNotes(directory,path,markdown);
            s.output('Saved reviewed release notes: '+path+'\n');
        })});
}
