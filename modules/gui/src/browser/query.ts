import {useEffect,useState} from 'react';

export type Loading<T>={kind:'loading'}|{kind:'error';message:string}|{kind:'ready';data:T};

/** One request at a time; stop both requests and timers when leaving the view. */
export function useQuery<T>(url:string,revision:number,interval?:number){
    const [state,setState]=useState<Loading<T>>({kind:'loading'});
    useEffect(()=>{
        const controller=new AbortController();
        let timer:ReturnType<typeof setTimeout>|undefined;
        const load=async()=>{
            try{
                const response=await fetch(url,{signal:controller.signal});
                if(!response.ok)throw Error('Inspection failed ('+response.status+')');
                const data=await response.json() as T;
                if(!controller.signal.aborted)setState({kind:'ready',data});
            }catch(error){
                if(!controller.signal.aborted)setState({kind:'error',message:String(error)});
            }finally{
                if(interval&&!controller.signal.aborted)timer=setTimeout(load,interval);
            }
        };
        void load();
        return ()=>{controller.abort();clearTimeout(timer);};
    },[url,revision,interval]);
    return state;
}
