import { cloneDeep, merge } from 'lodash'
import { AlreadyExists, NotExistError } from 'src/error'
import { AplTeamObject, DeepPartial, SealedSecretManifestRequest, SealedSecretManifestResponse } from 'src/otomi-models'
import { ensureEncryptedData, ensureSealedSecretMetadata, sealedSecretManifest } from 'src/utils/sealedSecretUtils'
import { ValuesRepository } from 'src/values/values-repository'
import { WorktreeWriter } from 'src/values/worktree'
import { assertMinLength } from './assert'
import { TeamResource } from './team-resources'

type Request = SealedSecretManifestRequest
type Response = SealedSecretManifestResponse
type Template = Request['spec']['template']

export function replacedSecret(existing: Response, name: string, request: DeepPartial<Request>): Request {
  const { template } = request.spec ?? {}
  return {
    kind: 'SealedSecret',
    metadata: { name },
    spec: {
      encryptedData: ((request.spec?.encryptedData ?? existing.spec.encryptedData) || {}) as Record<string, string>,
      template: {
        type: template?.type ?? existing.spec.template?.type,
        immutable: template?.immutable ?? existing.spec.template?.immutable,
        metadata: (template?.metadata ?? existing.spec.template?.metadata) as NonNullable<Template>['metadata'],
      },
    },
  }
}

export function patchedSecret(existing: Response, name: string, request: DeepPartial<Request>): Request {
  return {
    kind: 'SealedSecret',
    metadata: { name },
    spec: {
      encryptedData: merge(
        cloneDeep(existing.spec.encryptedData || {}),
        (request.spec?.encryptedData || {}) as Record<string, string>,
      ),
      template: (request.spec?.template ?? existing.spec.template) as Template,
    },
  }
}

/** Values the console didn't seal are sealed here. That reads the cluster's key, so it happens before the commit. */
async function withSealedValues<T extends DeepPartial<Request>>(teamId: string, secret: T): Promise<T> {
  const encryptedData = secret.spec?.encryptedData as Record<string, string> | undefined
  if (!encryptedData || Object.keys(encryptedData).length === 0) return secret
  return { ...secret, spec: { ...secret.spec, encryptedData: await ensureEncryptedData(encryptedData, teamId) } }
}

/** A team's sealed secrets are stored as SealedSecret manifests, not as APL objects. */
export class SealedSecrets implements TeamResource<Request, Response> {
  constructor(private values: ValuesRepository) {}

  listForTeam(teamId: string): Response[] {
    return this.values
      .getTeamResources('SealedSecret', teamId)
      .map((secret) => ensureSealedSecretMetadata(secret as Response, teamId))
  }

  listAll(): Response[] {
    return this.values.getAllTeamResources('SealedSecret').map((secret) => {
      const manifest = secret as Response
      const teamId = manifest.metadata.namespace?.replace(/^team-/, '') || manifest.metadata.labels?.['apl.io/teamId']
      return teamId ? ensureSealedSecretMetadata(manifest, teamId) : manifest
    })
  }

  get(teamId: string, name: string): Response {
    return ensureSealedSecretMetadata(this.stored(teamId, name), teamId)
  }

  async create(editor: string, teamId: string, request: Request): Promise<Response> {
    assertMinLength('Secret name', request.metadata.name, 2)
    const secret = await withSealedValues(teamId, request)
    return this.values.commitAndPush(editor, (worktree) => {
      if (this.values.getTeamResource('SealedSecret', teamId, secret.metadata.name))
        throw new AlreadyExists('SealedSecret name already exists')
      return this.write(worktree, teamId, secret)
    })
  }

  async replace(editor: string, teamId: string, name: string, request: Request): Promise<Response> {
    const secret = await withSealedValues(teamId, request)
    return this.values.commitAndPush(editor, (worktree) =>
      this.write(worktree, teamId, replacedSecret(this.stored(teamId, name), name, secret)),
    )
  }

  async patch(editor: string, teamId: string, name: string, request: DeepPartial<Request>): Promise<Response> {
    const secret = await withSealedValues(teamId, request)
    return this.values.commitAndPush(editor, (worktree) =>
      this.write(worktree, teamId, patchedSecret(this.stored(teamId, name), name, secret)),
    )
  }

  async delete(editor: string, teamId: string, name: string): Promise<void> {
    await this.values.commitAndPush(editor, (worktree) => worktree.delete('SealedSecret', teamId, name))
  }

  private stored(teamId: string, name: string): Response {
    const secret = this.values.getTeamResource('SealedSecret', teamId, name)
    if (!secret) throw new NotExistError(`SealedSecret ${name} not found in team ${teamId}`)
    return secret as Response
  }

  private async write(worktree: WorktreeWriter, teamId: string, secret: Request): Promise<Response> {
    const manifest = sealedSecretManifest(teamId, secret)
    await worktree.write(manifest as unknown as AplTeamObject)
    return manifest
  }
}
