import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import {initCommand} from './init-command';
import type {InitOptions,InitServices} from './init-command';
import {defaultDemoRoot} from '@laoban/init/local';
import type {createLocalInit} from '@laoban/init/local';

export interface InitCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly init:InitServices;
}

export function registerInitCommands<C>(cli:CliTypeclass<C>,root:C,services:InitCommandServices):void{
    registerCommand(cli,root,{
        name:'init',description:'Initialise a project from a packaged or local demo',
        arguments:[{syntax:'[name]',description:'Project directory name (default: demo name); . uses the parent itself'}],
        options:[
            {flags:'--directory <path>',description:'Parent directory (default: current directory)'},
            {flags:'--demo <name>',description:'Demo name (default: typescript)'},
            {flags:'--demo-typescript',description:'Alias for --demo typescript'},
            {flags:'--demo-root <path>',description:'Read live demos from this catalogue directory'},
            {flags:'--list',description:'List available demos without writing files'},
            {flags:'--all',description:'Initialise every available demo as a separate named child'},
            {flags:'--force',description:'Replace matching ordinary files; preserve unrelated files'},
            {flags:'--nuke',description:'DELETE all contents of selected project directories before init; requires --force and explicit --directory'}
        ],
        action:async([name]:[string?],options:InitOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>initCommand(context,services.error,services.cwd(),services.init,options,name))
    });
}

export const nativeInitServices=({directoryDemoSource,defaultDemoSource,installLocal,nukeLocal}:ReturnType<typeof createLocalInit>):Pick<InitCommandServices,'init'>=>({init:{source:root=>root===undefined?defaultDemoSource():directoryDemoSource(root),install:installLocal,nuke:(directory,plan,root)=>nukeLocal(directory,plan,[defaultDemoRoot,...(root===undefined?[]:[root])])}});
export * from './init-command';
