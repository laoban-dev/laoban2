import type {TaskPatch} from '../task-activity';
import type {ChangeManifest} from '../delivery/manifest';
import {logicalKey,sameLogicalChange} from '../delivery/manifest';

export const attemptSelector=(m:ChangeManifest)=>logicalKey(m)+'@'+m.change.attempt;
export const acceptedPresent=(history:readonly TaskPatch[],m:ChangeManifest)=>history.find(p=>
    p.state==='ignored — present'&&p.manifest&&p.manifest.project===m.project&&sameLogicalChange(p.manifest,m)&&p.manifest.change.attempt===m.change.attempt);

export const olderThanAcceptedPresent=(history:readonly TaskPatch[],m:ChangeManifest)=>history.some(p=>
    p.state==='ignored — present'&&p.manifest&&p.manifest.project===m.project&&sameLogicalChange(p.manifest,m)&&p.manifest.change.attempt>m.change.attempt);
