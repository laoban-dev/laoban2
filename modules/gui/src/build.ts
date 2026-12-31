import {copyFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import type {AssetBuilder} from './assets';

/** Bundler is deliberately loaded only when building source. */
export const buildGui:AssetBuilder=async(source,output)=>{
    const {build}=await import('esbuild');
    await mkdir(output,{recursive:true});
    await build({absWorkingDir:source,entryPoints:{app:'src/browser/main.tsx'},outdir:output,
        bundle:true,minify:true,jsx:'automatic',platform:'browser',target:'es2022',conditions:['development'],logLevel:'warning',
        define:{'process.env.NODE_ENV':'"production"'}});
    await copyFile(join(source,'src','browser','index.html'),join(output,'index.html'));
};
