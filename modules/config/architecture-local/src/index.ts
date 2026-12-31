import {join} from 'node:path';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';
import type {LocalFileAccess} from '@laoban/config-discovery';
import type {ArchitectureSources} from '@laoban/architecture';
import {isPortableArchitecturePath} from '@laoban/architecture';
import {errors,makeErrorFromException,value} from '@laoban/errors';

export const nativeArchitectureSources=(files:LocalFileAccess,walkProjectFilesWith:WalkProjectFilesWith):ArchitectureSources=>({
    async list(root){
        try{
            return value(await walkProjectFilesWith(strategy=>async(rules,directory,contents)=>{
                if(directory&&await files.inspect(join(root,...directory.split('/'),'.laoban'))==='directory')
                    return {keepFiles:[],descendInto:[],childRules:rules};
                return strategy(rules,directory,contents);
            },()=>true,root));
        }catch(error){return makeErrorFromException('Discover architecture sources',error);}
    },
    async inspectFile(root,file){
        if(!isPortableArchitecturePath(file))return errors('Expected workspace-relative required module file path: '+file);
        try{return value(await (files.inspectEntry??files.inspect)(join(root,...file.split('/')))==='file');}
        catch(error){
            // A non-directory ancestor also means the required file cannot exist.
            if((error as NodeJS.ErrnoException|null)?.code==='ENOTDIR')return value(false);
            return makeErrorFromException('Inspect '+file,error);
        }
    },
    async read(root,file){
        if(file.includes('\\')||file.includes(':')||file.split('/').some(part=>!part||part==='.'||part==='..'))
            return errors('Expected workspace-relative architecture source path: '+file);
        try{return value({file,text:new TextDecoder('utf-8',{fatal:true}).decode(await files.readBytes(join(root,...file.split('/'))))});}
        catch(error){return makeErrorFromException('Read '+file,error);}
    }
});
