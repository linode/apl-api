import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:cloudtty')

/**
 * GET /v2/cloudtty
 * Connect to CloudTTY
 */
export const connectAplCloudtty = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const sessionUser = req.user
  debug(`connectCloudtty - ${sessionUser.email} - ${sessionUser.sub}`)
  const { teamId } = req.query as { teamId: string }
  const v = await resources(req).cloudShells.connect(teamId, sessionUser)
  res.json(v)
}

/**
 * DELETE /v2/cloudtty
 * Delete CloudTTY connection
 */
export const deleteAplCloudtty = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const sessionUser = req.user
  debug(`deleteCloudtty - ${sessionUser.email} - ${sessionUser.sub}`)
  const { teamId } = req.query as { teamId: string }
  await resources(req).cloudShells.delete(teamId, sessionUser)
  res.status(200).end()
}
