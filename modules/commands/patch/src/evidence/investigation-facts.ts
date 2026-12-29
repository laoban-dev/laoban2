import type {DeliveryHistoryRecord} from '../index';
import {resolutionActivities} from '../task-activity';
import type {ResolutionActivity} from '../task-activity';
import type {InvestigationFact} from './contract';

function investigationKind(r:ResolutionActivity):InvestigationFact['kind']{
    return r.ignored?'ignored':r.noChange?'no-change':r.copied?'requested':'unconfirmed';
}

function investigationFact(r:ResolutionActivity):InvestigationFact{
    return {session:r.session,targetSession:r.targetSession,key:r.key,number:r.number,kind:investigationKind(r),
        ...(r.started?{started:r.started}:{}),...(r.completed?{completed:r.completed}:{}),
        ...(r.failureIds?{failureIds:r.failureIds}:{}),...(r.sourceRevision?{sourceRevision:r.sourceRevision}:{}),
        ...(r.checkedRevision?{checkedRevision:r.checkedRevision}:{}),
        ...(r.noChange?{evidence:r.noChange.reason,requestSession:r.noChange.requestSession}:{})};
}

export const normaliseInvestigationFacts=(records:readonly DeliveryHistoryRecord[]):InvestigationFact[]=>
    resolutionActivities(records).map(investigationFact);
