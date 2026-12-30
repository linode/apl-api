import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:maintenance')

/**
 * POST /v1/maintenance/delete-gitea-users
 * Delete Gitea users (and their personal repositories) so they can log in again through Dex
 */
export const deleteGiteaUsers = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const dryRun = String(req.query.dryRun) === 'true'
  debug('deleteGiteaUsers', { dryRun })
  res.json(await resources(req).maintenance.deleteGiteaUsers(dryRun))
}

/**
 * POST /v1/maintenance/delete-harbor-users
 * Delete Harbor users so they can log in again through Dex
 */
export const deleteHarborUsers = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const dryRun = String(req.query.dryRun) === 'true'
  debug('deleteHarborUsers', { dryRun })
  res.json(await resources(req).maintenance.deleteHarborUsers(dryRun))
}
