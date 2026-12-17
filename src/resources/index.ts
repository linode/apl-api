import { Request } from 'express'
import { AplNetpolRequest, AplNetpolResponse } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { netpolRules } from './netpols'
import { TeamResources } from './team-resources'

export interface Resources {
  netpols: TeamResources<AplNetpolRequest, AplNetpolResponse>
}

export function createResources(values: ValuesRepository): Resources {
  return {
    netpols: new TeamResources(values, 'AplTeamNetworkControl', 'Network policy', netpolRules),
  }
}

export const resources = (req: Request): Resources => req.app.locals.resources as Resources
