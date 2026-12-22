import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:testRepoConnect')

/**
 * GET /v2/testRepoConnectPlatform
 * Test repository connection as platform admin
 */
export const getTestRepoConnectPlatform = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  debug('testRepoConnectPlatform', req.query)

  const { url, secret } = req.query as {
    url: string
    secret?: string
  }

  res.json(await resources(req).codeRepos.testConnection('admin', url, secret || ''))
}
