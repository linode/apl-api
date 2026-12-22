import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:session')

/**
 * GET /v1/session
 * Get current session information
 */
export const getSession = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  debug('getSession')
  const data = await resources(req).session.get(req.user)
  res.json(data)
}
