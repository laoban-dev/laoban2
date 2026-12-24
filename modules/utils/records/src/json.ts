/** Structured JSON knowledge shared by templates and query utilities. */
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject {readonly [key:string]:JsonValue}
export function isJsonObject(value:JsonValue|undefined):value is JsonObject{
    return value!==null&&typeof value==='object'&&!Array.isArray(value);
}
/** Never mistake prototype members for authored JSON properties. */
export function ownJsonProperty(object:JsonObject,key:string):JsonValue|undefined{
    return Object.hasOwn(object,key)?object[key]:undefined;
}
