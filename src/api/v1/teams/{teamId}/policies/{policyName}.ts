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
  const data = resources(req).policies.get(teamId, policyName).spec
  res.json(data)
}

/**
 * PUT /v1/teams/{teamId}/policies/{policyName}
 * Edit a policy
 */
export const editPolicy = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, policyName } = req.params
  debug(`editPolicy(${policyName})`)
  res.json(await resources(req).policies.replaceSpec(req.user.email, teamId, policyName, req.body as Policy))
}
