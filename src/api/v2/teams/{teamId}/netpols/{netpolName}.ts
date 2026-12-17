import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { AplNetpolRequest, DeepPartial, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:netpols')

/**
 * GET /v2/teams/{teamId}/netpols/{netpolName}
 * Get a specific network policy (APL format)
 */
export const getAplNetpol = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId, netpolName } = req.params
  debug(`getNetpol(${netpolName})`)
  const data = resources(req).netpols.get(teamId, netpolName)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/teams/{teamId}/netpols/{netpolName}
 * Edit a network policy (APL format)
 */
export const editAplNetpol = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, netpolName } = req.params
  debug(`editNetpol(${netpolName})`)
  const data = await resources(req).netpols.replace(req.user.email, teamId, netpolName, req.body as AplNetpolRequest)
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/teams/{teamId}/netpols/{netpolName}
 * Partially update a network policy (APL format)
 */
export const patchAplNetpol = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, netpolName } = req.params
  debug(`editNetpol(${netpolName}, patch)`)
  const data = await resources(req).netpols.patch(
    req.user.email,
    teamId,
    netpolName,
    req.body as DeepPartial<AplNetpolRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/teams/{teamId}/netpols/{netpolName}
 * Delete a network policy
 */
export const deleteAplNetpol = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, netpolName } = req.params
  debug(`deleteNetpol(${netpolName})`)
  await resources(req).netpols.delete(req.user.email, teamId, netpolName)
  res.status(200).end()
}
