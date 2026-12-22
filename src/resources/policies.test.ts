import { FileStore } from 'src/fileStore/file-store'
import { toTeamObject } from 'src/otomi-models'
import { fakeValues } from './fake-values'
import { Policies } from './policies'

const user = 'editor@test'
const policy = (teamId: string, name: string, action: string) =>
  toTeamObject(teamId, { kind: 'AplTeamPolicy', metadata: { name }, spec: { action } } as never)

describe('Policies', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let policies: Policies

  beforeEach(() => {
    fileStore = new FileStore()
    fileStore.setTeamResource(
      toTeamObject('demo', { kind: 'AplTeamSettingSet', metadata: { name: 'settings' }, spec: {} } as never),
    )
    fileStore.setTeamResource(
      toTeamObject('empty', { kind: 'AplTeamSettingSet', metadata: { name: 'settings' }, spec: {} } as never),
    )
    fileStore.setTeamResource(policy('demo', 'disallow-selinux', 'Enforce'))
    const fake = fakeValues(fileStore)
    commits = fake.commits
    policies = new Policies(fake.values)
  })

  it('returns the specs of a team by policy name, and of every team', () => {
    expect(policies.specsForTeam('demo')).toEqual({ 'disallow-selinux': { action: 'Enforce' } })
    expect(policies.specsPerTeam()).toEqual({ demo: { 'disallow-selinux': { action: 'Enforce' } }, empty: {} })
  })

  it('replaces a spec and returns only the spec', async () => {
    const spec = await policies.replaceSpec(user, 'demo', 'disallow-selinux', { action: 'Audit' } as never)

    expect(spec).toEqual({ action: 'Audit' })
    expect(commits[0].written[0].spec).toEqual({ action: 'Audit' })
  })
})
