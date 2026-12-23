import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:internalRepoUrls')

/**
 * GET /v2/teams/{teamId}/internalRepoUrls
 * Get internal repository URLs for a team
 */
export const getInternalRepoUrls = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId } = req.params

  debug(`getInternalRepoUrls ${teamId}`)

  const v = await resources(req).codeRepos.internalUrls(teamId)
  res.json(v)
}
