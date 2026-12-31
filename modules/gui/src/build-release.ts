import {join,dirname} from 'node:path';
import {rm} from 'node:fs/promises';
import {buildGui} from './build';

async function main(){
    const output=join(__dirname,'gui');
    await rm(output,{recursive:true,force:true});
    await buildGui(dirname(__dirname),output);
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
