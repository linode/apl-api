import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { AplCodeRepoRequest, DeepPartial, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:codeRepos')

/**
 * GET /v2/teams/{teamId}/coderepos/{codeRepositoryName}
 * Get a specific code repository (APL format)
 */
export const getAplCodeRepo = (req: OpenApiRequestExt, res: Response): void => {
  const { teamId, codeRepositoryName } = req.params
  debug(`getCodeRepo(${codeRepositoryName})`)
  const data = resources(req).codeRepos.get(teamId, codeRepositoryName)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/teams/{teamId}/coderepos/{codeRepositoryName}
 * Edit a code repository (APL format)
 */
export const editAplCodeRepo = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, codeRepositoryName } = req.params
  debug(`editCodeRepo(${codeRepositoryName})`)
  const data = await resources(req).codeRepos.replace(
    req.user.email,
    teamId,
    codeRepositoryName,
    req.body as AplCodeRepoRequest,
  )
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/teams/{teamId}/coderepos/{codeRepositoryName}
 * Partially update a code repository (APL format)
 */
export const patchAplCodeRepo = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, codeRepositoryName } = req.params
  debug(`editCodeRepo(${codeRepositoryName}, patch)`)
  const data = await resources(req).codeRepos.patch(
    req.user.email,
    teamId,
    codeRepositoryName,
    req.body as DeepPartial<AplCodeRepoRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/teams/{teamId}/coderepos/{codeRepositoryName}
 * Delete a code repository
 */
export const deleteAplCodeRepo = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId, codeRepositoryName } = req.params
  debug(`deleteCodeRepo(${codeRepositoryName})`)
  await resources(req).codeRepos.delete(req.user.email, teamId, codeRepositoryName)
  res.status(200).end()
}
