import { NotExistError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { Settings as SettingsData } from 'src/otomi-models'
import { encryptAndMergeSecrets, sealedSecretManifest } from 'src/utils/sealedSecretUtils'
import { fakeValues } from './fake-values'
import { Settings } from './settings'

jest.mock('src/utils', () => ({
  ...jest.requireActual('src/utils'),
  getValuesSchema: jest.fn(async () => ({
    properties: {
      obj: { properties: { provider: { properties: { secretAccessKey: { type: 'string', 'x-secret': '' } } } } },
    },
  })),
}))

jest.mock('src/utils/sealedSecretUtils', () => ({
  ...jest.requireActual('src/utils/sealedSecretUtils'),
  encryptAndMergeSecrets: jest.fn(async (name, namespace, changed: Record<string, string>) =>
    Object.fromEntries(Object.entries(changed).map(([key, value]) => [key, `Ag-${value}`])),
  ),
}))

const user = 'editor@test'
const secretsPath = 'env/manifests/namespaces/apl-secrets/sealedsecrets/obj-secrets.yaml'

describe('Settings', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let settings: Settings

  beforeEach(() => {
    jest.clearAllMocks()
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    settings = new Settings(fake.values)
  })

  it('writes only the edited setting and returns it', async () => {
    const result = await settings.edit(user, 'dns', { dns: { zones: ['a.com'], empty: '' } } as SettingsData)

    expect(result).toEqual({ dns: { zones: ['a.com'] } })
    expect(commits).toHaveLength(1)
    expect(commits[0].written).toEqual([{ kind: 'AplDns', metadata: { name: 'dns' }, spec: { zones: ['a.com'] } }])
    expect(commits[0].writtenInNamespace).toEqual([])
  })

  it('stores secret fields sealed, apart from the settings file', async () => {
    const result = await settings.edit(user, 'obj', {
      obj: { provider: { type: 'linode', secretAccessKey: 'plain' } },
    } as unknown as SettingsData)

    expect(commits[0].written[0].spec).toEqual({ provider: { type: 'linode' } })
    const [[namespace, manifest]] = commits[0].writtenInNamespace
    expect(namespace).toBe('apl-secrets')
    expect(manifest.spec.encryptedData).toEqual({ provider_secretAccessKey: 'Ag-plain' })
    expect(result.obj).toEqual({ provider: { type: 'linode', secretAccessKey: 'plain' } })
  })

  it('leaves unchanged ciphertext alone and keeps the other stored secrets', async () => {
    const stored = sealedSecretManifest(
      undefined,
      {
        kind: 'SealedSecret',
        metadata: { name: 'obj-secrets' },
        spec: { encryptedData: { provider_secretAccessKey: 'Ag-old', other: 'Ag-other' } },
      },
      'apl-secrets',
    )
    fileStore.set(secretsPath, stored)

    await settings.edit(user, 'obj', { obj: { provider: { secretAccessKey: 'Ag-old' } } } as SettingsData)
    expect(encryptAndMergeSecrets).toHaveBeenLastCalledWith('obj-secrets', 'apl-secrets', {}, {})
    expect(commits[0].writtenInNamespace).toEqual([])

    await settings.edit(user, 'obj', { obj: { provider: { secretAccessKey: 'new' } } } as SettingsData)
    const [[, manifest]] = commits[1].writtenInNamespace
    expect(manifest.spec.encryptedData).toEqual({ other: 'Ag-other', provider_secretAccessKey: 'Ag-new' })
  })

  it('stores the otomi node selector as an object and ignores git config', async () => {
    await settings.edit(user, 'otomi', {
      otomi: { nodeSelector: [{ name: 'pool', value: 'apl' }], git: { repoUrl: 'x', password: 'y' } },
    } as unknown as SettingsData)

    expect(commits[0].written[0].spec).toEqual({ nodeSelector: { pool: 'apl' } })
  })

  it('rejects an unknown setting without committing', async () => {
    await expect(settings.edit(user, 'nope', {} as SettingsData)).rejects.toThrow(NotExistError)
    expect(commits).toHaveLength(0)
  })
})
