import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newInMemoryProfiling,noProfiling} from '../src';
import {createTestStageMarker} from '../../../../.laoban/tools/test-stage-profile';
import {formatTestProcessProfiles} from '../../../../.laoban/tools/process-profile-report';

test('stage checkpoints record exact elapsed samples, isolate concurrent tests and finish only once',()=>{
    const collector=newInMemoryProfiling();
    let now=0;
    const clock={monotonicNanoseconds:()=>now};
    const first=createTestStageMarker(clock,collector.profiling),second=createTestStageMarker(clock,collector.profiling);
    first('setup');
    now=10e6;second('setup');
    now=30e6;first('dispatch');
    now=50e6;second();
    now=80e6;first();
    now=100e6;first();second();
    first('cleanup');
    now=107e6;first();
    assert.deepEqual([...collector.snapshot()],[['test-stage.setup',[30e6,40e6]],['test-stage.dispatch',[50e6]],['test-stage.cleanup',[7e6]]]);
});

test('disabled stage markers do not read the clock',()=>{
    const stage=createTestStageMarker({monotonicNanoseconds:()=>{throw Error('unexpected clock read');}},noProfiling);
    stage('setup');stage('dispatch');stage();stage();
});

test('per-file stages reuse the summary and never contribute to native subprocess counts or totals',()=>{
    const report=formatTestProcessProfiles([
        {file:'worker.test.ts',elapsedNs:900e6,samples:[['git.status',[35e6]],['node.laoban',[500e6]],['test-stage.startup',[80e6]],['test-stage.dispatch',[300e6,100e6]]]},
        {file:'other.test.ts',elapsedNs:200e6,samples:[['test-stage.startup',[10e6]]]},
        {file:'plain.test.ts',elapsedNs:100e6,samples:[]}
    ],1e9);
    assert.match(report,/Git: 1 calls, 35.00ms cumulative; other: 1 calls, 500.00ms cumulative/);
    assert.match(report,/worker.test.ts\s+900.00\s+1\s+35.00\s+1\s+500.00/);
    assert.match(report,/other.test.ts\s+200.00\s+0\s+0.00\s+0\s+0.00/);
    assert.match(report,/Test stages: worker.test.ts \(wall time; not included in subprocess totals\)/);
    assert.match(report,/dispatch\s+2\s+400.000\s+200.000\s+100.000\s+300.000/);
    assert.match(report,/Test stages: other.test.ts[^\n]*\n[^]*startup\s+1\s+10.000/);
    assert.doesNotMatch(report,/Test stages: plain.test.ts|test-stage\./);
});
