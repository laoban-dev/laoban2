import type {Rational} from '@laoban/session';

// Untrusted history text must not introduce terminal controls or extra rows.
export function historyTable(rows:readonly (readonly string[])[],rightAlign:(column:number)=>boolean=()=>false):string{
    const cleaned=rows.map(row=>row.map(cell=>cell.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')));
    const widths=(cleaned[0]??[]).map((_,i)=>cleaned.reduce((w,row)=>Math.max(w,row[i]?.length??0),0));
    return cleaned.map(row=>row.map((cell,i)=>rightAlign(i)?cell.padStart(widths[i]!):cell.padEnd(widths[i]!)).join('  ').trimEnd()).join('\n')+'\n';
}

// Display using integer/rational arithmetic, rounding to two decimal places
// only at the presentation boundary. Durations remain exact in the library.
export function formatHistoryDuration(ns:bigint|Rational):string{
    const {numerator,denominator}=typeof ns==='bigint'?{numerator:ns,denominator:1n}:ns;
    const divisor=denominator*1000000000n;
    const cents=(numerator*200n+divisor)/(divisor*2n);
    return String(cents/100n)+'.'+String(cents%100n).padStart(2,'0')+'s';
}
