import {isErrorsException,makeErrorFromException} from '@laoban/errors';
import {runCommander} from '@laoban/cli-commander';
import type {Output} from '@laoban/observability';
import type {ClipboardWriter} from '@laoban/command-support';
import type {ByteOutput} from '@laoban/session';
import {nativeCommandServices,registerCommands} from './commands';
import type {CommandServices} from './commands';

export interface LauncherOutput {
    readonly writeOut:Output;
    readonly writeErr:Output;
    readonly writeBytes:ByteOutput;
}
export type CommandServicesFactory=(output:Output,error:Output,scriptOutput:ByteOutput)=>CommandServices;

/** One stdout tee for a whole CLI invocation, not one per command or stream.
 * A failed command may still have useful stdout; diagnostics remain on stderr
 * and an invocation with no stdout leaves the clipboard untouched. */
export async function runLaoban(args:readonly string[],output:LauncherOutput,
                               createServices:CommandServicesFactory=nativeCommandServices):Promise<number>{
    let enabled=()=>false;
    let copyToClipboard:ClipboardWriter|undefined;
    const chunks:Buffer[]=[];
    const writeOut:Output=text=>{
        if(text&&enabled())chunks.push(Buffer.from(text,'utf8'));
        output.writeOut(text);
    };
    const writeBytes:ByteOutput=bytes=>{
        // Capture in write order, before asynchronous writes complete. Copy the
        // bytes so a reused/mutated producer buffer cannot corrupt the report.
        if(bytes.length&&enabled())chunks.push(Buffer.from(bytes));
        return output.writeBytes(bytes);
    };
    let code:number;
    try{
        code=await runCommander({name:'laoban',description:'Manage multi-module projects (Laoban 2)'},(cli,root)=>{
            const services=createServices(writeOut,output.writeErr,writeBytes);
            enabled=()=>cli.options<{clip?:boolean}>(root).clip===true;
            copyToClipboard=services.copyToClipboard;
            registerCommands(cli,root,services);
        },args,{writeOut,writeErr:output.writeErr});
    }catch(error){
        code=1;
        if(isErrorsException(error))for(const problem of error.errors)output.writeErr('Error: '+problem+'\n');
        else output.writeErr((error instanceof Error?error.message:String(error))+'\n');
    }
    if(chunks.length){
        try{
            if(!copyToClipboard)throw Error('Clipboard output is unavailable in this environment');
            // Decode only after concatenation: a UTF-8 character can span raw
            // script output chunks. Ordinary stdout remains byte-for-byte unchanged.
            await copyToClipboard(Buffer.concat(chunks).toString('utf8'));
        }catch(error){
            for(const problem of makeErrorFromException('Copy stdout to clipboard',error).errors)
                output.writeErr('Error: '+problem+'\n');
            if(code===0)code=1;
        }
    }
    return code;
}
