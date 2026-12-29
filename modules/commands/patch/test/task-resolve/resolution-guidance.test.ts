import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextActionDecision} from '../../src/attention-outcomes';
import type {NextAction} from '../../src/attention-outcomes';
import type {AttentionItem} from '../../src';
import {formatNextAction} from '../../src/attention-actions';
import {formatResolutionGuidance} from '../../src/resolution-guidance';

test('resolution guidance is deliberately classified from evidence, not diagnostic text',()=>{
    const rows:[Partial<AttentionItem>,NextAction['kind'],string][]=[
        [{state:'blocked',blocker:{kind:'dirty-workspace',changes:[' M file.ts']}},'clean-workspace','git status --short'],
        [{state:'blocked',blocker:{kind:'pending-delivery'}},'recover-delivery','patch receive'],
        [{state:'interrupted — receive to recover'},'recover-delivery','patch receive'],
        [{state:'invalid'},'replace-invalid','Replace invalid ZIP'],
        [{state:'likely-applied',matchedRevision:'a'.repeat(40)},'review-match','git show aaaaaaaaaaaa'],
        [{state:'closed-thread',thread:'closed'},'reopen','task reopen closed'],
        [{state:'ready'},'receive','patch receive'],
        [{state:'rebase required'},'receive','patch receive'],
        [{state:'check pending'},'verify','laoban check --all'],
        [{state:'check deferred'},'verify','laoban check --all'],
        [{state:'check required'},'verify','laoban check --all'],
        [{state:'check inconclusive'},'verify','laoban check --all'],
        [{state:'check running'},'wait','patch status --full'],
        [{state:'integrating'},'wait','patch status --full'],
        [{state:'check failed',inspectSession:'check-1'},'inspect-failure','laoban admin log --failure --session check-1 --clip'],
        [{state:'blocked'},'inspect-delivery','laoban patch inbox --all'],
    ];
    for(const [fields,kind,command] of rows){
        const item:AttentionItem={filename:'test.zip',state:'unknown',reason:'untrusted diagnostic',...fields};
        const action=nextActionDecision(item);
        assert.equal(action.kind,kind,item.state);
        assert.ok(formatNextAction(action).includes(command),item.state);
        const detailed=formatResolutionGuidance(action);
        assert.ok(detailed.includes(command),item.state);
        assert.doesNotMatch(detailed,/untrusted diagnostic|undefined/);
    }
});

test('guidance explains optional acceptance, incomplete verification, and safe inspection',()=>{
    assert.match(formatResolutionGuidance({kind:'ignore-present',selector:'236'}),/If you confirm.*redundant/);
    assert.match(formatResolutionGuidance({kind:'ignore-present',selector:'236'}),/laoban task ignore 236/);
    assert.match(formatResolutionGuidance({kind:'wait'}),/may have been interrupted/);
    assert.match(formatResolutionGuidance({kind:'inspect-failure',session:undefined}),/laoban patch plan --full/);
    assert.doesNotMatch(formatResolutionGuidance({kind:'resolve',number:undefined}),/undefined/);
    assert.match(formatResolutionGuidance({kind:'return-to-conversation'}),/Paste the prepared handover/);
    assert.equal(formatResolutionGuidance({kind:'none'}),'No outstanding action.\n');
});

test('dirty workspace advice shows bounded escaped paths and never recommends destructive Git operations',()=>{
    const changes=['M  staged.ts',' M file with spaces.ts','?? new.ts',' M control\nfile.ts',...Array.from({length:9},(_,i)=>' M extra'+i)];
    const text=formatResolutionGuidance({kind:'clean-workspace',changes});
    assert.ok(text.includes('M  staged.ts'));
    assert.ok(text.includes('?? new.ts'));
    assert.ok(text.includes('control\\nfile.ts'));
    assert.ok(text.includes('5 more'));
    assert.match(text,/git diff --cached/);
    assert.doesNotMatch(text,/git (reset|clean|restore)/);
});
