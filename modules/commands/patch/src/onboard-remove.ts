import {valueOrThrow} from '@laoban/errors';
import type {OnboardServices,Removal} from './onboard-access';
import {absolute,entry,optionalText,ownedSourcePaths,relative,requireClean,writeText} from './onboard-access';
import {markerNames,removeOnboardIgnores} from './onboard-model';
import {id,sha} from './delivery/validation';

async function metadataPlan(s:OnboardServices,root:string){
    const files=s.configFiles,marker=absolute(files,root,'.laoban'),kind=await entry(files,marker);
    if(kind!==undefined&&kind!=='directory')throw Error('Expected ordinary .laoban directory');
    const tree=kind==='directory'?valueOrThrow(await s.onboard.planTree(marker,files)):[];
    for(const [path,type] of tree){
        if(type==='other'||type==='symlink'||files.paths.basename(path).toLowerCase()==='.git')
            throw Error('Refusing unsafe entry in Laoban metadata: '+path);
        const label=relative(files,root,path);
        if(label==='.laoban/state/delivery.lock'||label==='.laoban/state/delivery.json'||/^\.laoban\/sessions\/[^/]+\/\.active$/.test(label))
            throw Error('Refusing removal while a delivery or session may be active: '+label);
    }
    const descriptors=(await ownedSourcePaths(s,root)).filter(path=>markerNames.has(path.split('/').at(-1)!));
    for(const name of markerNames){
        const type=await entry(files,absolute(files,root,name));
        if(type!==undefined&&type!=='file')throw Error('Expected ordinary Laoban metadata file: '+name);
        if(type==='file'&&!descriptors.includes(name))descriptors.push(name);
    }
    const removals:Removal[]=[...tree,...descriptors.map(path=>[absolute(files,root,path),'file'] as const)];
    return {removals,descriptors,marker:kind!==undefined};
}

export async function onboardRemove(s:OnboardServices,root:string,dryRun:boolean){
    const head=await requireClean(s,root),files=s.configFiles,path=absolute(files,root,'.gitignore');
    const plan=await metadataPlan(s,root);
    const original=await optionalText(files,path),next=removeOnboardIgnores(original??'');
    const tags=(await s.patchAccess.threads(root)).map(line=>{
        const [thread,revision]=line.split('\t');
        if(!id(thread)||!sha(revision))throw Error('Unexpected Laoban thread tag: '+line);
        return {thread,revision};
    });
    s.output((dryRun?'Dry run: would remove':'Removing')+' Laoban metadata from '+root+'\n');
    if(plan.marker)s.output('  .laoban/ ('+plan.removals.length+' planned entries including metadata files)\n');
    for(const descriptor of plan.descriptors)s.output('  '+descriptor+'\n');
    if(original!==undefined&&original!==next)s.output('  Remove Laoban rules from .gitignore\n');
    for(const tag of tags)s.output('  refs/tags/laoban/thread/'+tag.thread+'\n');
    if(dryRun)return;
    // Removal deletes the local delivery lock directory itself. Like operational
    // cleanup, this requires no concurrent Laoban or Git writers.
    if(await requireClean(s,root)!==head)throw Error('Project changed during removal planning');
    valueOrThrow(await s.onboard.apply(root,plan.removals));
    if(original!==undefined&&original!==next)await writeText(s,path,original,next);
    for(const tag of tags)await s.onboard.removeThreadTag(root,tag.thread,tag.revision);
    s.output('Removed Laoban metadata. Native build files, source and Git history remain. Review git diff and commit the removal.\n');
}
