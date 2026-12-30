import {test} from 'node:test';
import assert from 'node:assert/strict';
import {value} from '@laoban/errors';
import type {ShellRunner} from '@laoban/execution';
import {npmPublishExecutor} from '../src';

const branch='git --git-dir=.git --work-tree=. symbolic-ref --short HEAD';
const conflicts='git ls-files --unmerged';
const identity='git var GIT_COMMITTER_IDENT';
const push='git push --dry-run --no-verify origin HEAD';
const commands=[branch,conflicts,identity,push];

async function preflight(output:Readonly<Record<string,string>>,failure?:string){
    const calls:string[]=[];
    const run:ShellRunner=async(request,sink)=>{
        calls.push(request.command);
        const failed=request.command===failure;
        await sink({channel:failed?'stderr':'stdout',content:Buffer.from(output[request.command]??'')});
        return value({kind:'exited',code:failed?1:0});
    };
    const result=await npmPublishExecutor(run,async()=>assert.fail('Git preflight does not need npm credentials'))(
        {directory:process.cwd(),command:'preflight-git'},()=>{});
    return {calls,result};
}

test('early publication check accepts main and master without requiring a clean or already pushed tree',async()=>{
    for(const name of ['main','master']){
        const {calls,result}=await preflight({[branch]:name});
        assert.deepEqual(calls,commands);
        assert.deepEqual(result,{value:{kind:'completed'}});
    }
});

test('early publication check stops at the first unsuitable Git condition',async()=>{
    for(const [output,failure,executed,diagnostic] of [
        [{[branch]:'feature'},undefined,1,/master or main/],
        [{[branch]:'not a Git repository'},branch,1,/symbolic-ref.*not a Git repository/],
        [{[branch]:'main',[conflicts]:'unmerged file'},undefined,2,/Resolve Git merge conflicts/],
        [{[branch]:'main',[identity]:'Author identity unknown'},identity,3,/GIT_COMMITTER_IDENT.*identity unknown/],
        [{[branch]:'main',[push]:'non-fast-forward'},push,4,/push --dry-run.*non-fast-forward/]
    ] as const){
        const {calls,result}=await preflight(output,failure);
        assert.deepEqual(calls,commands.slice(0,executed));
        assert.ok('errors' in result);
        assert.match(result.errors.join(' '),diagnostic);
    }
});
