import { FileStore } from 'src/fileStore/file-store'
import { toTeamObject } from 'src/otomi-models'
import { Dashboard } from './dashboard'
import { fakeValues } from './fake-values'

const workload = (teamId: string, name: string) =>
  toTeamObject(teamId, { kind: 'AplTeamWorkload', metadata: { name }, spec: {} } as never)

describe('Dashboard', () => {
  let dashboard: Dashboard

  beforeEach(() => {
    const fileStore = new FileStore()
    fileStore.setTeamResource(workload('demo', 'web'))
    fileStore.setTeamResource(workload('other', 'api'))
    fileStore.setTeamResource(workload('other', 'db'))
    dashboard = new Dashboard(fakeValues(fileStore).values)
  })

  it('counts the resources of a team', () => {
    expect(dashboard.counts('demo')).toContainEqual({ name: 'workloads', count: 1 })
    expect(dashboard.counts('demo')).toContainEqual({ name: 'services', count: 0 })
  })

  it('counts the resources of the platform without a team', () => {
    expect(dashboard.counts()).toContainEqual({ name: 'workloads', count: 3 })
  })
})
