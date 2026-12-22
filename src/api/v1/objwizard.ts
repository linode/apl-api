import Debug from 'debug'
import { Response } from 'express'
import { ObjWizard, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v1:objwizard')

/**
 * POST /v1/objwizard
 * Create object wizard
 */
export const createObjWizard = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  debug('createObjWizard')
  const v = await resources(req).settings.createObjWizard(req.user.email, req.body as ObjWizard)
  res.json(v)
}
