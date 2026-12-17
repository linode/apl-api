import { AlreadyExists, NotExistError, ValidationError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { AplTeamObject, SealedSecretManifestRequest } from 'src/otomi-models'
import { ensureEncryptedData, sealedSecretManifest } from 'src/utils/sealedSecretUtils'
import { fakeValues } from './fake-values'
import { SealedSecrets } from './sealedsecrets'

jest.mock('src/utils/sealedSecretUtils', () => ({
  ...jest.requireActual('src/utils/sealedSecretUtils'),
  ensureEncryptedData: jest.fn(async (data: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, value.startsWith('Ag') ? value : `Ag-${value}`]),
    ),
  ),
}))

const user = 'editor@test'

const request = (name: string, spec: Partial<SealedSecretManifestRequest['spec']>) =>
  ({ kind: 'SealedSecret', metadata: { name }, spec }) as SealedSecretManifestRequest

describe('SealedSecrets', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let secrets: SealedSecrets

  beforeEach(() => {
    jest.clearAllMocks()
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    secrets = new SealedSecrets(fake.values)
    const existing = request('db', {
      encryptedData: { user: 'Ag-u', pass: 'Ag-p' },
      template: { type: 'kubernetes.io/basic-auth' },
    })
    fileStore.setTeamResource(sealedSecretManifest('demo', existing) as unknown as AplTeamObject)
  })

  it('stores a SealedSecret manifest for the team and seals plain values first', async () => {
    const created = await secrets.create(user, 'demo', request('api', { encryptedData: { token: 'plain' } }))

    expect(created).toMatchObject({
      kind: 'SealedSecret',
      metadata: { name: 'api', namespace: 'team-demo', labels: { 'apl.io/teamId': 'demo' } },
      spec: { encryptedData: { token: 'Ag-plain' } },
    })
    expect(commits[0].written).toEqual([created])
  })

  it('rejects a short name before sealing anything', async () => {
    await expect(secrets.create(user, 'demo', request('a', { encryptedData: { x: 'plain' } }))).rejects.toThrow(
      ValidationError,
    )
    expect(ensureEncryptedData).not.toHaveBeenCalled()
  })

  it('rejects a taken name without committing', async () => {
    await expect(secrets.create(user, 'demo', request('db', {}))).rejects.toThrow(AlreadyExists)
    expect(commits).toHaveLength(0)
  })

  it('replaces the data on a put and merges it on a patch, keeping the template', async () => {
    const replaced = await secrets.replace(user, 'demo', 'db', request('db', { encryptedData: { pass: 'new' } }))
    const patched = await secrets.patch(user, 'demo', 'db', { spec: { encryptedData: { pass: 'new' } } })

    expect(replaced.spec.encryptedData).toEqual({ pass: 'Ag-new' })
    expect(patched.spec.encryptedData).toEqual({ user: 'Ag-u', pass: 'Ag-new' })
    expect(replaced.spec.template?.type).toBe('kubernetes.io/basic-auth')
    expect(patched.spec.template?.type).toBe('kubernetes.io/basic-auth')
  })

  it('throws NotExistError for an unknown secret', async () => {
    expect(() => secrets.get('demo', 'missing')).toThrow(NotExistError)
    await expect(secrets.replace(user, 'demo', 'missing', request('missing', {}))).rejects.toThrow(NotExistError)
  })

  it('lists with the team label and deletes the manifest', async () => {
    expect(secrets.listForTeam('demo').map((secret) => secret.metadata.name)).toEqual(['db'])

    await secrets.delete(user, 'demo', 'db')

    expect(commits[0].deleted).toEqual([['SealedSecret', 'demo', 'db']])
  })
})
