import type {NextAction} from './attention-outcomes';
import {formatNextAction} from './attention-actions';

/** Render the already decided action; never classify an error message. */
export function formatResolutionGuidance(action:NextAction):string{
    const compact=formatNextAction(action);
    const next='Next: '+(/^(task|patch) /.test(compact)?'laoban '+compact:compact)+'\n';
    switch(action.kind){
        case 'clean-workspace': {
            const changes=action.changes.slice(0,8).map(line=>'  '+JSON.stringify(line).slice(1,-1));
            return 'Laoban is protecting your uncommitted work. No patch was applied.\n'+
                (changes.length?'Changed files (Git status codes):\n'+changes.join('\n')+'\n':'')+
                (action.changes.length>changes.length?'  '+(action.changes.length-changes.length)+' more; see git status.\n':'')+
                next+'Review unstaged changes with git diff and staged changes with git diff --cached.\n'+
                'Commit or temporarily stash work you want to keep (including untracked files). Do not discard changes blindly.\nThen run: laoban task resolve\n';
        }
        case 'recover-delivery':return 'An earlier receive was interrupted; recover it before accepting another delivery.\n'+next+'Then run: laoban task resolve\n';
        case 'replace-invalid':return 'Laoban cannot read or validate this delivery. No patch was applied.\n'+next+'Ask the task conversation for a valid replacement ZIP, move the invalid ZIP out of the inbox, then run laoban patch receive.\n';
        case 'review-match':return 'The available evidence does not prove this exact delivery was integrated.\n'+next+
            'Compare the delivery with the existing change. If confirmed redundant, move its ZIP out of the inbox; otherwise ask the task conversation for a new attempt against current source.\nThen run: laoban task resolve\n';
        case 'ignore-present':return 'The changes appear present, but delivery metadata is missing. This is not proof of verification.\n'+
            'If you confirm the delivery is redundant, explicitly accept it without integrating it:\n'+next+'Then run: laoban task resolve\n';
        case 'receive':return next+'Receive the delivery to integrate it, or obtain a rebase handover if it conflicts. Then run laoban task resolve again.\n';
        case 'verify':return next+'Run verification against the current revision; then run laoban task resolve for remaining actions.\n';
        case 'wait':return 'Verification or integration has not recorded a completed result; it may have been interrupted.\n'+next+
            'If no check is running, recover an interrupted receive with laoban patch receive or run laoban check --all --build for unfinished verification. Then run laoban task resolve.\n';
        case 'reopen':return 'This task is closed. If the delivery is no longer wanted, keep the task closed and move the ZIP out of the inbox.\n'+
            (action.thread?'If you want to accept new work for it:\n'+next+'Then run: laoban task resolve\n':next);
        case 'inspect-failure':return next+'Read the recorded failure evidence before choosing a conversation. A failed check does not prove a particular delivery caused it.\n';
        case 'resolve':return next+'Prepare the handover, paste the instructions into the named conversation, then receive its response.\n';
        case 'return-to-conversation':return next+'Paste the prepared handover into the named conversation and receive the returned ZIP.\n';
        case 'inspect-delivery':return next+'Inspect the delivery and its diagnostic; ask the task conversation for help if it cannot be received.\n';
        case 'none':return 'No outstanding action.\n';
    }
}
