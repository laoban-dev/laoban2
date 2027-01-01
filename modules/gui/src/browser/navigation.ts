export const pages=[
    ['overview','Overview'],['workers','Workers'],['tasks','Tasks'],['patches','Patches'],
    ['sessions','Sessions'],['git','Git'],['quality','Quality'],['architecture','Architecture'],
    ['debt','Technical debt'],['coverage','Coverage'],['releases','Releases']
] as const;
export type Page=typeof pages[number][0];
export const pageFor=(hash:string):Page=>pages.find(([id])=>'#'+id===hash.split('/')[0])?.[0]??'overview';
export function selectionFor(hash:string):string|undefined{
    const parts=hash.split('/');
    if(parts.length!==2||!parts[1])return;
    try{return decodeURIComponent(parts[1]);}catch{return;}
}
export const detailHref=(page:'sessions'|'tasks'|'patches'|'git'|'releases',id:string)=>'#'+page+'/'+encodeURIComponent(id);

export const pageTitle=(page:Page)=>pages.find(([id])=>id===page)![1];
