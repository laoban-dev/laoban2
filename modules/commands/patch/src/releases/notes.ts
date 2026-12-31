import {valueOrThrow} from '@laoban/errors';
import {releaseVersion} from '@laoban/script-config';
import type {ReleaseComparison} from './history';
import {releaseNotesPrompt} from './presentation';

export interface ReleaseNotesAccess {
    readonly root:(directory:string)=>Promise<string>;
    readonly configuredVersion:(root:string)=>Promise<string|undefined>;
    readonly readDraft:(cwd:string,file:string)=>Promise<string>;
    readonly createNotes:(root:string,path:string,markdown:string)=>Promise<void>;
}

export function plannedReleaseVersion(version:string|undefined):string{
    if(version===undefined)throw Error('No configured release version; set .laoban/version.yaml or supply --version <version>');
    return valueOrThrow(releaseVersion(version));
}

export const releaseNotesPath=(version:string)=>'docs/releases/'+plannedReleaseVersion(version)+'.md';

export const prepareReleaseNotes=(comparison:ReleaseComparison,version:string)=>({
    plannedVersion:plannedReleaseVersion(version),notesPath:releaseNotesPath(version),...comparison
});

export function preparedReleaseNotesPrompt(data:ReturnType<typeof prepareReleaseNotes>):string{
    return 'Prepare draft Markdown release notes for the intended release '+data.plannedVersion+'.\n'+
        'Use the title "# '+data.plannedVersion+'" and group supported changes into Features, Fixes, Breaking changes / migration, and Internal changes; omit empty sections.\n'+
        'Explain what changes for users, not just commit titles. Combine related commits; distinguish implementation work from user-visible outcomes.\n'+
        'Use patch numbers and ZIP names only where recorded, and do not treat absent provenance as absence of a change.\n'+
        'Flag uncertain outcomes, ambiguous baselines, or incomplete history for developer review. The working tree is not part of the committed change range.\n'+
        'This is a proposed release, not evidence of publication. Return Markdown for human review and eventual storage in '+data.notesPath+'.\n\n'+
        releaseNotesPrompt(data);
}

export function approvedMarkdown(markdown:string):string{
    if(!markdown.trim())throw Error('Release notes are empty; review and provide a non-empty Markdown file');
    return markdown.replace(/\r\n/g,'\n');
}
