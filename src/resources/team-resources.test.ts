import { AlreadyExists, NotExistError, ValidationError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { AplKind, AplNetpolRequest, AplNetpolResponse, AplTeamObject } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { netpolRules } from './netpols'
import { TeamResources } from './team-resources'

const user = 'editor@test'

function netpol(name: string, spec: Record<string, any>): AplTeamObject {
  return { kind: 'AplTeamNetworkControl', metadata: { name, labels: { 'apl.io/teamId': 'demo' } }, spec, status: {} }
}

/** Reads from a FileStore and records what each commitAndPush would write, without git. */
function fakeValues(fileStore: FileStore) {
  const commits: { editor: string; written: AplTeamObject[]; deleted: string[][] }[] = []
  const hooks = { worktreeCreated: () => {} }
  const values = {
    getTeamResource: (kind, teamId, name) => fileStore.getTeamResource(kind, teamId, name),
    getTeamResources: (kind, teamId) => Array.from(fileStore.getTeamResourcesByKindAndTeamId(kind, teamId).values()),
    getAllTeamResources: (kind) => Array.from(fileStore.getAllTeamResourcesByKind(kind).values()),
    commitAndPush: async (editor, write) => {
      const commit = { editor, written: [] as AplTeamObject[], deleted: [] as string[][] }
      const worktree = {
        write: async (resource: AplTeamObject) => void commit.written.push(resource),
        delete: async (kind: AplKind, teamId: string, name: string) => void commit.deleted.push([kind, teamId, name]),
      }
      hooks.worktreeCreated()
      const result = await write(worktree)
      commits.push(commit)
      return result
    },
  } as ValuesRepository
  return { values, commits, hooks }
}

describe('TeamResources', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let hooks: ReturnType<typeof fakeValues>['hooks']
  let netpols: TeamResources<AplNetpolRequest, AplNetpolResponse>

  beforeEach(() => {
    fileStore = new FileStore()
    fileStore.setTeamResource(netpol('existing', { ruleType: { type: 'ingress', ingress: { mode: 'AllowAll' } } }))
    const fake = fakeValues(fileStore)
    ;({ commits, hooks } = fake)
    netpols = new TeamResources(fake.values, 'AplTeamNetworkControl', 'Network policy', netpolRules)
  })

  it('lists the resources of one team and of all teams', () => {
    fileStore.setTeamResource({ ...netpol('other', {}), metadata: { name: 'other', labels: { 'apl.io/teamId': 'x' } } })

    expect(netpols.listForTeam('demo').map((n) => n.metadata.name)).toEqual(['existing'])
    expect(netpols.listAll()).toHaveLength(2)
  })

  it('throws NotExistError for an unknown resource', () => {
    expect(() => netpols.get('demo', 'missing')).toThrow(NotExistError)
  })

  it('creates a resource as one commit by the user', async () => {
    const created = await netpols.create(
      user,
      'demo',
      netpol('new', { ruleType: { type: 'egress' } }) as AplNetpolRequest,
    )

    expect(created.metadata.labels['apl.io/teamId']).toBe('demo')
    expect(commits).toEqual([{ editor: 'editor@test', written: [created], deleted: [] }])
  })

  it('stores its own kind, whatever kind the request has', async () => {
    const created = await netpols.create(user, 'demo', {
      ...netpol('new', {}),
      kind: 'AplTeamWorkload',
    } as unknown as AplNetpolRequest)

    expect(created.kind).toBe('AplTeamNetworkControl')
  })

  it('rejects a short or taken name without committing', async () => {
    await expect(netpols.create(user, 'demo', netpol('a', {}) as AplNetpolRequest)).rejects.toThrow(ValidationError)
    await expect(netpols.create(user, 'demo', netpol('existing', {}) as AplNetpolRequest)).rejects.toThrow(
      AlreadyExists,
    )
    expect(commits).toHaveLength(0)
  })

  it('accepts a short name when the resource has no rules', async () => {
    const anyName = new TeamResources(fakeValues(fileStore).values, 'AplTeamWorkload', 'Workload')

    await expect(anyName.create(user, 'demo', netpol('x', {}) as AplNetpolRequest)).resolves.toBeDefined()
  })

  it('runs the change rule on a put and a patch without committing when it rejects', async () => {
    const fake = fakeValues(fileStore)
    const frozen = new TeamResources(fake.values, 'AplTeamNetworkControl', 'Network policy', {
      checkChange: (name) => {
        throw new ValidationError(`${name} is frozen`)
      },
    })

    await expect(frozen.replace(user, 'demo', 'existing', netpol('existing', {}) as AplNetpolRequest)).rejects.toThrow(
      'existing is frozen',
    )
    await expect(frozen.patch(user, 'demo', 'existing', {})).rejects.toThrow('existing is frozen')
    expect(fake.commits).toHaveLength(0)
  })

  it('checks the name against Root after the worktree exists', async () => {
    hooks.worktreeCreated = () => fileStore.setTeamResource(netpol('racing', {}))

    await expect(netpols.create(user, 'demo', netpol('racing', {}) as AplNetpolRequest)).rejects.toThrow(AlreadyExists)
    expect(commits).toHaveLength(0)
  })

  it('replaces top-level spec fields on a put and merges deeply on a patch', async () => {
    const ingress = { mode: 'AllowOnly', toLabelName: 'app', toLabelValue: 'web' }
    fileStore.setTeamResource(netpol('both', { ruleType: { type: 'ingress', ingress } }))
    const change = { spec: { ruleType: { ingress: { mode: 'AllowAll' as const } } } }

    const replaced = await netpols.replace(user, 'demo', 'both', change as AplNetpolRequest)
    const patched = await netpols.patch(user, 'demo', 'both', change)

    expect(replaced.spec).toEqual({ ruleType: { ingress: { mode: 'AllowAll' } } })
    expect(patched.spec).toEqual({ ruleType: { type: 'ingress', ingress: { ...ingress, mode: 'AllowAll' } } })
  })

  it('deletes the resource', async () => {
    await netpols.delete(user, 'demo', 'existing')

    expect(commits[0].deleted).toEqual([['AplTeamNetworkControl', 'demo', 'existing']])
  })
})
