import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:kubernetes:services')

/**
 * GET /v2/teams/{teamId}/kubernetes/services
 * Get all Kubernetes services for a team
 */
export const getK8sServices = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId } = req.params
  debug('getAllK8sServices')
  try {
    const v = await resources(req).kubernetes.services(teamId)
    res.json(v)
  } catch (e) {
    debug(e)
    res.json([])
  }
}
