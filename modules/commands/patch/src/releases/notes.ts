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
    return '## Release notes for '+data.plannedVersion+'\n\n'+
        'Use the title "# '+data.plannedVersion+'" and group supported changes into Features, Fixes, Breaking changes / migration, and Internal changes; omit empty sections.\n'+
        'Explain what changes for users, not just commit titles. Combine related commits; distinguish implementation work from user-visible outcomes.\n'+
        'Use patch numbers and ZIP names only where recorded, and do not treat absent provenance as absence of a change.\n'+
        'Include uncertainties, ambiguous baselines, incomplete evidence and outstanding developer review items in the release notes themselves. The working tree is not part of the committed change range.\n'+
        'This is a proposed release, not evidence of publication.\n\n'+
        '## Delivery requirements\n\n'+
        'Create or update only '+data.notesPath+' as UTF-8 Markdown with LF line endings in the attached review source; keep other releases and unrelated files unchanged.\n'+
        'Create an actual downloadable Laoban delivery ZIP named laoban-release-notes-'+data.plannedVersion+'.zip containing exactly change.yaml, change.patch, commit.txt at its root, following the supplied AI_DELIVERY.md instructions.\n'+
        'Return a download link to the actual ZIP file, not merely Markdown inline, in a code block or as a standalone Markdown file. If you cannot create a downloadable ZIP, state that limitation instead of substituting inline content.\n'+
        'Use change ID '+change+' and attempt 1 for this delivery; use the exact project and thread identity above and the review revision as baseline.\n'+
        'The developer will review the patch and receive it using laoban patch receive. Do not modify the developer\'s Git repository, change version configuration, create tags or publish anything. This is a draft for human review.\n\n'+
        '## Git change evidence\n\n'+
        releaseNotesPrompt(data);
}
