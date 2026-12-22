import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:kubernetes:networkPolicies')

/**
 * GET /v2/teams/{teamId}/kubernetes/networkPolicies
 * Get K8s pod labels for a workload
 */
export const getK8sPodLabelsForWorkload = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  debug('getAllK8sPodLabelsForWorkload')
  try {
    const { workloadName, namespace } = req.query as { workloadName: string; namespace: string }
    const v = await resources(req).kubernetes.podLabels(workloadName, namespace)
    res.json(v)
  } catch (e) {
    debug(e)
    res.json([])
  }
}
