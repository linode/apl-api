import { Request } from 'express'
import {
  AplBuildRequest,
  AplBuildResponse,
  AplCodeRepoRequest,
  AplCodeRepoResponse,
  AplNetpolRequest,
  AplNetpolResponse,
  AplPolicyRequest,
  AplPolicyResponse,
  AplServiceRequest,
  AplServiceResponse,
  AplWorkloadRequest,
  AplWorkloadResponse,
  SealedSecretManifestRequest,
  SealedSecretManifestResponse,
} from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { buildRules } from './builds'
import { CodeRepos } from './coderepos'
import { netpolRules } from './netpols'
import { SealedSecrets } from './sealedsecrets'
import { serviceRules } from './services'
import { TeamResource, TeamResources } from './team-resources'
import { Teams } from './teams'
import { Users } from './users'
import { Workloads } from './workloads'

export interface Resources {
  aplServices: TeamResource<AplServiceRequest, AplServiceResponse>
  builds: TeamResource<AplBuildRequest, AplBuildResponse>
  codeRepos: TeamResource<AplCodeRepoRequest, AplCodeRepoResponse>
  netpols: TeamResource<AplNetpolRequest, AplNetpolResponse>
  policies: TeamResource<AplPolicyRequest, AplPolicyResponse>
  sealedSecrets: TeamResource<SealedSecretManifestRequest, SealedSecretManifestResponse>
  teams: Teams
  users: Users
  workloads: TeamResource<AplWorkloadRequest, AplWorkloadResponse>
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
    codeRepos: new CodeRepos(values),
    netpols: new TeamResources(values, 'AplTeamNetworkControl', 'Network policy', netpolRules),
    policies: new TeamResources(values, 'AplTeamPolicy', 'Policy'),
    sealedSecrets: new SealedSecrets(values),
    teams: new Teams(values),
    users: new Users(values),
    workloads: new Workloads(values),
  }
}

export const resources = (req: Request): Resources => req.app.locals.resources as Resources
