import type {Fixture} from './typed-fixture';

const base='header\nfirst\nseparator\nsecond\nfooter\n';
const first=base.replace('first','incoming first'),second=base.replace('second','concurrent second');
const combined=first.replace('second','concurrent second');
const commit=(f:Fixture,msg:string)=>{f.git('add','.');f.git('commit','-qm',msg);return f.sha();};

export {base,first,second,combined,commit};
