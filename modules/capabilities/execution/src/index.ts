import {isAbsolute} from 'node:path';
import {errors,value,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {executorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';

export interface ExecutionRequest {readonly directory:string;readonly command:string;readonly env?:Readonly<Record<string,string>>}
export type ExecutionResult = {readonly kind:'exited';readonly code:number}|{readonly kind:'completed'};
export interface OutputChunk {readonly channel:'stdout'|'stderr';readonly content:Uint8Array}
export type OutputSink=(chunk:OutputChunk)=>void|Promise<void>;
export type Executor=(request:ExecutionRequest,sink:OutputSink)=>Promise<ErrorsOr<ExecutionResult>>;
export interface ExecutorRegistry {readonly executors:ReadonlyMap<string,Executor>;readonly syntax:ExecutorSyntax}
export function createExecutorRegistry(entries:ReadonlyMap<string,Executor>):ErrorsOr<ExecutorRegistry>{
    return mapErrorsOr(executorSyntax([...entries.keys()]),syntax=>({executors:new Map(entries),syntax}));
}
export const validateRequest=(request:ExecutionRequest):ErrorsOr<void>=>
    !isAbsolute(request.directory)?errors('Working directory must be absolute: '+request.directory):
        !request.command.trim()?errors('Command must not be blank'):value(undefined);
export async function dispatch(registry:ExecutorRegistry,name:string,request:ExecutionRequest,sink:OutputSink):Promise<ErrorsOr<ExecutionResult>>{
    const valid=validateRequest(request);if('errors' in valid)return valid;
    const executor=registry.executors.get(name);
    return executor?executor(request,sink):errors('Unregistered executor: '+name);
}
export type ShellRunner=Executor;
export type CheckDirectory=(path:string)=>Promise<boolean>;
export function shellExecutor(check:CheckDirectory,run:ShellRunner):Executor{
    return async(request,sink)=>{
        const valid=validateRequest(request);if('errors' in valid)return valid;
        try {if(!await check(request.directory))return errors('Working directory does not exist: '+request.directory);}
        catch(e){return errors('Check working directory: '+(e instanceof Error?e.message:String(e)));}
        return run(request,sink);
    };
}
export * from './file';
export {publicationManifest} from './publication';
