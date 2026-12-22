import { AlreadyExists, NotExistError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { AplCatalogRequest, toPlatformObject } from 'src/otomi-models'
import { fetchWorkloadCatalog } from 'src/utils/workloadUtils'
import { Catalogs } from './catalogs'
import { fakeValues } from './fake-values'

jest.mock('src/utils/workloadUtils', () => ({ fetchWorkloadCatalog: jest.fn() }))

const user = 'editor@test'
const spec = { name: 'charts', repositoryUrl: 'https://git.example/charts.git', branch: 'main', enabled: true }
const request = { kind: 'AplCatalog', metadata: { name: 'charts' }, spec } as AplCatalogRequest

describe('Catalogs', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let catalogs: Catalogs

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(fetchWorkloadCatalog).mockResolvedValue({ helmCharts: [], catalog: [{ name: 'redis' }] })
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    catalogs = new Catalogs(fake.values)
  })

  const store = (catalogSpec = spec) =>
    fileStore.setPlatformResource(toPlatformObject('AplCatalog', 'charts', catalogSpec))

  it('lists catalogs, filtered by enabled', () => {
    store({ ...spec, enabled: false })

    expect(catalogs.list()).toHaveLength(1)
    expect(catalogs.list(true)).toEqual([])
  })

  it('creates a catalog and warms its chart cache', async () => {
    const created = await catalogs.create(user, request)

    expect(commits[0].written).toEqual([created])
    expect(fetchWorkloadCatalog).toHaveBeenCalledWith(
      spec.repositoryUrl,
      expect.stringContaining('/charts/main'),
      'main',
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    )
  })

  it('rejects a catalog name that exists', async () => {
    store()

    await expect(catalogs.create(user, request)).rejects.toThrow(AlreadyExists)
    expect(commits).toEqual([])
  })

  it('patches only the given fields', async () => {
    store()

    const patched = await catalogs.patch(user, 'charts', { spec: { branch: 'dev' } })

    expect(patched.spec).toEqual({ ...spec, branch: 'dev' })
  })

  it('rejects editing a catalog that does not exist', async () => {
    await expect(catalogs.replace(user, 'charts', request)).rejects.toThrow(NotExistError)
  })

  it('deletes the catalog file', async () => {
    store()

    await catalogs.delete(user, 'charts')

    expect(commits[0].deletedFiles).toEqual(['env/catalogs/charts.yaml'])
  })

  it('returns an empty chart when the chart or the repository is missing', async () => {
    store()
    expect((await catalogs.chart('charts', 'nginx')).spec).toEqual([])

    jest.mocked(fetchWorkloadCatalog).mockRejectedValueOnce(new Error('clone failed'))
    expect((await catalogs.chart('charts', 'redis')).spec).toEqual([])
  })
})
