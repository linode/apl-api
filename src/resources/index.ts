import { Request } from 'express'
import {
  AplBuildRequest,
  AplBuildResponse,
  AplNetpolRequest,
  AplNetpolResponse,
  AplPolicyRequest,
  AplPolicyResponse,
  AplServiceRequest,
  AplServiceResponse,
} from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { buildRules } from './builds'
import { netpolRules } from './netpols'
import { serviceRules } from './services'
import { TeamResources } from './team-resources'

export interface Resources {
  aplServices: TeamResources<AplServiceRequest, AplServiceResponse>
  builds: TeamResources<AplBuildRequest, AplBuildResponse>
  netpols: TeamResources<AplNetpolRequest, AplNetpolResponse>
  policies: TeamResources<AplPolicyRequest, AplPolicyResponse>
}

export function createResources(values: ValuesRepository): Resources {
  return {
    aplServices: new TeamResources(values, 'AplTeamService', 'Service', serviceRules),
    builds: new TeamResources(
      values,
      'AplTeamBuild',
      'Container image',
      buildRules((name) => values.isAppEnabled(name)),
    ),
    netpols: new TeamResources(values, 'AplTeamNetworkControl', 'Network policy', netpolRules),
    policies: new TeamResources(values, 'AplTeamPolicy', 'Policy'),
  }
}

export const resources = (req: Request): Resources => req.app.locals.resources as Resources
