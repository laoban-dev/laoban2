// Adapted from COBOL-TS's workspace source resolver. Discover once, no path table.
const fs=require('node:fs');
const path=require('node:path');
const excluded=new Set(['node_modules','dist','build','coverage','test_data']);

function* workspaces(directory){
    const file=path.join(directory,'package.json');
    if(fs.existsSync(file)){
        const manifest=JSON.parse(fs.readFileSync(file,'utf8'));
        if(manifest.name?.startsWith('laoban-'))
            yield {name:manifest.name,directory:fs.realpathSync(directory),manifest};
    }
    for(const entry of fs.readdirSync(directory,{withFileTypes:true}))
        if(entry.isDirectory()&&!entry.name.startsWith('.')&&!excluded.has(entry.name))
            yield* workspaces(path.join(directory,entry.name));
}
function sourceEntry({name,directory,manifest},request){
    const key=request===name?'.':'.'+request.slice(name.length);
    const target=manifest.exports?.[key]?.default;
    // The published entry point is authoritative. Our src/dist convention
    // derives the corresponding source, including explicitly exported subpaths.
    if(typeof target!=='string'||!/^\.\/dist\/(?:[\w.-]+\/)*[\w.-]+\.js$/.test(target)||target.split('/').includes('..'))
        throw Error('Workspace source entry invalid or not exported for '+request+': '+String(target));
    const entry=path.resolve(directory,target.replace('./dist/','./src/').replace(/\.js$/,'.ts'));
    if(!fs.existsSync(entry)||!fs.statSync(entry).isFile())
        throw Error('Workspace source entry missing for '+request+': '+entry);
    return fs.realpathSync(entry);
}
function workspaceSourceResolver(packages){
    const byName=new Map();
    for(const entry of packages){
        if(byName.has(entry.name))throw Error('Duplicate workspace name: '+entry.name);
        byName.set(entry.name,entry);
    }
    return request=>{
        const entry=byName.get(request.split('/')[0]);
        return entry?sourceEntry(entry,request):undefined;
    };
}
module.exports={workspaces,sourceEntry,workspaceSourceResolver};
