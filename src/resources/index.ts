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
import { Apps } from './apps'
import { buildRules } from './builds'
import { Catalogs } from './catalogs'
import { CodeRepos } from './coderepos'
import { netpolRules } from './netpols'
import { NamespaceSealedSecrets } from './namespace-sealedsecrets'
import { SealedSecrets } from './sealedsecrets'
import { serviceRules } from './services'
import { Settings } from './settings'
import { TeamResource, TeamResources } from './team-resources'
import { Teams } from './teams'
import { Users } from './users'
import { Workloads } from './workloads'

export interface Resources {
  apps: Apps
  aplServices: TeamResource<AplServiceRequest, AplServiceResponse>
  builds: TeamResource<AplBuildRequest, AplBuildResponse>
  catalogs: Catalogs
  codeRepos: TeamResource<AplCodeRepoRequest, AplCodeRepoResponse>
  namespaceSealedSecrets: NamespaceSealedSecrets
  netpols: TeamResource<AplNetpolRequest, AplNetpolResponse>
  policies: TeamResource<AplPolicyRequest, AplPolicyResponse>
  sealedSecrets: TeamResource<SealedSecretManifestRequest, SealedSecretManifestResponse>
  settings: Settings
  teams: Teams
  users: Users
  workloads: TeamResource<AplWorkloadRequest, AplWorkloadResponse>
}

export function createResources(values: ValuesRepository): Resources {
  return {
    apps: new Apps(values),
    aplServices: new TeamResources(values, 'AplTeamService', 'Service', serviceRules),
    builds: new TeamResources(
      values,
      'AplTeamBuild',
      'Container image',
      buildRules((name) => values.isAppEnabled(name)),
    ),
    catalogs: new Catalogs(values),
    codeRepos: new CodeRepos(values),
    namespaceSealedSecrets: new NamespaceSealedSecrets(values),
    netpols: new TeamResources(values, 'AplTeamNetworkControl', 'Network policy', netpolRules),
    policies: new TeamResources(values, 'AplTeamPolicy', 'Policy'),
    sealedSecrets: new SealedSecrets(values),
    settings: new Settings(values),
    teams: new Teams(values),
    users: new Users(values),
    workloads: new Workloads(values),
  }
}

export const resources = (req: Request): Resources => req.app.locals.resources as Resources
