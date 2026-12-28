import assert from 'node:assert/strict';
import {runNodeCli} from '@laoban/cli-commander';
import {runLaoban} from '../src/launcher';

// A worker is launched exactly once. The old adapter attempted to execute
// this same entrypoint again for each script (with "script" as its first arg).
assert.deepEqual(process.argv.slice(2,5),['admin','worker','start']);
const cwd=process.cwd(),environment={...process.env};
runNodeCli(async(args,output)=>{
    const result=await runLaoban(args,output);
    assert.equal(process.cwd(),cwd);
    assert.deepEqual({...process.env},environment);
    return result;
});
