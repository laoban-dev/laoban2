import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {valueOrThrow} from '@laoban/errors';
import {readProjectVersion} from '@laoban/module-discovery';
import type {PatchServices} from '../index';
import {acquireReleaseHistory} from './acquire';
import type {ReleaseAccess} from './acquire';
import {plannedReleaseVersion,prepareReleaseNotes} from './notes';
import {prepareNotesHandover,presentNotesHandover} from './notes-handover';

export interface ReleaseNotesCommandServices extends Pick<PatchServices,
    'patchAccess'|'configFiles'|'formats'|'defaultWorkers'|'cwd'|'output'|'error'|'copyToClipboard'|'rebaseArchive'> {
    readonly releaseAccess:ReleaseAccess;
}
interface NotesOptions {directory?:string;version?:string;since?:string;json?:boolean}
const options=[
    {flags:'--directory <path>',description:'Directory within the target Git repository'},
    {flags:'--version <version>',description:'Intended release version (defaults to .laoban/version.yaml)'},
    {flags:'--since <version>',description:'Compare against an explicit ancestral release'},
    {flags:'--json',description:'Structured evidence only (no review ZIP or automatic clipboard)'}
];

export function registerReleaseNotesCommands<C>(cli:CliTypeclass<C>,root:C,parent:C,s:ReleaseNotesCommandServices){
    const notes=cli.command(parent,'notes');cli.description(notes,'Prepare an AI delivery for release notes');
    registerCommand(cli,notes,{name:'prepare',description:'Prepare review ZIP and copy AI release-note delivery instructions',
        options,action:async(_args:[],o:NotesOptions)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async context=>{
            if(!o.json&&cli.options<GlobalOptions&{clip?:boolean}>(root).clip)throw Error('release notes prepare copies the AI prompt automatically; omit --clip');
            const directory=await s.patchAccess.root(o.directory??s.cwd());
            const version=plannedReleaseVersion(o.version??valueOrThrow(await readProjectVersion(s.configFiles,directory,s.formats)));
            const history=await acquireReleaseHistory(s.releaseAccess,directory);
            const data=prepareReleaseNotes(history.changes(o.since),version);
            if(o.json){s.output(JSON.stringify(data,null,2)+'\n');return;}
            const prepared=await prepareNotesHandover(s,context,directory,data);
            await presentNotesHandover(s,data,prepared);
        })});
}
