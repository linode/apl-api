import { AlreadyExists } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { AplTeamObject, AplWorkloadRequest } from 'src/otomi-models'
import { fakeValues } from './fake-values'
import { Workloads } from './workloads'

const user = 'editor@test'
const valuesPath = 'env/teams/demo/workloadValues/web.yaml'
const managedPath = 'env/teams/demo/workloadValues/web.managed.yaml'

const stored = (spec: Record<string, any>): AplTeamObject => ({
  kind: 'AplTeamWorkload',
  metadata: { name: 'web', labels: { 'apl.io/teamId': 'demo' } },
  spec,
  status: {},
})

const request = (spec: Record<string, any>) =>
  ({ kind: 'AplTeamWorkload', metadata: { name: 'web' }, spec }) as AplWorkloadRequest

describe('Workloads', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let workloads: Workloads

  beforeEach(() => {
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    workloads = new Workloads(fake.values)
  })

  function store(workload: AplTeamObject, helmValues: string) {
    fileStore.setTeamResource(workload)
    fileStore.set(valuesPath, helmValues)
  }

  it('creates the workload, its values and the managed marker in one commit', async () => {
    const created = await workloads.create(user, 'demo', request({ url: 'https://charts', values: 'replicas: 2' }))

    expect(created.spec).toEqual({ url: 'https://charts' })
    expect(commits).toHaveLength(1)
    expect(commits[0]).toMatchObject({
      written: [created],
      texts: { [valuesPath]: 'replicas: 2' },
      emptyFiles: [managedPath],
    })
  })

  it('writes empty values when the request has none', async () => {
    await workloads.create(user, 'demo', request({ url: 'https://charts' }))

    expect(commits[0].texts).toEqual({ [valuesPath]: '{}' })
  })

  it('rejects a taken name without committing', async () => {
    store(stored({ url: 'u' }), '{}')

    await expect(workloads.create(user, 'demo', request({ url: 'u' }))).rejects.toThrow(AlreadyExists)
    expect(commits).toHaveLength(0)
  })

  it('returns the workload with its values, without changing what Root holds', () => {
    store(stored({ url: 'u' }), 'replicas: 3')

    expect(workloads.get('demo', 'web').spec.values).toBe('replicas: 3')
    expect(fileStore.getTeamResource('AplTeamWorkload', 'demo', 'web')?.spec.values).toBeUndefined()
  })

  it('writes the values file on an edit only when the request has values', async () => {
    store(stored({ url: 'u' }), 'old: 1')

    const replaced = await workloads.replace(user, 'demo', 'web', request({ url: 'v', values: 'new: 2' }))
    await workloads.patch(user, 'demo', 'web', { spec: { url: 'w' } })

    expect(replaced.spec).toEqual({ url: 'v' })
    expect(commits[0].texts).toEqual({ [valuesPath]: 'new: 2' })
    expect(commits[1].texts).toEqual({})
  })

  it('deletes the workload, its values and the managed marker in one commit', async () => {
    await workloads.delete(user, 'demo', 'web')

    expect(commits[0]).toMatchObject({
      deleted: [['AplTeamWorkload', 'demo', 'web']],
      deletedFiles: [valuesPath, managedPath],
    })
  })
})
