import type {ExecutionContext} from '@laoban/observability';
import type {ReleaseNotesCommandServices} from './notes-command';
import {scope} from '../project-scope';
import {loadTaskInit,taskHandover} from '../task-init';
import {threadViews} from '../threads/registry';
import {preparedReleaseNotesPrompt} from './notes';
import type {PreparedReleaseNotes} from './notes';

export async function prepareNotesHandover(s:ReleaseNotesCommandServices,context:ExecutionContext,directory:string,data:PreparedReleaseNotes){
    const q=await scope(s,{directory});
    if(q.head!==data.revision)throw Error('HEAD changed while preparing release notes; retry release notes prepare');
    const thread=(await threadViews(s.patchAccess,q.root,q.gitDirectory)).find(t=>t.id==='releases');
    if(thread?.state==='closed')throw Error('Development thread releases is closed; use laoban patch thread reopen releases first');
    const init=await loadTaskInit(s.configFiles,q.root,s.formats);
    const {prompt,handover}=await taskHandover(s.configFiles,q.root,init,{project:q.project,id:'releases',title:thread?.title??'releases'},preparedReleaseNotesPrompt(data));
    const archive=await s.rebaseArchive(context,q.root,handover);
    if(await s.patchAccess.head(q.root)!==data.revision)throw Error('HEAD changed while preparing release notes; retry release notes prepare');
    return {archive,prompt};
}

export async function presentNotesHandover(s:ReleaseNotesCommandServices,data:PreparedReleaseNotes,prepared:{archive:string;prompt:string}){
    s.output('Release notes for '+data.plannedVersion+' — '+data.commits.length+' commits\n'+
        'Since: '+(data.baseline?.tag??'beginning of available history')+'\n'+
        (!data.complete?'Warning: incomplete Git history; fetch full history and tags before publication.\n':'')+
        (data.dirty?'Warning: uncommitted changes are excluded from release evidence.\n':'')+
        (data.baselineAlternatives.length?'Warning: other possible baselines; consider --since to select explicitly.\n':'')+
        'Notes: '+data.notesPath+'\nReview ZIP: '+prepared.archive+'\n\n');
    try{
        if(!s.copyToClipboard)throw Error('Clipboard unavailable');
        await s.copyToClipboard(prepared.prompt);
        s.output('AI prompt copied to clipboard.\n');
    }catch(error){
        s.output('Could not copy the AI prompt: '+(error instanceof Error?error.message:String(error))+
            '\nCopy the prompt below manually (also in .laoban/handover/FOR_AI.md inside the ZIP).\n\n'+prepared.prompt+'\n');
    }
    s.output('1. Open your AI conversation and paste the prompt.\n'+
        '2. Attach the review ZIP above without extracting it.\n'+
        '3. Download the actual Laoban delivery ZIP (not inline Markdown) and inspect the proposed release notes.\n'+
        '4. When satisfied, run laoban patch receive from the project to integrate the notes.\n'+
        '5. Publish when ready using the normal release workflow.\n');
}
