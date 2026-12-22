import Debug from 'debug'
import { Response } from 'express'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:dashboard')

/**
 * GET /v1/dashboard
 * Get dashboard information
 */
export const getDashboard = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const teamId = req.query.teamId as string | undefined
  debug(`getDashboard(${teamId})`)
  res.json(resources(req).dashboard.counts(teamId))
}
