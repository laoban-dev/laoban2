import {createHash} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {inheritedSession,sessionEnvironmentVariable} from '@laoban/session';
import type {DecodedByteOutput} from '@laoban/session';

export const localSessionEnvironment={
    checkDefinitionDigest:(data:string)=>createHash('sha256').update(data).digest('hex'),
    currentSession:()=>process.env[sessionEnvironmentVariable],
    inheritedSession:()=>inheritedSession(process.env)
};

/** Text-only clients receive exactly the same streaming UTF-8 conversion as before. */
export function decodeLocalOutput(output:(text:string)=>void):DecodedByteOutput{
    const decoder=new StringDecoder('utf8');
    return {write:bytes=>output(decoder.write(Buffer.from(bytes))),flush:()=>output(decoder.end())};
}
