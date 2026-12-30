import Debug from 'debug'
import { Response } from 'express'
import { ensureStatus } from 'src/api/response-utils'
import { AplCatalogRequest, DeepPartial, OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:catalogs')

/**
 * GET /v2/catalogs/{catalogId}
 * Get a specific catalog
 */
export const getAplCatalog = (req: OpenApiRequestExt, res: Response): void => {
  const { catalogId } = req.params
  debug(`getAplCatalog(${catalogId})`)
  const data = resources(req).catalogs.get(catalogId)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/catalogs/{catalogId}
 * Edit a catalog
 */
export const editAplCatalog = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { catalogId } = req.params
  debug(`editAplCatalog(${catalogId})`)
  const data = await resources(req).catalogs.replace(req.user.email, catalogId, req.body as AplCatalogRequest)
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/catalogs/{catalogId}
 * Partially update a catalog
 */
export const patchAplCatalog = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { catalogId } = req.params
  debug(`patchAplCatalog(${catalogId})`)
  const data = await resources(req).catalogs.patch(
    req.user.email,
    catalogId,
    req.body as DeepPartial<AplCatalogRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/catalogs/{catalogId}
 * Delete a catalog
 */
export const deleteAplCatalog = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { catalogId } = req.params
  debug(`deleteAplCatalog(${catalogId})`)
  await resources(req).catalogs.delete(req.user.email, catalogId)
  res.status(200).end()
}
