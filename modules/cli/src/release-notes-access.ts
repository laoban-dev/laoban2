import type {ReleaseCommandServices} from '@laoban/command-patch';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import {readProjectVersion} from '@laoban/module-discovery';
import {localFileAccess,nativePathOperations,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries,readLocalTextFile} from '@laoban/filesystem-local';
import {gitProjectRoot} from '@laoban/node-git';
import {localUpdateAccess} from '@laoban/node-generation';

export const nativeReleaseNotesAccess=(formats:StructuredFileFormats):ReleaseCommandServices['releaseNotesAccess']=>({
    root:gitProjectRoot,
    configuredVersion:async root=>valueOrThrow(await readProjectVersion(localFileAccess,root,formats)),
    readDraft:(cwd,file)=>readLocalTextFile(nativePathOperations.resolve(cwd,file)),
    createNotes:async(root,path,markdown)=>{
        const access=localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries);
        if((await access.observe('.',path)).kind!=='missing')throw Error('Release notes already exist: '+path+'; review and edit the existing file directly');
        await access.write('.',path,new TextEncoder().encode(markdown),{kind:'missing'});
    }
});
