import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { AplWorkloadRequest, DeepPartial, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:workloads')

/**
 * GET /v2/teams/{teamId}/workloads/{workloadName}
 * Get a specific workload (APL format)
 */
export const getAplWorkload = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId, workloadName } = req.params
  debug(`getWorkload(${workloadName})`)
  const data = resources(req).workloads.get(teamId, workloadName)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/teams/{teamId}/workloads/{workloadName}
 * Edit a workload (APL format)
 */
export const editAplWorkload = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, workloadName } = req.params
  debug(`editWorkload(${workloadName})`)
  const data = await resources(req).workloads.replace(
    req.user.email,
    teamId,
    workloadName,
    req.body as AplWorkloadRequest,
  )
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/teams/{teamId}/workloads/{workloadName}
 * Partially update a workload (APL format)
 */
export const patchAplWorkload = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, workloadName } = req.params
  debug(`editWorkload(${workloadName}, patch)`)
  const data = await resources(req).workloads.patch(
    req.user.email,
    teamId,
    workloadName,
    req.body as DeepPartial<AplWorkloadRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/teams/{teamId}/workloads/{workloadName}
 * Delete a workload
 */
export const deleteAplWorkload = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, workloadName } = req.params
  debug(`deleteWorkload(${workloadName})`)
  await resources(req).workloads.delete(req.user.email, teamId, workloadName)
  res.status(200).end()
}
