import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:teams:policies')

/**
 * GET /v1/teams/{teamId}/policies
 * Get all policies for a team
 */
export const getTeamPolicies = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId } = req.params
  debug(`getTeamPolicies(${teamId})`)
  res.json(resources(req).policies.specsForTeam(teamId))
}
