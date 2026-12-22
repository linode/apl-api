import { Request } from 'express'
import {
  AplBuildRequest,
  AplBuildResponse,
  AplNetpolRequest,
  AplNetpolResponse,
  AplServiceRequest,
  AplServiceResponse,
  SealedSecretManifestRequest,
  SealedSecretManifestResponse,
} from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { Apps } from './apps'
import { buildRules } from './builds'
import { Catalogs } from './catalogs'
import { CloudShells } from './cloudshells'
import { CodeRepos } from './coderepos'
import { Dashboard } from './dashboard'
import { netpolRules } from './netpols'
import { Kubernetes } from './kubernetes'
import { Maintenance } from './maintenance'
import { NamespaceSealedSecrets } from './namespace-sealedsecrets'
import { Policies } from './policies'
import { SealedSecrets } from './sealedsecrets'
import { Session } from './session'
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
  cloudShells: CloudShells
  codeRepos: CodeRepos
  dashboard: Dashboard
  kubernetes: Kubernetes
  maintenance: Maintenance
  namespaceSealedSecrets: NamespaceSealedSecrets
  netpols: TeamResource<AplNetpolRequest, AplNetpolResponse>
  policies: Policies
  sealedSecrets: TeamResource<SealedSecretManifestRequest, SealedSecretManifestResponse>
  session: Session
  settings: Settings
  teams: Teams
  users: Users
  workloads: Workloads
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
    cloudShells: new CloudShells(values),
    codeRepos: new CodeRepos(values),
    dashboard: new Dashboard(values),
    kubernetes: new Kubernetes(values),
    maintenance: new Maintenance(values),
    namespaceSealedSecrets: new NamespaceSealedSecrets(values),
    netpols: new TeamResources(values, 'AplTeamNetworkControl', 'Network policy', netpolRules),
    policies: new Policies(values),
    sealedSecrets: new SealedSecrets(values),
    session: new Session(values),
    settings: new Settings(values),
    teams: new Teams(values),
    users: new Users(values),
    workloads: new Workloads(values),
  }
}

export const resources = (req: Request): Resources => req.app.locals.resources as Resources
