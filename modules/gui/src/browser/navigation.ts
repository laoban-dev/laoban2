export const pages=[
    ['overview','Overview'],['workers','Workers'],['tasks','Tasks'],['patches','Patches'],
    ['sessions','Sessions'],['git','Git'],['quality','Quality'],['architecture','Architecture'],
    ['debt','Technical debt'],['coverage','Coverage'],['releases','Releases']
] as const;
export type Page=typeof pages[number][0];
export const pageFor=(hash:string):Page=>pages.find(([id])=>'#'+id===hash)?.[0]??'overview';
export const pageTitle=(page:Page)=>pages.find(([id])=>id===page)![1];
