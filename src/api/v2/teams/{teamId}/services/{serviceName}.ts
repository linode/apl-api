import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { AplServiceRequest, DeepPartial, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:services')

/**
 * GET /v2/teams/{teamId}/services/{serviceName}
 * Get a specific service (APL format)
 */
export const getAplService = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId, serviceName } = req.params
  debug(`getService(${serviceName})`)
  const data = resources(req).aplServices.get(teamId, serviceName)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/teams/{teamId}/services/{serviceName}
 * Edit a service (APL format)
 */
export const editAplService = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, serviceName } = req.params
  debug(`editService(${serviceName})`)
  const data = await resources(req).aplServices.replace(
    req.user.email,
    teamId,
    serviceName,
    req.body as AplServiceRequest,
  )
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/teams/{teamId}/services/{serviceName}
 * Partially update a service (APL format)
 */
export const patchAplService = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, serviceName } = req.params
  debug(`editService(${serviceName}, patch)`)
  const data = await resources(req).aplServices.patch(
    req.user.email,
    teamId,
    serviceName,
    req.body as DeepPartial<AplServiceRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/teams/{teamId}/services/{serviceName}
 * Delete a service
 */
export const deleteAplService = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, serviceName } = req.params
  debug(`deleteService(${serviceName})`)
  await resources(req).aplServices.delete(req.user.email, teamId, serviceName)
  res.status(200).end()
}
