import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:policies')

/**
 * GET /v1/policies
 * Get all policies across all teams
 */
export const getAllPolicies = (req: OpenApiRequestExt, res: Response): void => {
  debug('getAllPolicies')
  res.json(resources(req).policies.specsPerTeam())
}
