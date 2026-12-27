// Test-only, opt-in instrumentation. The native process preload installs the
// same profiling sink used for child process timings. Ordinary tests are inert.
import {noProfiling,systemClock} from '../../modules/utils/observability/src';
import type {Clock,Profiling} from '../../modules/utils/observability/src';

export const testStagePrefix='test-stage.';
export type TestStageMarker=(name?:string)=>void;

export function createTestStageMarker(clock:Pick<Clock,'monotonicNanoseconds'>,profiling:Profiling):TestStageMarker{
    if(!profiling.enabled)return ()=>{};
    let active:{name:string;started:number}|undefined;
    return name=>{
        if(active===undefined&&name===undefined)return;
        const now=clock.monotonicNanoseconds();
        if(active)profiling.report(testStagePrefix+active.name,now-active.started);
        active=name===undefined?undefined:{name,started:now};
    };
}

let testProfiling:Profiling=noProfiling;
export function installTestStageProfiler(profiling:Profiling):void{
    testProfiling=profiling;
}

/** Each test owns its marker. Mark the next stage to close the preceding one;
 * mark without a name at completion (also in a teardown hook on failure). */
export const testStages=():TestStageMarker=>createTestStageMarker(systemClock,testProfiling);
