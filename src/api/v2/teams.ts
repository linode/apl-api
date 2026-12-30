import Debug from 'debug'
import { Response } from 'express'
import { AplTeamSettingsRequest, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams')

/**
 * GET /v2/teams
 * Get teams collection
 */
export const getAplTeams = (req: OpenApiRequestExt, res: Response): void => {
  debug('getTeams')
  res.json(resources(req).teams.list())
}

/**
 * POST /v2/teams
 * Create a team
 */
export const createAplTeam = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  debug('createTeam')
  const data = await resources(req).teams.create(req.user.email, req.body as AplTeamSettingsRequest)
  res.json(data)
}
