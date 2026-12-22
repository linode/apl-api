import { getAppList, getAppSchema } from 'src/app'
import { BadRequestError, NotExistError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { buildPlatformObject } from 'src/otomi-models'
import { getKubernetesVersion } from 'src/k8s-operations'
import { Apps } from './apps'
import { fakeValues } from './fake-values'

jest.mock('src/app', () => ({ getAppSchema: jest.fn(), getAppList: jest.fn() }))
jest.mock('src/k8s-operations', () => ({ getKubernetesVersion: jest.fn() }))

const user = 'editor@test'

describe('Apps', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let apps: Apps

  beforeEach(() => {
    jest
      .mocked(getAppSchema)
      .mockImplementation((id) => ({ properties: id === 'loki' ? { enabled: { type: 'boolean' } } : {} }) as never)
    fileStore = new FileStore()
    fileStore.setPlatformResource(buildPlatformObject('AplApp', 'loki', { enabled: false, retention: '1d' }))
    fileStore.setPlatformResource(buildPlatformObject('AplApp', 'istio', { replicas: 1 }))
    jest.mocked(getAppList).mockReturnValue(['loki', 'istio'])
    jest.mocked(getKubernetesVersion).mockResolvedValue('1.33.0')
    const fake = fakeValues(fileStore, { core: { adminApps: [{ name: 'istio' }], teamApps: [{ name: 'loki' }] } })
    commits = fake.commits
    apps = new Apps(fake.values)
  })

  it('replaces the app values, keeping raw values apart', async () => {
    const app = await apps.edit(user, 'loki', {
      id: 'loki',
      values: { enabled: true, retention: '7d', _rawValues: { a: 1 } },
    })

    expect(app.values).toEqual({ enabled: true, retention: '7d', _rawValues: { a: 1 } })
    expect(commits[0].written).toEqual([buildPlatformObject('AplApp', 'loki', app.values!)])
  })

  it('stores no enabled flag for an app that cannot be toggled', async () => {
    const app = await apps.edit(user, 'istio', { id: 'istio', values: { enabled: true, replicas: 2 } })

    expect(app.values).toEqual({ replicas: 2 })
  })

  it('toggles only the apps that can be toggled', async () => {
    await apps.toggle(user, ['loki', 'istio'], true)

    expect(commits[0].written).toEqual([buildPlatformObject('AplApp', 'loki', { enabled: true, retention: '1d' })])
  })

  it('rejects a toggle when no app can be toggled', async () => {
    await expect(apps.toggle(user, ['istio'], true)).rejects.toThrow(BadRequestError)
  })

  it('rejects an unknown app', async () => {
    await expect(apps.edit(user, 'nope', { id: 'nope', values: {} })).rejects.toThrow(NotExistError)
    await expect(apps.toggle(user, ['nope'], true)).rejects.toThrow(NotExistError)
  })

  it('lists the apps, and only per-team or shared apps for a team', async () => {
    expect(await apps.list()).toEqual([
      { id: 'loki', enabled: false },
      { id: 'istio', enabled: true },
    ])
    expect(await apps.listForTeam('admin')).toHaveLength(2)
    expect(await apps.listForTeam('demo')).toEqual([{ id: 'loki', enabled: false }])
  })

  it('hides knative when the Kubernetes version does not support it', async () => {
    fileStore.setPlatformResource(buildPlatformObject('AplApp', 'knative', { enabled: true }))
    jest.mocked(getAppList).mockReturnValue(['knative', 'loki'])
    jest.mocked(getKubernetesVersion).mockResolvedValue('1.20.0')

    expect((await apps.list()).map((app) => app.id)).toEqual(['loki'])
    expect(await apps.get('admin', 'knative')).toMatchObject({ managed: true })
  })

  it('hides and marks as managed the apps a pre-installed platform manages', async () => {
    fileStore.setPlatformResource(buildPlatformObject('AplCapabilitySet', 'otomi', { isPreInstalled: true }))
    fileStore.setPlatformResource(buildPlatformObject('AplApp', 'external-dns', { enabled: true }))
    jest.mocked(getAppList).mockReturnValue(['external-dns', 'loki'])

    expect((await apps.list()).map((app) => app.id)).toEqual(['loki'])
    expect(await apps.get('admin', 'external-dns')).toMatchObject({ managed: true })
    expect(await apps.get('admin', 'loki')).not.toHaveProperty('managed')
  })
})
