import {gitAt} from './git-process';

/** Git operations for an explicitly selected onboarding repository. */
export const nativeOnboardGit={
    sourcePaths:async(root:string)=>
        [...new Set((await gitAt(root)('ls-files','-z','--cached','--others','--exclude-standard')).split('\0').filter(Boolean))].sort(),
    stage:async(root:string,paths:readonly string[])=>{
        await gitAt(root)('add','-f','--',...paths);
    },
    removeThreadTag:async(root:string,thread:string,revision:string)=>{
        await gitAt(root)('update-ref','-d','refs/tags/laoban/thread/'+thread,revision);
    }
};
