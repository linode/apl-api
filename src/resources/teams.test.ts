import { listDexPasswords, updateDexPassword } from 'src/clients/dexClient'
import { AlreadyExists, NotExistError, ValidationError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { AplTeamObject, AplTeamSettingsRequest } from 'src/otomi-models'
import { fakeValues } from './fake-values'
import { Teams } from './teams'

jest.mock('src/clients/dexClient', () => ({
  listDexPasswords: jest.fn(),
  updateDexPassword: jest.fn(),
  withDexGroupLock: jest.requireActual('src/clients/dexClient').withDexGroupLock,
}))

const mockListDexPasswords = listDexPasswords as jest.Mock
const mockUpdateDexPassword = updateDexPassword as jest.Mock

const user = 'editor@test'

const request = (name: string, spec: Record<string, any> = {}) =>
  ({ kind: 'AplTeamSettingSet', metadata: { name, labels: { 'apl.io/teamId': name } }, spec }) as AplTeamSettingsRequest

/** Dex replaces groups after a delay, like the real API, so an unlocked read-modify-write would lose updates. */
function useInMemoryDex(records: { email: string; groups: string[] }[]) {
  const store = new Map(records.map((r) => [r.email, { ...r }]))
  mockListDexPasswords.mockImplementation(async () => [...store.values()].map((r) => ({ ...r })))
  mockUpdateDexPassword.mockImplementation(async ({ email, newGroups }) => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    store.get(email)!.groups = newGroups
  })
  return store
}

describe('Teams', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let teams: Teams

  beforeEach(() => {
    jest.clearAllMocks()
    mockListDexPasswords.mockResolvedValue([])
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    teams = new Teams(fake.values)
    for (const name of ['admin', 'blue', 'red'])
      fileStore.setTeamResource(
        request(name, { password: 'secret', alerts: { repeatInterval: '3h' } }) as AplTeamObject,
      )
  })

  it('lists teams without admin and without passwords', () => {
    const listed = teams.list()

    expect(listed.map((team) => team.metadata.name)).toEqual(['blue', 'red'])
    expect(listed[0].spec).toEqual({ alerts: { repeatInterval: '3h' } })
  })

  it('lists only team settings files, not other files named settings', () => {
    fileStore.set('env/teams/blue/workloadValues/settings.yaml', 'replicaCount: 1' as never)

    expect(teams.list().map((team) => team.metadata.name)).toEqual(['blue', 'red'])
  })

  it('gets a team without its password and leaves the stored team as is', () => {
    expect(teams.get('blue').spec).not.toHaveProperty('password')
    expect(fileStore.getTeamResource('AplTeamSettingSet', 'blue', 'settings')?.spec).toHaveProperty('password')
  })

  it.each([
    ['ab', 'Team name must be at least 3 characters long'],
    ['verylongteamname', 'Team name must not exceed 9 characters'],
  ])('rejects team name %s', async (name, message) => {
    await expect(teams.create(user, request(name))).rejects.toThrow(new ValidationError(message))
    expect(commits).toHaveLength(0)
  })

  it('creates a team settings file named after the team', async () => {
    const created = await teams.create(user, request('ninechars'))

    expect(created.metadata).toEqual({ name: 'ninechars', labels: { 'apl.io/teamId': 'ninechars' } })
    expect(commits[0]).toMatchObject({ editor: user, written: [created] })
  })

  it('rejects a taken team name without committing', async () => {
    await expect(teams.create(user, request('blue'))).rejects.toThrow(AlreadyExists)
    expect(commits).toHaveLength(0)
  })

  it('put replaces the given settings, patch merges them', async () => {
    const replaced = await teams.replace(user, 'blue', request('blue', { alerts: { groupInterval: '5m' } }))
    const patched = await teams.patch(user, 'red', { spec: { alerts: { groupInterval: '5m' } } })

    expect(replaced.spec.alerts).toEqual({ groupInterval: '5m' })
    expect(patched.spec.alerts).toEqual({ repeatInterval: '3h', groupInterval: '5m' })
  })

  it('returns writes without the password and keeps it in the stored team', async () => {
    const created = await teams.create(user, request('green', { password: 'secret' }))
    const replaced = await teams.replace(user, 'blue', request('blue', { alerts: { groupInterval: '5m' } }))
    const patched = await teams.patch(user, 'red', { spec: { alerts: { groupInterval: '5m' } } })

    for (const team of [created, replaced, patched]) expect(team.spec).not.toHaveProperty('password')
    expect(commits.map((commit) => commit.written[0].spec.password)).toEqual(['secret', 'secret', 'secret'])
  })

  it('throws NotExistError for a missing team', async () => {
    expect(() => teams.get('green')).toThrow(NotExistError)
    await expect(teams.replace(user, 'green', request('green'))).rejects.toThrow(NotExistError)
    await expect(teams.delete(user, 'green')).rejects.toThrow(NotExistError)
    expect(mockListDexPasswords).not.toHaveBeenCalled()
  })

  it('delete removes the team group from Dex users, then the team folder', async () => {
    const dex = useInMemoryDex([
      { email: 'a@example.com', groups: ['team-admin', 'team-blue', 'team-red'] },
      { email: 'b@example.com', groups: ['team-blue'] },
    ])

    await teams.delete(user, 'blue')

    expect(dex.get('a@example.com')!.groups).toEqual(['team-admin', 'team-red'])
    expect(dex.get('b@example.com')!.groups).toEqual([])
    expect(commits[0].deletedDirs).toEqual(['env/teams/blue'])
  })

  it('delete keeps the team when the Dex update fails', async () => {
    mockListDexPasswords.mockResolvedValue([{ email: 'a@example.com', groups: ['team-blue'] }])
    mockUpdateDexPassword.mockRejectedValueOnce(new Error('dex unavailable'))

    await expect(teams.delete(user, 'blue')).rejects.toThrow('dex unavailable')
    expect(commits).toHaveLength(0)
  })

  it("concurrent deletes do not restore each other's removed team groups", async () => {
    const dex = useInMemoryDex([{ email: 'a@example.com', groups: ['team-blue', 'team-red'] }])

    await Promise.all([teams.delete(user, 'blue'), teams.delete(user, 'red')])

    expect(dex.get('a@example.com')!.groups).toEqual([])
  })
})
