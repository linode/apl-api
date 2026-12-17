import Debug from 'debug'
import { Response } from 'express'
import { AplBuildRequest, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:builds')

/**
 * GET /v2/teams/{teamId}/builds
 * Get all builds for a team (APL format)
 */
export const getTeamAplBuilds = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId } = req.params
  debug(`getTeamBuilds(${teamId})`)
  const v = resources(req).builds.listForTeam(teamId)
  res.json(v)
}

/**
 * POST /v2/teams/{teamId}/builds
 * Create a new build (APL format)
 */
export const createAplBuild = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId } = req.params
  debug(`createBuild(${teamId}, ...)`)
  const v = await resources(req).builds.create(req.user.email, teamId, req.body as AplBuildRequest)
  res.json(v)
}
