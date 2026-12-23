import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:workloadNames')

/**
 * GET /v2/workloadNames
 * Get all workload names
 */
export const getAllWorkloadNames = (req: OpenApiRequestExt, res: Response): void => {
  debug('getAllWorkloadNames')
  const v = resources(req).workloads.names()
  res.json(v)
}
