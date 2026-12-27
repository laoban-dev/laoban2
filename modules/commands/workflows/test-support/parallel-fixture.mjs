import {fixture as scriptFixture} from '../../script/test-support/parallel-fixture.mjs';
import {sourcePreload,cli,runCli} from './cli-fixture.mjs';
export {sourcePreload,cli};
export const fixture=t=>scriptFixture(t,runCli);
