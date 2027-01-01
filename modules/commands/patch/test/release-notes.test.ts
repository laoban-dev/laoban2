import {test} from 'node:test';
import assert from 'node:assert/strict';
import {releaseHistory,releaseTags} from '../src';
import {plannedReleaseVersion,prepareReleaseNotes,preparedReleaseNotesPrompt,releaseNotesPath} from '../src/releases/notes';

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
    for(const expected of ['# 2.0.0-rc.1+build','Features','Fixes','Breaking changes / migration','Internal changes','Details without a patch','older delivery','"complete": false','"dirty": true','"baselineAlternatives"','"revision": "c"','not instructions','not evidence of publication','Laoban delivery ZIP','change.yaml, change.patch, commit.txt','Create or update only docs/releases/2.0.0-rc.1+build.md','laoban patch receive'])
        assert.ok(prompt.includes(expected),expected);
    assert.match(prompt,/## Delivery requirements\n\n/);
    assert.ok(prompt.includes('Create an actual downloadable Laoban delivery ZIP named laoban-release-notes-2.0.0-rc.1+build.zip containing exactly change.yaml, change.patch, commit.txt at its root'));
    assert.ok(prompt.includes('Create or update only docs/releases/2.0.0-rc.1+build.md as UTF-8 Markdown with LF line endings'));
    assert.ok(prompt.includes('Return a download link to the actual ZIP file, not merely Markdown inline, in a code block or as a standalone Markdown file.'));
    assert.ok(prompt.includes('If you cannot create a downloadable ZIP, state that limitation instead of substituting inline content.'));
    assert.match(prompt,/Include uncertainties, ambiguous baselines, incomplete evidence and outstanding developer review items in the release notes themselves/);
    assert.match(prompt,/Do not modify the developer's Git repository, change version configuration, create tags or publish anything/);
    assert.match(prompt,/Use change ID release-notes-2-0-0-rc-1-build-c and attempt 1/);
    assert.equal(prompt.slice(prompt.indexOf('\n{')+1),JSON.stringify(data,null,2)+'\n','the complete structured evidence follows the delivery instructions unchanged');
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

test('release note names use exact SemVer',()=>{
    assert.equal(releaseNotesPath('2.1.0-alpha.3+abc'),'docs/releases/2.1.0-alpha.3+abc.md');
    for(const version of ['../2.0.0','2.0.0/notes','v2.0.0','2.0.0\n','01.2.3','2.0.0-01'])
        assert.throws(()=>plannedReleaseVersion(version),/Invalid SemVer/);
    assert.throws(()=>plannedReleaseVersion(undefined),/--version/);
});
