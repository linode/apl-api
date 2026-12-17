import Debug from 'debug'
import { Response } from 'express'
import { assertNamespaceAccess } from 'src/api/namespace-access'
import { ensureStatus } from 'src/api/response-utils'
import { OpenApiRequestExt, SealedSecretManifestRequest } from 'src/otomi-models'
import { resources } from 'src/resources'

const debug = Debug('otomi:api:v2:namespaces:sealedsecrets')

/**
 * GET /v2/namespaces/{namespace}/sealedsecrets
 * get all sealed secrets for namespace (SealedSecret manifest format)
 */
export const getAplNamespaceSealedSecrets = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { namespace } = req.params
  assertNamespaceAccess(namespace, req.user)
  debug(`getAplNamespaceSealedSecrets(${namespace}, ...)`)
  const v = resources(req).namespaceSealedSecrets.list(namespace)
  res.json(v.map((secret) => ensureStatus(secret)))
}

/**
 * POST /v2/namespaces/{namespace}/sealedsecrets
 * Create a new sealed secret (SealedSecret manifest format)
 */
export const createAplNamespaceSealedSecret = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { namespace } = req.params
  assertNamespaceAccess(namespace, req.user)
  debug(`createNamespaceSealedSecret(${namespace}, ...)`)
  const v = await resources(req).namespaceSealedSecrets.create(
    req.user.email,
    namespace,
    req.body as SealedSecretManifestRequest,
  )
  res.json(ensureStatus(v))
}
