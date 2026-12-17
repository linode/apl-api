import Debug from 'debug'
import { Response } from 'express'
import { assertNamespaceAccess } from 'src/api/namespace-access'
import { ensureStatus } from 'src/api/response-utils'
import { DeepPartial, OpenApiRequestExt, SealedSecretManifestRequest } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:teams:sealedsecrets')

/**
 * GET /v2/namespaces/{namespace}/sealedsecrets/{sealedSecretName}
 * Get a specific sealed secret for namespace (SealedSecret manifest format)
 */
export const getAplNamespaceSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { namespace, sealedSecretName } = req.params
  assertNamespaceAccess(namespace, req.user)
  debug(`getSealedSecret(${sealedSecretName}) for namespace(${namespace})`)
  const data = resources(req).namespaceSealedSecrets.get(namespace, sealedSecretName)
  res.json(ensureStatus(data))
}

/**
 * PUT /v2/namespaces/{namespace}/sealedsecrets/{sealedSecretName}
 * Edit a sealed secret for namespace (SealedSecret manifest format)
 */
export const editAplNamespaceSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { namespace, sealedSecretName } = req.params
  assertNamespaceAccess(namespace, req.user)
  debug(`editSealedSecret(${sealedSecretName}) for namespace(${namespace})`)
  const data = await resources(req).namespaceSealedSecrets.replace(
    req.user.email,
    namespace,
    sealedSecretName,
    req.body as SealedSecretManifestRequest,
  )
  res.json(ensureStatus(data))
}

/**
 * PATCH /v2/namespaces/{namespace}/sealedsecrets/{sealedSecretName}
 * Partially update a sealed secret for namespace (SealedSecret manifest format)
 */
export const patchAplNamespaceSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { namespace, sealedSecretName } = req.params
  assertNamespaceAccess(namespace, req.user)
  debug(`editSealedSecret(${sealedSecretName} for namespace(${namespace}), patch)`)
  const data = await resources(req).namespaceSealedSecrets.patch(
    req.user.email,
    namespace,
    sealedSecretName,
    req.body as DeepPartial<SealedSecretManifestRequest>,
  )
  res.json(ensureStatus(data))
}

/**
 * DELETE /v2/namespaces/{namespace}/sealedsecrets/{sealedSecretName}
 * Delete a sealed secret for namespace
 */
export const deleteAplNamespaceSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { namespace, sealedSecretName } = req.params
  assertNamespaceAccess(namespace, req.user)
  debug(`deleteSealedSecret(${sealedSecretName}) for namespace(${namespace})`)
  await resources(req).namespaceSealedSecrets.delete(req.user.email, namespace, sealedSecretName)
  res.status(200).end()
}
