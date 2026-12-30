import { Response } from 'express'
import { App, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

/**
 * GET /v1/apps/{teamId}/{appId}
 * Get a specific team app
 */
export const getTeamApp = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, appId } = req.params
  res.json(await resources(req).apps.get(teamId, appId))
}

/**
 * PUT /v1/apps/{teamId}/{appId}
 * Edit a team app
 */
export const editApp = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { appId } = req.params
  res.json(await resources(req).apps.edit(req.user.email, appId, req.body as App))
}
