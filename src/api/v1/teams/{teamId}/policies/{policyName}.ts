import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt, Policy } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:teams:policies')

/**
 * GET /v1/teams/{teamId}/policies/{policyName}
 * Get a specific policy
 */
export const getPolicy = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId, policyName } = req.params
  debug(`getPolicy(${policyName})`)
  const data = req.otomi.getPolicy(teamId, policyName)
  res.json(data)
}

/**
 * PUT /v1/teams/{teamId}/policies/{policyName}
 * Edit a policy
 */
export const editPolicy = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, policyName } = req.params
  debug(`editPolicy(${policyName})`)
  const policy = await resources(req).policies.replace(req.user.email, teamId, policyName, {
    kind: 'AplTeamPolicy',
    metadata: { name: policyName },
    spec: req.body as Policy,
  })
  res.json(policy.spec)
}
