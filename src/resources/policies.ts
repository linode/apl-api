import { AplPolicyRequest, AplPolicyResponse, Policies as PolicySpecs, Policy } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { TeamResources } from './team-resources'

/** Kyverno policy settings per team. The v1 API uses only the specs, keyed by policy name. */
export class Policies extends TeamResources<AplPolicyRequest, AplPolicyResponse> {
  constructor(values: ValuesRepository) {
    super(values, 'AplTeamPolicy', 'Policy')
  }

  specsForTeam(teamId: string): PolicySpecs {
    return Object.fromEntries(this.listForTeam(teamId).map(({ metadata, spec }) => [metadata.name, spec]))
  }

  specsPerTeam(): Record<string, PolicySpecs> {
    return Object.fromEntries(this.values.getTeamIds().map((teamId) => [teamId, this.specsForTeam(teamId)]))
  }

  async replaceSpec(editor: string, teamId: string, name: string, spec: Policy): Promise<Policy> {
    const policy = await this.replace(editor, teamId, name, { kind: 'AplTeamPolicy', metadata: { name }, spec })
    return policy.spec
  }
}
