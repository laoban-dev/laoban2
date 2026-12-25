import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {runCommander}=require('@laoban/cli-commander');
const {ErrorsException}=require('@laoban/errors');

// Use the same parser and error handling as the source CLI, without starting a process.
export async function runCommandFixture(args,register){
    const stdout=[],stderr=[];
    const output={writeOut:text=>stdout.push(Buffer.from(text)),writeErr:text=>stderr.push(text)};
    let status;
    try{
        status=await runCommander({name:'laoban',description:'Manage multi-module projects (Laoban 2)'},
            (cli,root)=>register(cli,root,output,async bytes=>{stdout.push(Buffer.from(bytes));}),args,output);
    }catch(error){
        status=1;
        if(error instanceof ErrorsException)for(const problem of error.errors)output.writeErr('Error: '+problem+'\n');
        else output.writeErr((error instanceof Error?error.message:String(error))+'\n');
    }
    return {status,code:status,stdout:Buffer.concat(stdout).toString('utf8'),stderr:stderr.join('')};
}
