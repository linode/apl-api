import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { OpenApiRequestExt, SealedSecretManifestRequest } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:sealedsecrets')

/**
 * GET /v2/teams/{teamId}/sealedsecrets
 * Get all sealed secrets for a team (SealedSecret manifest format)
 */
export const getAplSealedSecrets = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId } = req.params
  debug(`getSealedSecrets(${teamId})`)
  const v = resources(req).sealedSecrets.listForTeam(teamId)
  res.json(v.map((secret) => ensureStatus(secret)))
}

/**
 * POST /v2/teams/{teamId}/sealedsecrets
 * Create a new sealed secret (SealedSecret manifest format)
 */
export const createAplSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId } = req.params
  debug(`createSealedSecret(${teamId}, ...)`)
  const v = await resources(req).sealedSecrets.create(req.user.email, teamId, req.body as SealedSecretManifestRequest)
  res.json(ensureStatus(v))
}
