import { cloneDeep, set } from 'lodash'
import { AlreadyExists, NotExistError } from 'src/error'
import { DeepPartial, SealedSecretManifestRequest, SealedSecretManifestResponse } from 'src/otomi-models'
import { ensureSealedSecretMetadata, sealedSecretManifest } from 'src/utils/sealedSecretUtils'
import { ValuesRepository } from 'src/values/values-repository'
import { WorktreeWriter } from 'src/values/worktree'
import { assertMinLength } from './assert'
import { patchedSecret, replacedSecret } from './sealedsecrets'

type Request = SealedSecretManifestRequest
type Response = SealedSecretManifestResponse

const kind = 'AplNamespaceSealedSecret'

/** Sealed secrets in a namespace outside a team, like the ones the platform's operators read. */
export class NamespaceSealedSecrets {
  constructor(private values: ValuesRepository) {}

  /** The namespaces outside teams that hold sealed secrets. */
  namespaces(): string[] {
    return this.values.getNamespacesWithSealedSecrets()
  }

  list(namespace: string): Response[] {
    return this.values
      .getNamespaceResources(kind, namespace)
      .map((secret) => set(cloneDeep(secret as Response), 'spec.template.metadata.namespace', namespace))
  }

  get(namespace: string, name: string): Response {
    return ensureSealedSecretMetadata(this.stored(namespace, name))
  }

  async create(editor: string, namespace: string, request: Request): Promise<Response> {
    assertMinLength('Secret name', request.metadata.name, 2)
    return this.values.commitAndPush(editor, (worktree) => {
      if (this.values.getNamespaceResource(kind, namespace, request.metadata.name))
        throw new AlreadyExists('SealedSecret name already exists')
      return this.write(worktree, namespace, request)
    })
  }

  async replace(editor: string, namespace: string, name: string, request: DeepPartial<Request>): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) =>
      this.write(worktree, namespace, replacedSecret(this.stored(namespace, name), name, request)),
    )
  }

  async patch(editor: string, namespace: string, name: string, request: DeepPartial<Request>): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) =>
      this.write(worktree, namespace, patchedSecret(this.stored(namespace, name), name, request)),
    )
  }

  async delete(editor: string, namespace: string, name: string): Promise<void> {
    await this.values.commitAndPush(editor, (worktree) => worktree.deleteInNamespace(kind, namespace, name))
  }

  private stored(namespace: string, name: string): Response {
    const secret = this.values.getNamespaceResource(kind, namespace, name)
    if (!secret) throw new NotExistError(`SealedSecret ${name} not found in namespace ${namespace}`)
    return secret as Response
  }

  private async write(worktree: WorktreeWriter, namespace: string, secret: Request): Promise<Response> {
    const manifest = sealedSecretManifest(undefined, secret, namespace)
    await worktree.writeInNamespace(kind, namespace, manifest as never)
    return manifest
  }
}
