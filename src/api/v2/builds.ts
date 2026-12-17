import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:builds')

/**
 * GET /v2/builds
 * Get all builds across all teams (APL format)
 */
export const getAllAplBuilds = (req: OpenApiRequestExt, res: Response): void => {
  debug('getAllBuilds')
  const v = resources(req).builds.listAll()
  res.json(v)
}
