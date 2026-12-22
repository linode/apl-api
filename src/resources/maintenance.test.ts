import { FileStore } from 'src/fileStore/file-store'
import { buildPlatformObject } from 'src/otomi-models'
import { fakeValues } from './fake-values'
import { Maintenance } from './maintenance'

const mockGiteaClient = {
  isHealthy: jest.fn(),
  listUsers: jest.fn(),
  listUserRepos: jest.fn(),
  deleteUser: jest.fn(),
}
const mockCreateGiteaAdminClient = jest.fn(() => mockGiteaClient)
jest.mock('src/utils/giteaUtils', () => ({
  ...jest.requireActual('src/utils/giteaUtils'),
  createGiteaAdminClient: (...args: any[]) => mockCreateGiteaAdminClient(...(args as [])),
}))
const mockHarborClient = {
  isHealthy: jest.fn(),
  listUsers: jest.fn(),
  deleteUser: jest.fn(),
}
const mockCreateHarborAdminClient = jest.fn(() => mockHarborClient)
jest.mock('src/utils/harborUtils', () => ({
  ...jest.requireActual('src/utils/harborUtils'),
  createHarborAdminClient: (...args: any[]) => mockCreateHarborAdminClient(...(args as [])),
}))
jest.mock('src/k8s-operations', () => ({
  getSecretValues: jest.fn().mockResolvedValue({ adminPassword: 'test-admin-password' }),
}))

/** Gitea and Harbor are enabled unless the test's app values say otherwise. */
function maintenanceWith(appValues: Record<string, Record<string, unknown>>): Maintenance {
  const fileStore = new FileStore()
  for (const id of ['gitea', 'harbor'])
    fileStore.setPlatformResource(buildPlatformObject('AplApp', id, { enabled: true, ...appValues[id] }))
  const { values } = fakeValues(fileStore)
  return new Maintenance(values)
}

beforeAll(() => {
  jest.spyOn(console, 'info').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('maintenance user cleanup', () => {
  describe('deleteGiteaUsers', () => {
    const appValues: Record<string, Record<string, unknown>> = {}
    const maintenance = () => maintenanceWith(appValues)

    beforeEach(() => {
      mockGiteaClient.listUsers.mockResolvedValue([
        { username: 'admin', email: 'admin@example.com' },
        { username: 'otomi-admin', email: 'otomi-admin@example.com' },
        { username: 'alice', email: 'alice@example.com' },
        { username: 'bob', email: 'bob@example.com' },
      ])
      mockGiteaClient.listUserRepos.mockImplementation(async (username: string) =>
        username === 'alice' ? ['alice/notes'] : [],
      )
      mockGiteaClient.deleteUser.mockResolvedValue(undefined)
      mockGiteaClient.isHealthy.mockResolvedValue(true)
    })

    afterEach(() => {
      Object.keys(appValues).forEach((id) => delete appValues[id])
      jest.restoreAllMocks()
      mockGiteaClient.listUsers.mockReset()
      mockGiteaClient.listUserRepos.mockReset()
      mockGiteaClient.deleteUser.mockReset()
      mockGiteaClient.isHealthy.mockReset()
      mockCreateGiteaAdminClient.mockClear()
    })

    it('deletes every user except admin and otomi-admin and reports their personal repos', async () => {
      const response = await maintenance().deleteGiteaUsers()

      expect(response).toEqual({
        dryRun: false,
        results: [
          { username: 'alice', email: 'alice@example.com', repos: ['alice/notes'], status: 'deleted' },
          { username: 'bob', email: 'bob@example.com', repos: [], status: 'deleted' },
        ],
      })
      expect(mockGiteaClient.deleteUser.mock.calls).toEqual([['alice'], ['bob']])
      expect(mockCreateGiteaAdminClient).toHaveBeenCalledWith('otomi-admin', 'test-admin-password')
    })

    it('never deletes the built-in accounts, regardless of case', async () => {
      mockGiteaClient.listUsers.mockResolvedValue([
        { username: 'Admin', email: 'a@example.com' },
        { username: 'OTOMI-ADMIN', email: 'b@example.com' },
      ])

      const { results } = await maintenance().deleteGiteaUsers()

      expect(results).toEqual([])
      expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
    })

    it('never deletes the organization service accounts created by the Gitea operator', async () => {
      mockGiteaClient.listUsers.mockResolvedValue([
        { username: 'organization-team-demo', email: 'team-demo@mail.com' },
        { username: 'organization-otomi', email: 'otomi@mail.com' },
        { username: 'alice', email: 'alice@example.com' },
      ])

      const { results } = await maintenance().deleteGiteaUsers()

      expect(results.map((result) => result.username)).toEqual(['alice'])
      expect(mockGiteaClient.deleteUser.mock.calls).toEqual([['alice']])
    })

    it('never deletes the account it authenticates with when a custom admin username is configured', async () => {
      appValues.gitea = { adminUsername: 'custom-admin' }
      mockGiteaClient.listUsers.mockResolvedValue([{ username: 'custom-admin', email: 'c@example.com' }])

      const { results } = await maintenance().deleteGiteaUsers()

      expect(results).toEqual([])
      expect(mockCreateGiteaAdminClient).toHaveBeenCalledWith('custom-admin', 'test-admin-password')
    })

    it('lists users and their personal repos without deleting anything on a dry run', async () => {
      const response = await maintenance().deleteGiteaUsers(true)

      expect(response).toEqual({
        dryRun: true,
        results: [
          { username: 'alice', email: 'alice@example.com', repos: ['alice/notes'], status: 'dry-run' },
          { username: 'bob', email: 'bob@example.com', repos: [], status: 'dry-run' },
        ],
      })
      expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
    })

    it('reports a failing user with its error and continues with the rest', async () => {
      mockGiteaClient.deleteUser.mockRejectedValueOnce(new Error('gitea down'))

      const { results } = await maintenance().deleteGiteaUsers()

      expect(results).toEqual([
        { username: 'alice', email: 'alice@example.com', status: 'failed', error: 'gitea down' },
        { username: 'bob', email: 'bob@example.com', repos: [], status: 'deleted' },
      ])
    })

    it('fails instead of reporting an empty result when Gitea users cannot be listed', async () => {
      mockGiteaClient.listUsers.mockRejectedValue(new Error('gitea unreachable'))

      await expect(maintenance().deleteGiteaUsers()).rejects.toThrow('gitea unreachable')
    })

    it('returns 400 and does nothing when Gitea is disabled', async () => {
      appValues.gitea = { enabled: false }

      await expect(maintenance().deleteGiteaUsers()).rejects.toMatchObject({ code: 400 })
      expect(mockCreateGiteaAdminClient).not.toHaveBeenCalled()
      expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
    })

    it('returns 503 and does nothing when Gitea is not healthy', async () => {
      mockGiteaClient.isHealthy.mockResolvedValue(false)

      await expect(maintenance().deleteGiteaUsers()).rejects.toMatchObject({ code: 503 })
      expect(mockGiteaClient.listUsers).not.toHaveBeenCalled()
      expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
    })
  })

  describe('deleteHarborUsers', () => {
    const appValues: Record<string, Record<string, unknown>> = {}
    const maintenance = () => maintenanceWith(appValues)

    beforeEach(() => {
      mockHarborClient.listUsers.mockResolvedValue([
        { userId: 1, username: 'admin', email: 'admin@example.com' },
        { userId: 3, username: 'alice', email: 'alice@example.com' },
        { userId: 4, username: 'bob', email: 'bob@example.com' },
      ])
      mockHarborClient.deleteUser.mockResolvedValue(undefined)
      mockHarborClient.isHealthy.mockResolvedValue(true)
    })

    afterEach(() => {
      Object.keys(appValues).forEach((id) => delete appValues[id])
      jest.restoreAllMocks()
      mockHarborClient.listUsers.mockReset()
      mockHarborClient.deleteUser.mockReset()
      mockHarborClient.isHealthy.mockReset()
      mockCreateHarborAdminClient.mockClear()
    })

    it('deletes every user except admin, logs each one and reports the result per user', async () => {
      const info = jest.spyOn(console, 'info').mockImplementation(() => undefined)

      const response = await maintenance().deleteHarborUsers()

      expect(response).toEqual({
        dryRun: false,
        results: [
          { username: 'alice', email: 'alice@example.com', status: 'deleted' },
          { username: 'bob', email: 'bob@example.com', status: 'deleted' },
        ],
      })
      expect(mockHarborClient.deleteUser.mock.calls).toEqual([[3], [4]])
      expect(mockCreateHarborAdminClient).toHaveBeenCalledWith('admin', 'test-admin-password')
      expect(info).toHaveBeenCalledWith('Deleted Harbor user alice')
      expect(info).toHaveBeenCalledWith('Deleted Harbor user bob')
    })

    it('never deletes the built-in admin, whether matched by id or by name', async () => {
      mockHarborClient.listUsers.mockResolvedValue([
        { userId: 1, username: 'renamed-admin', email: 'a@example.com' },
        { userId: 9, username: 'Admin', email: 'b@example.com' },
      ])

      const { results } = await maintenance().deleteHarborUsers()

      expect(results).toEqual([])
      expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
    })

    it('lists the username and email of each user without deleting anything on a dry run', async () => {
      const response = await maintenance().deleteHarborUsers(true)

      expect(response).toEqual({
        dryRun: true,
        results: [
          { username: 'alice', email: 'alice@example.com', status: 'dry-run' },
          { username: 'bob', email: 'bob@example.com', status: 'dry-run' },
        ],
      })
      expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
    })

    it('reports a failing user with its error and continues with the rest', async () => {
      mockHarborClient.deleteUser.mockRejectedValueOnce(new Error('harbor down'))

      const { results } = await maintenance().deleteHarborUsers()

      expect(results).toEqual([
        { username: 'alice', email: 'alice@example.com', status: 'failed', error: 'harbor down' },
        { username: 'bob', email: 'bob@example.com', status: 'deleted' },
      ])
    })

    it('fails instead of reporting an empty result when Harbor users cannot be listed', async () => {
      mockHarborClient.listUsers.mockRejectedValue(new Error('harbor unreachable'))

      await expect(maintenance().deleteHarborUsers()).rejects.toThrow('harbor unreachable')
    })

    it('returns 400 and does nothing when Harbor is disabled', async () => {
      appValues.harbor = { enabled: false }

      await expect(maintenance().deleteHarborUsers()).rejects.toMatchObject({ code: 400 })
      expect(mockCreateHarborAdminClient).not.toHaveBeenCalled()
      expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
    })

    it('returns 503 and does nothing when Harbor is not healthy', async () => {
      mockHarborClient.isHealthy.mockResolvedValue(false)

      await expect(maintenance().deleteHarborUsers()).rejects.toMatchObject({ code: 503 })
      expect(mockHarborClient.listUsers).not.toHaveBeenCalled()
      expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
    })
  })
})
