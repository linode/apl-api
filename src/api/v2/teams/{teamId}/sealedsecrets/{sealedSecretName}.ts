import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { DeepPartial, OpenApiRequestExt, SealedSecretManifestRequest } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:sealedsecrets')

/**
 * GET /v2/teams/{teamId}/sealedsecrets/{sealedSecretName}
 * Get a specific sealed secret (SealedSecret manifest format)
 */
export const getAplSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, sealedSecretName } = req.params
  debug(`getSealedSecret(${sealedSecretName})`)
  const data = resources(req).sealedSecrets.get(teamId, sealedSecretName)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/teams/{teamId}/sealedsecrets/{sealedSecretName}
 * Edit a sealed secret (SealedSecret manifest format)
 */
export const editAplSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, sealedSecretName } = req.params
  debug(`editSealedSecret(${sealedSecretName})`)
  const data = await resources(req).sealedSecrets.replace(
    req.user.email,
    teamId,
    sealedSecretName,
    req.body as SealedSecretManifestRequest,
  )
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/teams/{teamId}/sealedsecrets/{sealedSecretName}
 * Partially update a sealed secret (SealedSecret manifest format)
 */
export const patchAplSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, sealedSecretName } = req.params
  debug(`editSealedSecret(${sealedSecretName}, patch)`)
  const data = await resources(req).sealedSecrets.patch(
    req.user.email,
    teamId,
    sealedSecretName,
    req.body as DeepPartial<SealedSecretManifestRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/teams/{teamId}/sealedsecrets/{sealedSecretName}
 * Delete a sealed secret
 */
export const deleteAplSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, sealedSecretName } = req.params
  debug(`deleteSealedSecret(${sealedSecretName})`)
  await resources(req).sealedSecrets.delete(req.user.email, teamId, sealedSecretName)
  res.status(200).end()
}
