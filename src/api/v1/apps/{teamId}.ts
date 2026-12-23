import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:apps')

/**
 * GET /v1/apps/{teamId}
 * Get apps for a team
 * Returns list of team apps with their ids and enabled status
 */
export const getTeamApps = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId } = req.params
  debug('getTeamApps', teamId)
  res.json(await resources(req).apps.listForTeam(teamId))
}

/**
 * PUT /v1/apps/{teamId}
 * Toggle apps for a team
 */
export const toggleApps = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { ids, enabled } = req.body
  debug('toggleApps')
  await resources(req).apps.toggle(req.user.email, ids as string[], enabled as boolean)
  res.end()
}
