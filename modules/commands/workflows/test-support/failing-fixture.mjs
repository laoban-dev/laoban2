import {fixture as scriptFixture,ok} from '../../script/test-support/failing-fixture.mjs';
import {runCli} from './cli-fixture.mjs';
export {ok};
export const fixture=(t,options={})=>scriptFixture(t,{...options,runCommand:runCli});
