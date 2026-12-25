import {errors,value,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {PathOperations} from '@laoban/filesystem';
import {executorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';

export interface ExecutionRequest {readonly directory:string;readonly command:string;readonly env?:Readonly<Record<string,string>>}
export type ExecutionResult = {readonly kind:'exited';readonly code:number}|{readonly kind:'completed'};
export interface OutputChunk {readonly channel:'stdout'|'stderr';readonly content:Uint8Array}
export type OutputSink=(chunk:OutputChunk)=>void|Promise<void>;
export type Executor=(request:ExecutionRequest,sink:OutputSink)=>Promise<ErrorsOr<ExecutionResult>>;
/** Executor-owned capacity decision for a fully rendered request. False means split or reject. */
export type CommandCapacity=(executor:string,request:ExecutionRequest)=>ErrorsOr<boolean>;
export interface ExecutorRegistry {readonly paths:Pick<PathOperations,'isAbsolute'>;readonly executors:ReadonlyMap<string,Executor>;readonly syntax:ExecutorSyntax;readonly commandCapacity?:CommandCapacity}
export function createExecutorRegistry(paths:Pick<PathOperations,'isAbsolute'>,entries:ReadonlyMap<string,Executor>,commandCapacity?:CommandCapacity):ErrorsOr<ExecutorRegistry>{
    return mapErrorsOr(executorSyntax([...entries.keys()]),syntax=>({paths,executors:new Map(entries),syntax,...(commandCapacity?{commandCapacity}:{})}));
}
export const validateRequest=(paths:Pick<PathOperations,'isAbsolute'>,request:ExecutionRequest):ErrorsOr<void>=>
    !paths.isAbsolute(request.directory)?errors('Working directory must be absolute: '+request.directory):
        !request.command.trim()?errors('Command must not be blank'):value(undefined);
export async function dispatch(registry:ExecutorRegistry,name:string,request:ExecutionRequest,sink:OutputSink):Promise<ErrorsOr<ExecutionResult>>{
    const valid=validateRequest(registry.paths,request);if('errors' in valid)return valid;
    const executor=registry.executors.get(name);
    return executor?executor(request,sink):errors('Unregistered executor: '+name);
}
export type ShellRunner=Executor;
export type CheckDirectory=(path:string)=>Promise<boolean>;
export function shellExecutor(paths:Pick<PathOperations,'isAbsolute'>,check:CheckDirectory,run:ShellRunner):Executor{
    return async(request,sink)=>{
        const valid=validateRequest(paths,request);if('errors' in valid)return valid;
        try {if(!await check(request.directory))return errors('Working directory does not exist: '+request.directory);}
        catch(e){return errors('Check working directory: '+(e instanceof Error?e.message:String(e)));}
        return run(request,sink);
    };
}
export * from './file';
export {publicationManifest} from './publication';
