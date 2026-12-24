import {mapErrorsOr,flatMapErrorsOr,errors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {JsonValue,JsonObject} from '@laoban/records';
import {evaluate,singleResult,objectResult} from './query';
import type {StreamQuery,JsonQuery,ObjectQuery} from './query';
import {parseQuery} from './parser';

export type {JsonValue,JsonObject} from '@laoban/records';
export type {StreamQuery,JsonQuery,ObjectQuery} from './query';
export type {Expression,BinaryOperator,Field} from './ast';
export {parseQuery} from './parser';
export {identityQuery,composeQueries,collectQuery,singleResult,objectResult,compareJson} from './query';

/** Compile once to a pure filter; each evaluation has no shared mutable state. */
export function compileStreamQuery(source:string):ErrorsOr<StreamQuery>{
    return mapErrorsOr(parseQuery(source),ast=>input=>{
        try{return evaluate(ast,input);}
        catch(e){if(e instanceof RangeError)return errors('JQ-lite evaluation: '+e.message);throw e;}
    });
}
export const compileQuery=(source:string):ErrorsOr<JsonQuery>=>mapErrorsOr(compileStreamQuery(source),singleResult);
export const compileObjectQuery=(source:string):ErrorsOr<ObjectQuery>=>mapErrorsOr(compileQuery(source),objectResult);
export const query=(source:string,input:JsonValue):ErrorsOr<JsonValue>=>flatMapErrorsOr(compileQuery(source),run=>run(input));
export const queryObject=(source:string,input:JsonValue):ErrorsOr<JsonObject>=>flatMapErrorsOr(compileObjectQuery(source),run=>run(input));
export const queryStream=(source:string,input:JsonValue):ErrorsOr<JsonValue[]>=>flatMapErrorsOr(compileStreamQuery(source),run=>run(input));
