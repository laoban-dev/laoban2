import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {LinksOrder} from '@laoban/script-config';

export type BuildMode='make'|'build'|'failing';
export interface InvocationIntent {readonly mode:BuildMode;readonly clean:boolean;readonly linksOrder?:LinksOrder}
export interface IntentFlags {readonly make?:boolean;readonly build?:boolean;readonly failing?:boolean;readonly clean?:boolean;readonly linksOrder?:string}
export const defaultInvocationIntent:InvocationIntent=Object.freeze({mode:'make',clean:false});

/** Resolve invocation intent once, independently of the CLI and execution.
 * Clean validation is wired by a later phase; its default is already defined. */
export function resolveInvocationIntent(flags:IntentFlags):ErrorsOr<InvocationIntent>{
    if([flags.make,flags.build,flags.failing].filter(Boolean).length>1)return errors('Choose only one of --make, --build or --failing');
    const order=flags.linksOrder;
    if(order!==undefined&&order!=='forward'&&order!=='reverse'&&order!=='none')return errors('--links-order: expected forward, reverse or none');
    return value({...(order===undefined?{}:{linksOrder:order==='reverse'?'reverse' as const:order==='forward'}),mode:flags.failing?'failing':flags.build||(!flags.make&&flags.clean)?'build':'make',clean:flags.clean===true});
}
