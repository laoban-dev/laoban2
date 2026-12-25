// Preserve the aggregate summary plus leaf failure evidence, not console output.
export default async function* report(events) {
    const failures=[];
    let omitted=0;
    for await (const event of events) {
        if(event.type==='test:fail'&&!event.data.todo&&!event.data.skip){
            const {name,file,line,column,details}=event.data;
            const error=details?.error;
            if(error?.failureType!=='subtestsFailed'){
                if(failures.length<30){
                    const cause=error?.cause;
                    const message=cause?.stack??cause?.message??error?.message??'No failure details';
                    failures.push((name+' — '+(file??'unknown file')+':'+(line??'?')+':'+(column??'?')+'\n'+String(message)).slice(0,1800));
                }else omitted++;
            }
        }
        if (event.type === 'test:summary' && event.data.file === undefined)
            yield JSON.stringify({...event.data,failures:event.data.success?[]:[...failures,...(omitted?[omitted+' further failures omitted']:[])]}) + '\n';
    }
}
