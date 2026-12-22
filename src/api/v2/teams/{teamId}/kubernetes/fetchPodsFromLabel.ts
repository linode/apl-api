import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:kubernetes:fetchPodsFromLabel')

/**
 * GET /v2/teams/{teamId}/kubernetes/fetchPodsFromLabel
 * Fetch pods by label selector
 */
export const fetchPodsFromLabel = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  debug('fetchPodsFromLabel')
  try {
    const { labelSelector, namespace } = req.query as { labelSelector: string; namespace: string }
    const v = await resources(req).kubernetes.podNames(labelSelector, namespace)
    res.json(v)
  } catch (e) {
    debug(e)
    res.json([])
  }
}
