import type {ExecutionContext} from '@laoban/observability';
import type {OnboardServices} from './onboard-access';
import {absolute,entry,onboardingStatus,optionalText,requireClean,resources,writeText} from './onboard-access';
import {addOnboardIgnores,bootstrapSubject,configPath,deliveryPath,initPath,keepRules,onboardTitle} from './onboard-model';
import {scope} from './project-scope';
import {prepareTaskHandover} from './task-handover';
import {threadViews} from './threads/registry';

async function bootstrap(s:OnboardServices,root:string,project:string,head:string){
    const files=s.configFiles,path=(p:string)=>absolute(files,root,p);
    const bundled=await resources(s,[initPath,deliveryPath]);
    const ignore=await optionalText(files,path('.gitignore')),next=addOnboardIgnores(ignore??'');
    if(await entry(files,path('.laobanKeep'))!==undefined||await entry(files,path('.laobanIgnore'))!==undefined)
        throw Error('Existing Laoban metadata; inspect onboard status or remove first');
    if(await requireClean(s,root)!==head||await entry(files,path('.laoban'))!==undefined)throw Error('Project changed during onboarding');
    const config=new TextEncoder().encode('name: '+JSON.stringify(project)+'\n');
    await s.onboard.createConfig(root,configPath,config);
    for(const resource of bundled)await s.onboard.createConfig(root,resource.path,resource.bytes);
    await writeText(s,path('.laobanKeep'),undefined,keepRules);
    await writeText(s,path('.gitignore'),ignore,next);
    // Stage only the five explicitly authored bootstrap targets. Never stage the project.
    const targets=[configPath,initPath,deliveryPath,'.laobanKeep','.gitignore'];
    await s.onboard.stage(root,targets);
    const staged=(await s.patchAccess.status(root)).split('\0').filter(Boolean);
    if(staged.length!==targets.length||staged.some(line=>!/^[AM]  /.test(line)||!targets.includes(line.slice(3))))
        throw Error('Unexpected changes during bootstrap; review staged files before committing');
    const revision=await s.patchAccess.commit(root,bootstrapSubject+'\n');
    if(await s.patchAccess.status(root))throw Error('Bootstrap committed, but working tree changed; review before retrying');
    s.output('Bootstrap commit: '+revision+'\n');
    return revision;
}
export async function onboardStart(s:OnboardServices,context:ExecutionContext,root:string){
    const head=await requireClean(s,root),status=await onboardingStatus(s,root);
    if(status.legacy)throw Error('Laoban 1 metadata found; use laoban admin migration instead');
    if(status.moduleDescriptors.length)throw Error('Existing module descriptors; onboarding is for a project without Laoban');
    // If archive creation failed after the bootstrap commit, reuse that exact
    // committed seed rather than overwriting configuration or making a new commit.
    const retry=status.marker&&(await s.patchAccess.commitInfo(root,head)).message.trim()===bootstrapSubject;
    if(status.marker&&!retry)throw Error('Existing .laoban configuration; use task restart for an existing onboarding task');
    const revision=retry?head:await bootstrap(s,root,status.project,head);
    const q=await scope(s,{directory:root});
    if(q.head!==revision||await s.patchAccess.status(root))throw Error('Bootstrap revision changed; review before retrying');
    const thread='onboarding-'+revision.slice(0,12);
    const existing=(await threadViews(s.patchAccess,root,q.gitDirectory)).find(t=>t.id===thread);
    if(existing)throw Error('Onboarding already started; use laoban task restart '+thread+' --clip');
    const stable=async()=>{if(await s.patchAccess.head(root)!==revision||await s.patchAccess.status(root))throw Error('Project changed during onboarding handover; retry');};
    const {archive,prompt}=await prepareTaskHandover({...s,rebaseArchive:async(...args)=>{
        await stable();const result=await s.rebaseArchive(...args);await stable();return result;
    }},context,q,{project:q.project,id:thread,title:onboardTitle},'start');
    s.output('Task: '+onboardTitle+' ('+thread+')\nStarter ZIP: '+archive+'\n\n'+prompt);
}
