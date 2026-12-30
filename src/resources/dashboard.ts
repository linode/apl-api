import { AplKind } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'

const counted: Record<string, AplKind> = {
  'code-repositories': 'AplTeamCodeRepo',
  'container-images': 'AplTeamBuild',
  workloads: 'AplTeamWorkload',
  services: 'AplTeamService',
  secrets: 'SealedSecret',
  'network-policies': 'AplTeamNetworkControl',
}

/** How many of each resource a team has, or the whole platform when no team is given. */
export class Dashboard {
  constructor(private values: ValuesRepository) {}

  counts(teamId?: string): { name: string; count: number }[] {
    return Object.entries(counted).map(([name, kind]) => ({
      name,
      count: (teamId ? this.values.getTeamResources(kind, teamId) : this.values.getAllTeamResources(kind)).length,
    }))
  }
}
