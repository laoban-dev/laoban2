import {isDocumentObject} from '@laoban/config-discovery';

export const sha=(x:unknown):x is string=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
export const id=(x:unknown):x is string=>typeof x==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(x);
export const nonblank=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0&&!/[\x00-\x1f\x7f]/.test(x);
export const exact=(x:unknown,keys:readonly string[]):x is Record<string,unknown>=>isDocumentObject(x)&&Object.keys(x).every(k=>keys.includes(k));
export const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
