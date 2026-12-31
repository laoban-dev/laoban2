import {valueOrThrow} from '@laoban/errors';
import {releaseVersion} from '@laoban/script-config';
import type {ReleaseComparison} from './history';
import {releaseNotesPrompt} from './presentation';
import {taskId} from '../task-init';

export function plannedReleaseVersion(version:string|undefined):string{
    if(version===undefined)throw Error('No configured release version; set .laoban/version.yaml or supply --version <version>');
    return valueOrThrow(releaseVersion(version));
}

export const releaseNotesPath=(version:string)=>'docs/releases/'+plannedReleaseVersion(version)+'.md';

export const prepareReleaseNotes=(comparison:ReleaseComparison,version:string)=>({
    plannedVersion:plannedReleaseVersion(version),notesPath:releaseNotesPath(version),...comparison
});

export type PreparedReleaseNotes=ReturnType<typeof prepareReleaseNotes>;

export function preparedReleaseNotesPrompt(data:PreparedReleaseNotes):string{
    const change=taskId('release-notes '+data.plannedVersion).slice(0,60).replace(/-+$/,'')+'-'+data.revision.slice(0,12);
    return 'Prepare a Laoban delivery ZIP containing Markdown release notes for the intended release '+data.plannedVersion+'.\n'+
        'Use the title "# '+data.plannedVersion+'" and group supported changes into Features, Fixes, Breaking changes / migration, and Internal changes; omit empty sections.\n'+
        'Explain what changes for users, not just commit titles. Combine related commits; distinguish implementation work from user-visible outcomes.\n'+
        'Use patch numbers and ZIP names only where recorded, and do not treat absent provenance as absence of a change.\n'+
        'Flag uncertain outcomes, ambiguous baselines, or incomplete history for developer review. The working tree is not part of the committed change range.\n'+
        'This is a proposed release, not evidence of publication. Create or update only '+data.notesPath+' in the attached review source; keep other releases and unrelated files unchanged.\n'+
        'Return a normal Laoban delivery ZIP (change.yaml, change.patch, commit.txt) following the attached .laoban/AI_DELIVERY.md instructions, not just Markdown. Use change ID '+change+' and attempt 1 for this delivery; use the exact project and thread identity above and the review revision as baseline.\n'+
        'The developer will review the patch and receive it using laoban patch receive. Do not tag, publish, bump the version or change any other file.\n\n'+
        releaseNotesPrompt(data);
}
