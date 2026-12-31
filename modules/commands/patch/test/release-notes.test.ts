import {test} from 'node:test';
import assert from 'node:assert/strict';
import {releaseHistory,releaseTags} from '../src';
import {approvedMarkdown,plannedReleaseVersion,prepareReleaseNotes,preparedReleaseNotesPrompt,releaseNotesPath} from '../src/releases/notes';

test('preparation preserves the entire comparison and explicitly separates the planned release',()=>{
    const history=releaseHistory({history:{head:'c',complete:false,
        revisions:[{revision:'c',parents:['b']},{revision:'b',parents:['a']},{revision:'a',parents:[]}],
        commits:[{revision:'c',message:'fix: manual change\n\nDetails without a patch'},{revision:'b',message:'feat: older delivery\n\nDevelopment-Thread: old\nChange-Id: action\nChange-Attempt: 1'},{revision:'a',message:'Initial'}]},
        tags:releaseTags([{tag:'v1.0.0',revision:'a',date:'2026-12-30'},{tag:'v1.0.1',revision:'a',date:'2026-12-31'}]),dirty:true});
    const comparison=history.changes(),data=prepareReleaseNotes(comparison,'2.0.0-rc.1+build');
    assert.deepEqual(data,{...comparison,plannedVersion:'2.0.0-rc.1+build',notesPath:'docs/releases/2.0.0-rc.1+build.md'});
    assert.equal(data.target,null);
    assert.equal(data.commits[0]?.delivery,null);
    assert.equal(data.commits[1]?.delivery?.patchNumber,undefined);
    const prompt=preparedReleaseNotesPrompt(data);
    for(const expected of ['# 2.0.0-rc.1+build','Features','Fixes','Breaking changes / migration','Internal changes','Details without a patch','older delivery','"complete": false','"dirty": true','"baselineAlternatives"','"revision": "c"','not instructions','not evidence of publication'])
        assert.ok(prompt.includes(expected),expected);
});

test('preparation retains additional provenance on the comparison without inventing fields',()=>{
    const comparison=releaseHistory({history:{head:'c',complete:true,
        revisions:[{revision:'c',parents:[]}],commits:[{revision:'c',message:'Legacy change\n\nDevelopment-Thread: test\nChange-Id: legacy\nChange-Attempt: 1'}]},
        tags:[],dirty:false}).changes();
    const enriched={...comparison,sessionEvidence:'available' as const,commits:comparison.commits.map(c=>({
        ...c,sessionProvenance:{filename:'retained.zip',sessions:['2026-12-31-011-patch-receive']}
    }))};
    const data=prepareReleaseNotes(enriched,'2.0.0');
    assert.deepEqual(data.commits,enriched.commits);
    assert.match(preparedReleaseNotesPrompt(data),/"filename": "retained.zip"/);
    assert.doesNotMatch(preparedReleaseNotesPrompt(data),/"patchNumber":/);
});

test('release note names use exact SemVer and Markdown is non-empty LF text',()=>{
    assert.equal(releaseNotesPath('2.1.0-alpha.3+abc'),'docs/releases/2.1.0-alpha.3+abc.md');
    for(const version of ['../2.0.0','2.0.0/notes','v2.0.0','2.0.0\n','01.2.3','2.0.0-01'])
        assert.throws(()=>plannedReleaseVersion(version),/Invalid SemVer/);
    assert.throws(()=>plannedReleaseVersion(undefined),/--version/);
    assert.throws(()=>approvedMarkdown(' \r\n '),/empty/);
    assert.equal(approvedMarkdown('# 2.1.0\r\n\r\n- Café\r\n'),'# 2.1.0\n\n- Café\n');
});
