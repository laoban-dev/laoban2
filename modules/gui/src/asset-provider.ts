import {guiLocation,prepareGuiAssets} from './assets';
import type {AssetLease,GitObservation} from './assets';

export async function workbenchAssets(observe:GitObservation,diagnostic:(message:string)=>void):Promise<AssetLease>{
    // Lazy resolution: an ordinary CLI command or installed serve never loads the bundler.
    return prepareGuiAssets(guiLocation(__dirname),observe,async(source,output)=>{
        const {buildGui}=require('./build') as typeof import('./build');
        await buildGui(source,output);
    },diagnostic);
}
