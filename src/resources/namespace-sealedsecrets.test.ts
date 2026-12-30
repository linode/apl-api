import { AlreadyExists, NotExistError, ValidationError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { SealedSecretManifestRequest } from 'src/otomi-models'
import { sealedSecretManifest } from 'src/utils/sealedSecretUtils'
import { fakeValues } from './fake-values'
import { NamespaceSealedSecrets } from './namespace-sealedsecrets'

const user = 'editor@test'

const request = (name: string, spec: Partial<SealedSecretManifestRequest['spec']>) =>
  ({ kind: 'SealedSecret', metadata: { name }, spec }) as SealedSecretManifestRequest

describe('NamespaceSealedSecrets', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let secrets: NamespaceSealedSecrets

  beforeEach(() => {
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    secrets = new NamespaceSealedSecrets(fake.values)
    const existing = request('db', { encryptedData: { user: 'Ag-u' }, template: { type: 'kubernetes.io/basic-auth' } })
    fileStore.set(
      'env/manifests/namespaces/argocd/sealedsecrets/db.yaml',
      sealedSecretManifest(undefined, existing, 'argocd'),
    )
  })

  it('stores a SealedSecret manifest in the namespace', async () => {
    const created = await secrets.create(user, 'argocd', request('api', { encryptedData: { token: 'Ag-t' } }))

    expect(created.metadata).toMatchObject({ name: 'api', namespace: 'argocd' })
    expect(commits[0].writtenInNamespace).toEqual([['argocd', created]])
  })

  it('rejects a short or taken name without committing', async () => {
    await expect(secrets.create(user, 'argocd', request('a', {}))).rejects.toThrow(ValidationError)
    await expect(secrets.create(user, 'argocd', request('db', {}))).rejects.toThrow(AlreadyExists)
    expect(commits).toHaveLength(0)
  })

  it('put replaces the data, patch merges it, and both keep the template', async () => {
    const replaced = await secrets.replace(user, 'argocd', 'db', request('db', { encryptedData: { pass: 'Ag-p' } }))
    const patched = await secrets.patch(user, 'argocd', 'db', { spec: { encryptedData: { pass: 'Ag-p' } } })

    expect(replaced.spec.encryptedData).toEqual({ pass: 'Ag-p' })
    expect(patched.spec.encryptedData).toEqual({ user: 'Ag-u', pass: 'Ag-p' })
    expect(patched.spec.template?.type).toBe('kubernetes.io/basic-auth')
  })

  it('lists with the namespace set, without changing what is stored', () => {
    const [listed] = secrets.list('argocd')

    expect(listed.spec.template?.metadata).toMatchObject({ namespace: 'argocd' })
    expect(secrets.list('other')).toEqual([])
  })

  it('throws NotExistError for a missing secret, and deletes by name', async () => {
    expect(() => secrets.get('argocd', 'nope')).toThrow(NotExistError)
    await expect(secrets.replace(user, 'argocd', 'nope', request('nope', {}))).rejects.toThrow(NotExistError)

    await secrets.delete(user, 'argocd', 'db')
    expect(commits[0].deletedInNamespace).toEqual([['AplNamespaceSealedSecret', 'argocd', 'db']])
  })
})
