import bcrypt from 'bcryptjs'
import { mockDeep } from 'jest-mock-extended'
import {
  AplCodeRepoResponse,
  AplServiceRequest,
  AplTeamSettingsRequest,
  App,
  SessionUser,
  User,
} from 'src/otomi-models'
import OtomiStack from 'src/otomi-stack'
import { getAppList, loadSpec } from './app'
import { BadRequestError, GitConflictError, NotExistError, ValidationError } from './error'
import { FileStore as AppFileStore } from './fileStore/file-store'
import { pathExists, unlink } from 'fs-extra'
import { Git } from './git'
import { extractRepositoryRefs, getAuthenticatedGitClient } from './utils/codeRepoUtils'

jest.mock('./tty', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    createTty: jest.fn(),
    deleteTty: jest.fn(),
  })),
}))

jest.mock('src/middleware', () => ({
  ...jest.requireActual('src/middleware'),
  getSessionStack: jest.fn(),
}))

jest.mock('src/utils', () => {
  const originalModule = jest.requireActual('src/utils')

  return {
    __esModule: true,
    ...originalModule,
    getServiceUrl: jest.fn().mockResolvedValue({ subdomain: '', domain: 'test' }),
    getValuesSchema: jest.fn().mockResolvedValue({}),
  }
})

jest.mock('src/utils/userUtils', () => {
  const originalModule = jest.requireActual('src/utils/userUtils')

  return {
    __esModule: true,
    ...originalModule,
    getKeycloakUsers: jest.fn().mockResolvedValue([]),
  }
})

const mockListUserSecretsFromK8s = jest.fn().mockResolvedValue([])
const mockGetUserSecretFromK8s = jest.fn().mockResolvedValue(undefined)
const mockReadUserSecretsFromK8s = jest.fn().mockResolvedValue([])
const mockGiteaClient = {
  isHealthy: jest.fn(),
  listUsers: jest.fn(),
  listUserRepos: jest.fn(),
  deleteUser: jest.fn(),
}
const mockCreateGiteaAdminClient = jest.fn(() => mockGiteaClient)
jest.mock('./utils/giteaUtils', () => ({
  ...jest.requireActual('./utils/giteaUtils'),
  createGiteaAdminClient: (...args: any[]) => mockCreateGiteaAdminClient(...(args as [])),
}))
const mockHarborClient = {
  isHealthy: jest.fn(),
  listUsers: jest.fn(),
  deleteUser: jest.fn(),
}
const mockCreateHarborAdminClient = jest.fn(() => mockHarborClient)
jest.mock('./utils/harborUtils', () => ({
  ...jest.requireActual('./utils/harborUtils'),
  createHarborAdminClient: (...args: any[]) => mockCreateHarborAdminClient(...(args as [])),
}))

jest.mock('./k8s-operations', () => {
  const originalModule = jest.requireActual('./k8s-operations')
  return {
    __esModule: true,
    ...originalModule,
    listUserSecretsFromK8s: (...args: any[]) => mockListUserSecretsFromK8s(...args),
    getUserSecretFromK8s: (...args: any[]) => mockGetUserSecretFromK8s(...args),
    readUserSecretsFromK8s: (...args: any[]) => mockReadUserSecretsFromK8s(...args),
    getSecretValues: jest.fn().mockResolvedValue({ adminPassword: 'test-admin-password' }),
    getKubernetesVersion: jest.fn().mockResolvedValue('1.33.0'),
  }
})

const mockCreateDexPassword = jest.fn().mockResolvedValue(undefined)
const mockUpdateDexPassword = jest.fn().mockResolvedValue(undefined)
const mockDeleteDexPassword = jest.fn().mockResolvedValue(undefined)
const mockListDexPasswords = jest.fn().mockResolvedValue([])
const mockListUserIdentitiesByUserId = jest.fn().mockResolvedValue([])
const mockDeleteDexUserIdentity = jest.fn().mockResolvedValue(undefined)
const mockTerminateSessionsByUser = jest.fn().mockResolvedValue(0)
const mockVerifyDexPassword = jest.fn().mockResolvedValue(true)
jest.mock('./clients/dexClient', () => ({
  __esModule: true,
  createDexPassword: (...args: any[]) => mockCreateDexPassword(...args),
  updateDexPassword: (...args: any[]) => mockUpdateDexPassword(...args),
  deleteDexPassword: (...args: any[]) => mockDeleteDexPassword(...args),
  listDexPasswords: (...args: any[]) => mockListDexPasswords(...args),
  listUserIdentitiesByUserId: (...args: any[]) => mockListUserIdentitiesByUserId(...args),
  deleteDexUserIdentity: (...args: any[]) => mockDeleteDexUserIdentity(...args),
  terminateSessionsByUser: (...args: any[]) => mockTerminateSessionsByUser(...args),
  verifyDexPassword: (...args: any[]) => mockVerifyDexPassword(...args),
  decodeDexUserId: jest.requireActual('./clients/dexClient').decodeDexUserId,
  withDexGroupLock: jest.requireActual('./clients/dexClient').withDexGroupLock,
  DEX_NO_GROUPS_SENTINEL: '__no_groups__',
  DexProvisionError: class DexProvisionError extends Error {},
}))

jest.mock('./utils/sealedSecretUtils', () => {
  const originalModule = jest.requireActual('./utils/sealedSecretUtils')
  return {
    __esModule: true,
    ...originalModule,
    createPlatformSealedSecretManifest: jest.fn().mockResolvedValue('mock-sealed-secret-yaml'),
    createUserSealedSecret: jest.fn().mockResolvedValue('mock-user-sealed-secret-yaml'),
  }
})

jest.mock('./utils/codeRepoUtils', () => ({
  ...jest.requireActual('./utils/codeRepoUtils'),
  getAuthenticatedGitClient: jest.fn(),
  extractRepositoryRefs: jest.fn(),
}))

jest.mock('fs-extra', () => ({
  ...jest.requireActual('fs-extra'),
  pathExists: jest.fn().mockResolvedValue(false),
  unlink: jest.fn().mockResolvedValue(undefined),
}))

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})

  await loadSpec()
})

// Track users created in tests for K8s mock
const testK8sUsers: any[] = []

beforeEach(() => {
  testK8sUsers.length = 0
  mockListUserSecretsFromK8s.mockResolvedValue([])
  mockGetUserSecretFromK8s.mockResolvedValue(undefined)
})

// Helper functions for FileStore-based tests
function createTestUser(otomiStack: OtomiStack, user: User): void {
  const k8sUser = {
    id: user.id,
    email: user.email,
    firstName: user.firstName || '',
    lastName: user.lastName || '',
    initialPassword: user.initialPassword || '',
    isPlatformAdmin: user.isPlatformAdmin || false,
    isTeamAdmin: user.isTeamAdmin || false,
    teams: user.teams || [],
  }
  testK8sUsers.push(k8sUser)
  mockListUserSecretsFromK8s.mockResolvedValue([...testK8sUsers])
  mockGetUserSecretFromK8s.mockImplementation((id: string) => {
    const found = testK8sUsers.find((u) => u.id === id)
    return Promise.resolve(found || undefined)
  })
}

function createTestTeam(otomiStack: OtomiStack, teamId: string, spec: any = {}): void {
  const teamSettings: AplTeamSettingsRequest = {
    kind: 'AplTeamSettingSet',
    metadata: {
      name: teamId,
      labels: {
        'apl.io/teamId': teamId,
      },
    },
    spec,
  }
  otomiStack.fileStore.setTeamResource(teamSettings)
}

function createTestService(otomiStack: OtomiStack, teamId: string, name: string, spec: any): void {
  const service: AplServiceRequest & { metadata: { labels: { 'apl.io/teamId': string } } } = {
    kind: 'AplTeamService',
    metadata: {
      name,
      labels: {
        'apl.io/teamId': teamId,
      },
    },
    spec,
  }
  otomiStack.fileStore.setTeamResource(service)
}

describe('Dex app', () => {
  it('is listed and available to platform administrators but not teams', async () => {
    const stack = new OtomiStack()
    await stack.init()
    stack.fileStore = new AppFileStore()
    stack.fileStore.set('env/apps/dex.yaml', {
      kind: 'AplApp',
      metadata: { name: 'dex' },
      spec: { enabled: false, replicas: 2 },
    })
    jest.spyOn(stack, 'getAppList').mockResolvedValue(['dex'])
    jest.spyOn(stack, 'filterExcludedApp').mockImplementation(async (apps) => apps)

    expect(getAppList()).toContain('dex')
    expect(stack.getApp('dex')).toEqual({ id: 'dex', values: { enabled: false, replicas: 2 } })
    expect(await stack.getApps()).toEqual([{ id: 'dex', enabled: false }])
    expect(await stack.getTeamApps('admin')).toEqual([{ id: 'dex', enabled: false }])
    expect(await stack.getTeamApps('example')).toEqual([])
    expect(stack.getCore().appsInfo['dex'].title).toBe('Dex')
  })
})

describe('Data validation', () => {
  let otomiStack: OtomiStack
  const teamId = 'team-1'
  let mockGit: jest.Mocked<Git>

  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()

    // Initialize FileStore
    const { FileStore } = require('./fileStore/file-store')
    otomiStack.fileStore = new FileStore()

    // Mock Git operations
    mockGit = mockDeep<Git>()
    otomiStack.git = mockGit

    // Pre-populate FileStore with test services for duplicate URL tests
    createTestService(otomiStack, teamId, 'svc1', { domain: 'b.a.com' })
    createTestService(otomiStack, teamId, 'svc2', { domain: 'b.a.com', paths: ['/test/'] })

    jest.spyOn(otomiStack, 'doDeleteDeployment').mockResolvedValue()
    jest.spyOn(otomiStack, 'doDeployment').mockResolvedValue()
  })

  test('should throw ValidationError when team name is under 3 characters', async () => {
    const teamData: AplTeamSettingsRequest = {
      kind: 'AplTeamSettingSet',
      metadata: {
        name: 'ab',
        labels: {
          'apl.io/teamId': 'ab',
        },
      },
      spec: {},
    }

    await expect(otomiStack.createAplTeam(teamData)).rejects.toThrow(
      new ValidationError('Team name must be at least 3 characters long'),
    )
  })

  test('should throw ValidationError when team name exceeds 9 characters', async () => {
    const teamData: AplTeamSettingsRequest = {
      kind: 'AplTeamSettingSet',
      metadata: {
        name: 'verylongteamname',
        labels: {
          'apl.io/teamId': 'verylongteamname',
        },
      },
      spec: {},
    }

    await expect(otomiStack.createAplTeam(teamData)).rejects.toThrow(
      new ValidationError('Team name must not exceed 9 characters'),
    )
  })

  test('should not throw ValidationError when team name is exactly 9 characters', async () => {
    const teamData: AplTeamSettingsRequest = {
      kind: 'AplTeamSettingSet',
      metadata: {
        name: 'ninechars',
        labels: {
          'apl.io/teamId': 'ninechars',
        },
      },
      spec: {},
    }

    await expect(otomiStack.createAplTeam(teamData)).resolves.not.toThrow()

    // Verify team was created in FileStore
    const teamSettings = otomiStack.fileStore.getTeamResource('AplTeamSettingSet', 'ninechars', 'settings')
    expect(teamSettings).toBeDefined()
    expect(teamSettings?.metadata.name).toBe('ninechars')
  })

  test('should not throw ValidationError when team name is less than 9 characters', async () => {
    const teamData: AplTeamSettingsRequest = {
      kind: 'AplTeamSettingSet',
      metadata: {
        name: 'short',
        labels: {
          'apl.io/teamId': 'short',
        },
      },
      spec: {},
    }

    await expect(otomiStack.createAplTeam(teamData)).resolves.not.toThrow()

    // Verify team was created in FileStore
    const teamSettings = otomiStack.fileStore.getTeamResource('AplTeamSettingSet', 'short', 'settings')
    expect(teamSettings).toBeDefined()
    expect(teamSettings?.metadata.name).toBe('short')
  })

  describe('Reserved service names', () => {
    const buildService = (name: string): AplServiceRequest => ({
      kind: 'AplTeamService',
      metadata: { name, labels: { 'apl.io/teamId': teamId } },
      spec: {},
    })

    it('rejects a reserved name on create', async () => {
      await expect(otomiStack.createAplService(teamId, buildService('grafana'))).rejects.toMatchObject({
        code: 422,
      })
    })

    it('rejects a reserved name case-insensitively and trims whitespace', async () => {
      await expect(otomiStack.createAplService(teamId, buildService(' Grafana '))).rejects.toMatchObject({
        code: 422,
      })
    })

    it('allows a non-reserved name on create', async () => {
      await expect(otomiStack.createAplService(teamId, buildService('my-service'))).resolves.not.toThrow()
    })

    it('rejects a reserved name on update', async () => {
      createTestService(otomiStack, teamId, 'alertmanager', { domain: 'alertmanager.example.com' })

      await expect(otomiStack.editAplService(teamId, 'alertmanager', { spec: { port: 8080 } })).rejects.toMatchObject({
        code: 422,
      })
    })
  })
})

describe('Work with values', () => {
  let otomiStack: OtomiStack
  beforeEach(async () => {
    otomiStack = new OtomiStack()

    await otomiStack.init()
    otomiStack.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
    jest.spyOn(otomiStack, 'doDeleteDeployment').mockResolvedValue()
    jest.spyOn(otomiStack, 'doDeployment').mockResolvedValue()
  })

  test('can load from configuration to database and back', async () => {
    await expect(otomiStack.loadValues()).resolves.not.toThrow()
  })
})

describe('Settings info', () => {
  test('includes the OIDC authentication layer', async () => {
    const otomiStack = new OtomiStack()
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue({
      otomi: { version: 'latest', oidc: { authenticationLayer: 'dex' } },
    })

    await expect(otomiStack.getSettingsInfo()).resolves.toMatchObject({
      otomi: { oidc: { authenticationLayer: 'dex' } },
    })
  })
})

describe('Workload values', () => {
  let otomiStack: OtomiStack
  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()
    otomiStack.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
    jest.spyOn(otomiStack, 'doDeleteDeployment').mockResolvedValue()
    jest.spyOn(otomiStack, 'doDeployment').mockResolvedValue()
  })

  test('returns filtered apps if App array is submitted isPreinstalled flag is true', async () => {
    const apps: App[] = [{ id: 'external-dns' }, { id: 'cnpg' }, { id: 'loki' }]
    jest.spyOn(otomiStack, 'getSettingsInfo').mockResolvedValue({ otomi: { isPreInstalled: true } })
    const filteredApps = await otomiStack.filterExcludedApp(apps)
    expect(filteredApps).toEqual([{ id: 'cnpg' }, { id: 'loki' }])
  })

  test('returns app with managed = true if single App is in excludedList and isPreinstalled flag is true', async () => {
    const app: App = { id: 'external-dns' }
    jest.spyOn(otomiStack, 'getSettingsInfo').mockResolvedValue({ otomi: { isPreInstalled: true } })
    const filteredApp = await otomiStack.filterExcludedApp(app)
    expect(filteredApp).toEqual({ id: 'external-dns', managed: true })
  })
})

describe('Users tests', () => {
  let otomiStack: OtomiStack
  let mockGit: jest.Mocked<Git>

  const domainSuffix = 'dev.linode-apl.net'

  const platformAdminSession: SessionUser = {
    email: `platform-admin@${domainSuffix}`,
    isPlatformAdmin: true,
    isTeamAdmin: false,
    authz: {},
    teams: [],
    roles: [],
    sub: 'platform-admin',
  }
  const teamAdminSession: SessionUser = {
    email: `team-admin@${domainSuffix}`,
    isPlatformAdmin: false,
    isTeamAdmin: true,
    authz: {},
    teams: ['team1'],
    roles: [],
    sub: 'team-admin',
  }
  const sessionUser: SessionUser = {
    email: `session@${domainSuffix}`,
    isPlatformAdmin: false,
    isTeamAdmin: false,
    authz: {},
    teams: [],
    roles: [],
    sub: 'session-user',
  }
  const defaultPlatformAdmin: User = {
    id: 'user-1',
    email: `platform-admin@${domainSuffix}`,
    firstName: 'platform',
    lastName: 'admin',
    isPlatformAdmin: true,
    isTeamAdmin: false,
    teams: [],
  }
  const anyPlatformAdmin: User = {
    id: 'user-2',
    email: `any-admin@${domainSuffix}`,
    firstName: 'any',
    lastName: 'admin',
    isPlatformAdmin: true,
    isTeamAdmin: false,
    teams: [],
  }
  const teamAdmin: User = {
    id: 'user-3',
    email: `team-admin@${domainSuffix}`,
    firstName: 'team',
    lastName: 'admin',
    isPlatformAdmin: false,
    isTeamAdmin: true,
    teams: [],
  }
  const teamMember1: User = {
    id: 'user-4',
    email: `team-member1@${domainSuffix}`,
    firstName: 'team1',
    lastName: 'member1',
    isPlatformAdmin: false,
    isTeamAdmin: false,
    teams: [],
  }
  const teamMember2: User = {
    id: 'user-5',
    email: `team-member2@${domainSuffix}`,
    firstName: 'team2',
    lastName: 'member2',
    isPlatformAdmin: false,
    isTeamAdmin: false,
    teams: [],
  }

  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()

    // Initialize FileStore
    const { FileStore } = require('./fileStore/file-store')
    otomiStack.fileStore = new FileStore()

    // Mock Git operations
    mockGit = mockDeep<Git>()
    otomiStack.git = mockGit

    // Mock getSessionStack to return this otomiStack instance
    const { getSessionStack } = require('src/middleware')
    jest.mocked(getSessionStack).mockResolvedValue(otomiStack)

    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue({
      cluster: { name: 'default-cluster', domainSuffix, provider: 'linode' },
    })
    jest.spyOn(otomiStack, 'doDeleteDeployment').mockResolvedValue()
    jest.spyOn(otomiStack, 'doDeployment').mockResolvedValue()
    jest.spyOn(otomiStack, 'getApp').mockReturnValue({ id: 'keycloak' })

    // Pre-create platform admin users in FileStore
    createTestUser(otomiStack, defaultPlatformAdmin)
    createTestUser(otomiStack, anyPlatformAdmin)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('should not allow deleting the default platform admin user', async () => {
    await expect(otomiStack.deleteUser('user-1')).rejects.toMatchObject({
      code: 403,
      publicMessage: 'Cannot delete the default platform admin user',
    })
  })

  test('should allow deleting any other platform admin user', async () => {
    expect(await otomiStack.deleteUser('user-2')).toBeUndefined()
  })

  describe('User Retrieve Validation', () => {
    beforeEach(async () => {
      otomiStack = new OtomiStack()
      await otomiStack.init()

      // Initialize FileStore
      const { FileStore } = require('./fileStore/file-store')
      otomiStack.fileStore = new FileStore()

      mockGit = mockDeep<Git>()
      otomiStack.git = mockGit

      // Pre-create test user in FileStore
      createTestUser(otomiStack, teamMember1)
    })

    it('should return full user for platform admin', async () => {
      const result = await otomiStack.getUser(teamMember1.id!, platformAdminSession)
      expect(result).toMatchObject(teamMember1)
    })

    it('should return limited user info for team admin', async () => {
      const result = await otomiStack.getUser(teamMember1.id!, teamAdminSession)
      expect(result).toEqual({
        id: teamMember1.id,
        email: teamMember1.email,
        isPlatformAdmin: teamMember1.isPlatformAdmin,
        isTeamAdmin: teamMember1.isTeamAdmin,
        teams: teamMember1.teams,
      })
    })

    it('should throw 403 for regular user', async () => {
      try {
        await otomiStack.getUser(teamMember1.id!, { ...sessionUser, isPlatformAdmin: false, isTeamAdmin: false })
        fail('Expected error was not thrown')
      } catch (err: any) {
        expect(err).toHaveProperty('code', 403)
      }
    })

    it('should return all users for platform admin in getAllUsers', async () => {
      const users = await otomiStack.getAllUsers(platformAdminSession)
      expect(users.some((u) => u.id === teamMember1.id)).toBe(true)
    })

    it('should return limited info for team admin in getAllUsers', async () => {
      const users = await otomiStack.getAllUsers(teamAdminSession)
      expect(users[0]).toHaveProperty('id')
      expect(users[0]).toHaveProperty('email')
      expect(users[0]).toHaveProperty('isPlatformAdmin')
      expect(users[0]).toHaveProperty('isTeamAdmin')
      expect(users[0]).toHaveProperty('teams')
      // Should not have firstName/lastName
      expect(users[0]).not.toHaveProperty('firstName')
      expect(users[0]).not.toHaveProperty('lastName')
    })

    it('should throw 403 for regular user in getAllUsers', async () => {
      try {
        await otomiStack.getAllUsers({ ...sessionUser, isPlatformAdmin: false, isTeamAdmin: false })
        fail('Expected error was not thrown')
      } catch (err: any) {
        expect(err).toHaveProperty('code', 403)
      }
    })
  })

  describe('User Creation Validation', () => {
    describe('Username Length Validation', () => {
      it('should not create a user with less than 3 characters', async () => {
        await expect(otomiStack.createUser({ email: 'a@b.c', firstName: 'a', lastName: 'b' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Username (the part of the email before "@") must be between 3 and 30 characters.',
        })
      })

      it('should not create a user with more than 30 characters', async () => {
        await expect(
          otomiStack.createUser({ email: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@b.c', firstName: 'a', lastName: 'b' }),
        ).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Username (the part of the email before "@") must be between 3 and 30 characters.',
        })
      })
    })

    describe('Username Format Validation', () => {
      it('should not create a user if the username starts with non-alphanumeric characters', async () => {
        await expect(otomiStack.createUser({ email: '-abc@b.c', firstName: 'a', lastName: 'b' })).rejects.toMatchObject(
          {
            code: 400,
            publicMessage: 'Invalid username (the part of the email before "@") format.',
          },
        )
      })

      it('should not create a user if the username ends with non-alphanumeric characters', async () => {
        await expect(otomiStack.createUser({ email: 'abc-@b.c', firstName: 'a', lastName: 'b' })).rejects.toMatchObject(
          {
            code: 400,
            publicMessage: 'Invalid username (the part of the email before "@") format.',
          },
        )
      })

      it('should not create a user if the username includes consecutive non-alphanumeric characters', async () => {
        await expect(
          otomiStack.createUser({ email: 'ab--c@b.c', firstName: 'a', lastName: 'b' }),
        ).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Invalid username (the part of the email before "@") format.',
        })
      })

      it('should not allow creating a user in a team that does not exist', async () => {
        createTestTeam(otomiStack, 'team1')

        await expect(
          otomiStack.createUser({
            ...teamMember1,
            email: 'new-missing-team-user@dev.linode-apl.net',
            teams: ['team1', 'team-does-not-exist'],
          }),
        ).rejects.toThrow(new NotExistError('Team(s) not found: team-does-not-exist'))

        expect(mockGit.writeTextFile).not.toHaveBeenCalled()
        expect(otomiStack.doDeployment).not.toHaveBeenCalled()
      })

      it('should allow creating a user in existing teams', async () => {
        createTestTeam(otomiStack, 'team1')
        createTestTeam(otomiStack, 'team2')

        const result = await otomiStack.createUser({
          ...teamMember1,
          email: 'new-existing-team-user@dev.linode-apl.net',
          teams: ['team1', 'team2'],
        })

        expect(result.teams).toEqual(['team1', 'team2'])
        expect(mockGit.writeTextFile).toHaveBeenCalled()
        expect(otomiStack.doDeployment).toHaveBeenCalled()
      })

      it('should allow creating a user without a firstName or lastName', async () => {
        const result = await otomiStack.createUser({ email: 'no-name-user@dev.linode-apl.net' } as User)

        expect(result.email).toEqual('no-name-user@dev.linode-apl.net')
        expect(mockGit.writeTextFile).toHaveBeenCalled()
        expect(otomiStack.doDeployment).toHaveBeenCalled()
      })
    })

    describe('Reserved Username Validation', () => {
      it('should not create a user with gitea reserved usernames', async () => {
        await expect(otomiStack.createUser({ email: 'user@b.c', firstName: 'a', lastName: 'b' })).rejects.toMatchObject(
          {
            code: 400,
            publicMessage: 'This username (the part of the email before "@") is reserved.',
          },
        )
      })

      it('should not create a user with keycloak root user username', async () => {
        await expect(
          otomiStack.createUser({ email: 'otomi-admin@b.c', firstName: 'a', lastName: 'b' }),
        ).rejects.toMatchObject({
          code: 400,
          publicMessage: 'This username (the part of the email before "@") is reserved.',
        })
      })

      it('should not create a user with gitea reserved user patterns', async () => {
        await expect(
          otomiStack.createUser({ email: 'a.keys@b.c', firstName: 'a', lastName: 'b' }),
        ).rejects.toMatchObject({
          code: 400,
          publicMessage:
            'Usernames (the part of the email before "@") ending with .keys, .gpg, .rss, or .atom are not allowed.',
        })
      })
    })
  })

  describe('User Editing Endpoints/Functions', () => {
    describe('editUser', () => {
      it('should allow platform admin to edit a user', async () => {
        const user = { ...defaultPlatformAdmin, id: 'user-3', email: 'edit@dev.linode-apl.net' }
        createTestUser(otomiStack, user)

        const updated = { ...user, firstName: 'edited' }
        const result = await otomiStack.editUser(user.id, updated, platformAdminSession)

        expect(result.firstName).toBe('edited')

        // Verify SealedSecret was written via Git
        expect(mockGit.writeTextFile).toHaveBeenCalled()
      })

      it('should not allow non-platform admin to edit a user', async () => {
        const user = { ...defaultPlatformAdmin, id: 'user-4', email: 'edit2@dev.linode-apl.net' }
        createTestUser(otomiStack, user)

        await expect(
          otomiStack.editUser(user.id, user, { ...sessionUser, isPlatformAdmin: false }),
        ).rejects.toMatchObject({
          code: 403,
        })
      })
    })

    it('should not allow editing a user into a team that does not exist', async () => {
      createTestTeam(otomiStack, 'team1')

      const user = {
        ...teamMember1,
        id: 'missing-team-user',
        email: 'missing-team-user@dev.linode-apl.net',
        teams: ['team1'],
      }

      createTestUser(otomiStack, user)

      await expect(
        otomiStack.editUser(
          user.id!,
          {
            ...user,
            teams: ['team1', 'team-does-not-exist'],
          },
          platformAdminSession,
        ),
      ).rejects.toThrow(new NotExistError('Team(s) not found: team-does-not-exist'))

      expect(mockGit.writeTextFile).not.toHaveBeenCalled()
      expect(otomiStack.doDeployment).not.toHaveBeenCalled()
    })

    it('should allow editing a user into existing teams', async () => {
      createTestTeam(otomiStack, 'team1')
      createTestTeam(otomiStack, 'team2')

      const user = {
        ...teamMember1,
        id: 'existing-team-user',
        email: 'existing-team-user@dev.linode-apl.net',
        teams: ['team1'],
      }

      createTestUser(otomiStack, user)

      const result = await otomiStack.editUser(
        user.id!,
        {
          ...user,
          teams: ['team1', 'team2'],
        },
        platformAdminSession,
      )

      expect(result.teams).toEqual(['team1', 'team2'])
      expect(mockGit.writeTextFile).toHaveBeenCalled()
      expect(otomiStack.doDeployment).toHaveBeenCalled()
    })

    describe('canTeamAdminUpdateUserTeams', () => {
      // set session user as team admin
      sessionUser.isPlatformAdmin = false
      sessionUser.isTeamAdmin = true
      sessionUser.teams = ['team1', 'team2']

      // set team admin teams
      teamAdmin.teams = ['team1', 'team2']

      // set team member teams
      teamMember1.teams = ['team1']

      it('should allow team admin to add user to their own team', () => {
        const result = otomiStack['canTeamAdminUpdateUserTeams'](sessionUser, teamMember1, ['team1', 'team2'])
        expect(result).toBe(true)
      })

      it('should allow team admin to remove user from their own team', () => {
        const result = otomiStack['canTeamAdminUpdateUserTeams'](sessionUser, teamMember1, [])
        expect(result).toBe(true)
      })

      it('should not allow team admin to add user to a team they do not manage', () => {
        const result = otomiStack['canTeamAdminUpdateUserTeams'](sessionUser, teamMember1, ['team3'])
        expect(result).toBe(false)
      })

      it('should not allow team admin to remove themselves from their own team', () => {
        const selfUser = { ...teamAdmin, email: sessionUser.email }
        const result = otomiStack['canTeamAdminUpdateUserTeams'](sessionUser, selfUser, [])
        expect(result).toBe(false)
      })

      it('should not allow team admin to remove another team admin from their managed team', () => {
        const anotherAdmin = { ...teamAdmin }
        const result = otomiStack['canTeamAdminUpdateUserTeams'](sessionUser, anotherAdmin, [])
        expect(result).toBe(false)
      })

      it('should allow team admin to make no changes', () => {
        const result = otomiStack['canTeamAdminUpdateUserTeams'](sessionUser, teamMember1, ['team1'])
        expect(result).toBe(true)
      })
    })

    describe('editTeamUsers', () => {
      beforeEach(async () => {
        sessionUser.teams = ['team1']
        teamAdmin.teams = ['team1']
        teamMember1.teams = ['team1']
        teamMember2.teams = ['team2']

        // Pre-create users in FileStore
        createTestUser(otomiStack, { ...sessionUser, firstName: 'Session', lastName: 'User' })
        createTestUser(otomiStack, teamAdmin)
        createTestUser(otomiStack, teamMember1)
        createTestUser(otomiStack, teamMember2)

        jest.spyOn(otomiStack, 'doDeleteDeployment').mockResolvedValue()
      })

      it('should allow platform admin to update any user teams', async () => {
        const platformAdmin = { ...sessionUser, isPlatformAdmin: true, isTeamAdmin: false }
        const data = [{ ...teamMember1, teams: ['team1', 'team2'] }]
        const result = await otomiStack.editTeamUsers(data, platformAdmin)
        expect(result.find((u) => u.id === teamMember1.id)?.teams).toContain('team2')
      })

      it('should allow team admin to add user to their own team', async () => {
        const data = [{ ...teamMember2, teams: ['team2', 'team1'] }]
        const result = await otomiStack.editTeamUsers(data, sessionUser)
        expect(result.find((u) => u.id === teamMember2.id)?.teams).toContain('team1')
      })

      it('should allow team admin to remove user from their own team', async () => {
        const data = [{ ...teamMember1, teams: [] }]
        const result = await otomiStack.editTeamUsers(data, sessionUser)
        expect(result.find((u) => u.id === teamMember1.id)?.teams).not.toContain('team1')
      })

      it('should not allow team admin to add user to a team they do not manage', async () => {
        const data = [{ ...teamMember2, teams: ['team3'] }]
        await expect(otomiStack.editTeamUsers(data, sessionUser)).rejects.toMatchObject({
          code: 403,
          publicMessage:
            'Team admins are permitted to add or remove users only within the teams they manage. However, they cannot remove themselves or other team admins from those teams.',
        })
      })

      it('should not allow team admin to remove themselves from their own team', async () => {
        sessionUser.teams = ['team1']
        const data = [
          {
            name: 'Session User',
            email: `session@${domainSuffix}`,
            isPlatformAdmin: false,
            isTeamAdmin: true,
            teams: [],
            roles: [],
          },
        ]
        await expect(otomiStack.editTeamUsers(data, sessionUser)).rejects.toThrow()
      })

      it('should reject a request that omits teams instead of silently dropping all memberships', async () => {
        const platformAdmin = { ...sessionUser, isPlatformAdmin: true, isTeamAdmin: false }
        const data = [{ id: teamMember1.id }] as Pick<User, 'id' | 'teams'>[]
        await expect(otomiStack.editTeamUsers(data, platformAdmin)).rejects.toMatchObject({ code: 400 })
      })

      it('should not allow regular user to update teams', async () => {
        const regularUser = {
          name: 'Regular User',
          email: 'regular@mail.com',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          authz: {},
          teams: ['team1'],
          roles: [],
          sub: 'regular-user',
        }
        const data = [{ ...teamMember2, teams: ['team1'] }]
        await expect(otomiStack.editTeamUsers(data, regularUser)).rejects.toMatchObject({
          code: 403,
          publicMessage: "Only platform admins or team admins can modify a user's team memberships.",
        })
      })
    })
  })

  describe('Dex provisioning', () => {
    const originalAuthProvider = process.env.AUTH_PROVIDER

    afterEach(() => {
      process.env.AUTH_PROVIDER = originalAuthProvider
      jest.clearAllMocks()
      // useInMemoryDex installs implementations that clearAllMocks keeps; restore the defaults.
      mockUpdateDexPassword.mockReset().mockResolvedValue(undefined)
      mockListDexPasswords.mockReset().mockResolvedValue([])
    })

    // env.AUTH_PROVIDER is captured once, at module-load time, by otomi-stack.ts's own cleanEnv() call.
    // Toggling process.env.AUTH_PROVIDER between tests only takes effect if we reset the module registry
    // and re-import otomi-stack (and its FileStore dependency) fresh, mirroring the pattern already used
    // for env-dependent module behavior in src/middleware/session.test.ts.
    async function getTestStack(authProvider: 'keycloak' | 'dex'): Promise<OtomiStack> {
      process.env.AUTH_PROVIDER = authProvider

      // jest.isolateModules(Async) loads a private, sandboxed copy of the module graph for the
      // duration of the callback and then restores the file's shared module registry — unlike
      // jest.resetModules(), it does not leave later describe blocks in this file (which `require()`
      // 'src/middleware' etc. ad hoc) pointing at a different module instance than the one
      // statically imported at the top of this file.
      let stack!: OtomiStack
      await jest.isolateModulesAsync(async () => {
        const FreshOtomiStack = require('src/otomi-stack').default

        const FreshFileStore = require('./fileStore/file-store').FileStore

        stack = new FreshOtomiStack() as OtomiStack
        await stack.init()
        stack.fileStore = new FreshFileStore()
      })
      stack.git = mockDeep<Git>()

      jest.spyOn(stack, 'doDeleteDeployment').mockResolvedValue()
      jest.spyOn(stack, 'doDeployment').mockResolvedValue()
      jest.spyOn(stack, 'doDeployments').mockResolvedValue()
      jest.spyOn(stack, 'getSettings').mockResolvedValue({
        cluster: { name: 'default-cluster', domainSuffix, provider: 'linode' },
      })
      jest.spyOn(stack, 'getApp').mockReturnValue({ id: 'keycloak' })

      return stack
    }

    // A Dex Password record, as returned by ListPasswords — this is the only source of truth
    // for a dex-provisioned user's email/groups once AUTH_PROVIDER=dex (no SealedSecret exists).
    function dexPassword(overrides: Partial<{ userId: string; email: string; groups: string[] }> = {}) {
      return {
        email: 'existing@example.com',
        hash: Buffer.from('$2a$10$existinghash'),
        username: 'existing',
        userId: 'uuid-1',
        groups: ['team-blue'],
        ...overrides,
      }
    }

    it('createUser does not call Dex when AUTH_PROVIDER is keycloak', async () => {
      const otomi = await getTestStack('keycloak')
      await otomi.createUser({
        email: 'newuser@example.com',
        firstName: 'New',
        lastName: 'User',
        isPlatformAdmin: false,
        isTeamAdmin: false,
        teams: [],
      } as User)

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    it('createUser calls Dex CreatePassword with derived groups and a bcrypt hash, and writes nothing to Git, when AUTH_PROVIDER is dex', async () => {
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')

      await otomi.createUser({
        email: 'newuser@example.com',
        firstName: 'New',
        lastName: 'User',
        isPlatformAdmin: true,
        isTeamAdmin: false,
        teams: ['blue'],
      } as User)

      expect(mockCreateDexPassword).toHaveBeenCalledTimes(1)
      const call = mockCreateDexPassword.mock.calls[0][0]
      expect(call.email).toEqual('newuser@example.com')
      expect(call.username).toEqual('newuser')
      expect(call.groups).toEqual(['platform-admin', 'team-blue'])
      expect(typeof call.passwordHash).toEqual('string')
      expect(call.passwordHash.length).toBeGreaterThan(0)

      expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
      expect(otomi.doDeployment).not.toHaveBeenCalled()
    })

    it('createUser uses an admin-supplied initialPassword when AUTH_PROVIDER is dex', async () => {
      const otomi = await getTestStack('dex')

      const user = await otomi.createUser({
        email: 'chosen@example.com',
        isPlatformAdmin: false,
        isTeamAdmin: false,
        teams: [],
        initialPassword: 'a-chosen-password',
      } as User)

      expect(user.initialPassword).toEqual('a-chosen-password')
      const call = mockCreateDexPassword.mock.calls[0][0]
      expect(await bcrypt.compare('a-chosen-password', call.passwordHash)).toBe(true)
    })

    it('createUser rejects an admin-supplied initialPassword shorter than the minimum, when AUTH_PROVIDER is dex', async () => {
      const otomi = await getTestStack('dex')

      await expect(
        otomi.createUser({
          email: 'tooshort@example.com',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          teams: [],
          initialPassword: 'short',
        } as User),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    it('createUser rejects an admin-supplied initialPassword over 72 bytes, when AUTH_PROVIDER is dex', async () => {
      const otomi = await getTestStack('dex')

      await expect(
        otomi.createUser({
          email: 'toolong@example.com',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          teams: [],
          initialPassword: 'a'.repeat(73),
        } as User),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    it('createUser ignores a caller-supplied initialPassword and generates one when AUTH_PROVIDER is keycloak', async () => {
      const otomi = await getTestStack('keycloak')

      const user = await otomi.createUser({
        email: 'ignored@example.com',
        firstName: 'I',
        lastName: 'G',
        isPlatformAdmin: false,
        isTeamAdmin: false,
        teams: [],
        initialPassword: 'attempted-password',
      } as User)

      expect(user.initialPassword).not.toEqual('attempted-password')
      expect(user.initialPassword!.length).toBeGreaterThan(0)
    })

    it('createUser aborts and writes nothing to Git when Dex provisioning fails', async () => {
      mockCreateDexPassword.mockRejectedValueOnce(new Error('dex unavailable'))
      const otomi = await getTestStack('dex')

      await expect(
        otomi.createUser({
          email: 'newuser@example.com',
          firstName: 'New',
          lastName: 'User',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          teams: [],
        } as User),
      ).rejects.toThrow()

      expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
    })

    it('createUser dedupes against Dex, not Git, when AUTH_PROVIDER is dex', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ email: 'dupe@example.com' })])
      const otomi = await getTestStack('dex')

      await expect(
        otomi.createUser({ email: 'dupe@example.com', isPlatformAdmin: false, isTeamAdmin: false, teams: [] } as User),
      ).rejects.toMatchObject({ publicMessage: 'User email already exists' })

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    describe('importKeycloakUsers', () => {
      afterEach(() => mockReadUserSecretsFromK8s.mockReset().mockResolvedValue([]))

      function userSecret(overrides: Record<string, unknown> = {}) {
        return {
          id: 'uuid-kc-1',
          email: 'kc@example.com',
          firstName: 'K',
          lastName: 'C',
          initialPassword: 'old-keycloak-password',
          isPlatformAdmin: false,
          isTeamAdmin: true,
          teams: ['blue'],
          ...overrides,
        }
      }

      it('creates a Dex user with the same id, email and groups, and a new password', async () => {
        mockReadUserSecretsFromK8s.mockResolvedValue([userSecret()])
        const otomi = await getTestStack('dex')
        createTestTeam(otomi, 'blue')

        const { results } = await otomi.importKeycloakUsers()

        expect(results).toHaveLength(1)
        expect(results[0]).toMatchObject({ email: 'kc@example.com', status: 'created' })
        const [{ initialPassword }] = results
        expect(initialPassword).toBeDefined()
        expect(initialPassword).not.toEqual('old-keycloak-password')
        const [[call]] = mockCreateDexPassword.mock.calls
        expect(call).toMatchObject({ id: 'uuid-kc-1', email: 'kc@example.com', groups: ['team-admin', 'team-blue'] })
        expect(await bcrypt.compare(initialPassword as string, call.passwordHash)).toBe(true)
        expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
        expect(otomi.doDeployment).not.toHaveBeenCalled()
      })

      it('reports users already in Dex (by email) as exists and leaves them unchanged', async () => {
        mockReadUserSecretsFromK8s.mockResolvedValue([userSecret()])
        mockListDexPasswords.mockResolvedValue([dexPassword({ email: 'kc@example.com' })])
        const otomi = await getTestStack('dex')

        const { results } = await otomi.importKeycloakUsers()

        expect(results).toEqual([{ email: 'kc@example.com', status: 'exists' }])
        expect(mockCreateDexPassword).not.toHaveBeenCalled()
        expect(mockUpdateDexPassword).not.toHaveBeenCalled()
      })

      it('skips the default platform admin, matched by email', async () => {
        const adminEmail = process.env.DEFAULT_PLATFORM_ADMIN_EMAIL ?? 'platform-admin@dev.linode-apl.net'
        mockReadUserSecretsFromK8s.mockResolvedValue([
          userSecret({ id: 'some-other-id', email: adminEmail, isPlatformAdmin: true }),
        ])
        const otomi = await getTestStack('dex')

        const { results } = await otomi.importKeycloakUsers()

        expect(results[0]).toMatchObject({ email: adminEmail, status: 'skipped' })
        expect(results[0].initialPassword).toBeUndefined()
        expect(mockCreateDexPassword).not.toHaveBeenCalled()
      })

      it('leaves out teams that no longer exist and returns the teams given', async () => {
        mockReadUserSecretsFromK8s.mockResolvedValue([userSecret({ teams: ['blue', 'gone'] })])
        const otomi = await getTestStack('dex')
        createTestTeam(otomi, 'blue')

        const { results } = await otomi.importKeycloakUsers()

        expect(results[0]).toMatchObject({ status: 'created', teams: ['blue'] })
        expect(mockCreateDexPassword.mock.calls[0][0].groups).toEqual(['team-admin', 'team-blue'])
      })

      it('reports a failing user and continues with the rest, without leaking the password', async () => {
        mockReadUserSecretsFromK8s.mockResolvedValue([
          userSecret({ id: 'a', email: 'a@example.com', teams: [] }),
          userSecret({ id: 'b', email: 'b@example.com', teams: [] }),
        ])
        mockCreateDexPassword.mockRejectedValueOnce(new Error('dex down'))
        const otomi = await getTestStack('dex')

        const { results } = await otomi.importKeycloakUsers()

        expect(results[0]).toEqual({ email: 'a@example.com', status: 'failed', reason: 'dex down' })
        expect(results[1]).toMatchObject({ email: 'b@example.com', status: 'created' })
      })

      it('creates no duplicates when run twice', async () => {
        const dexStore: any[] = []
        mockListDexPasswords.mockImplementation(async () => [...dexStore])
        mockCreateDexPassword.mockImplementation(async (input: any) => {
          dexStore.push(dexPassword({ userId: input.id, email: input.email, groups: input.groups }))
        })
        mockReadUserSecretsFromK8s.mockResolvedValue([userSecret({ teams: [] })])
        const otomi = await getTestStack('dex')

        await otomi.importKeycloakUsers()
        const { results } = await otomi.importKeycloakUsers()

        expect(results).toEqual([{ email: 'kc@example.com', status: 'exists' }])
        expect(dexStore).toHaveLength(1)
        mockCreateDexPassword.mockReset().mockResolvedValue(undefined)
      })

      it('fails instead of reporting an empty import when the user secrets cannot be listed', async () => {
        mockReadUserSecretsFromK8s.mockRejectedValue(new Error('k8s unreachable'))
        const otomi = await getTestStack('dex')

        await expect(otomi.importKeycloakUsers()).rejects.toThrow('k8s unreachable')
      })

      it('returns 400 and does nothing when AUTH_PROVIDER is keycloak', async () => {
        mockReadUserSecretsFromK8s.mockResolvedValue([userSecret()])
        const otomi = await getTestStack('keycloak')

        await expect(otomi.importKeycloakUsers()).rejects.toMatchObject({ code: 400 })
        expect(mockReadUserSecretsFromK8s).not.toHaveBeenCalled()
        expect(mockCreateDexPassword).not.toHaveBeenCalled()
      })

      it('returns 400 and does nothing when Keycloak is disabled', async () => {
        mockReadUserSecretsFromK8s.mockResolvedValue([userSecret()])
        const otomi = await getTestStack('dex')
        jest.spyOn(otomi, 'getApp').mockReturnValue({ id: 'keycloak', values: { enabled: false } })

        await expect(otomi.importKeycloakUsers()).rejects.toMatchObject({ code: 400 })
        expect(mockCreateDexPassword).not.toHaveBeenCalled()
      })
    })

    describe('deleteGiteaUsers', () => {
      const appValues: Record<string, Record<string, unknown>> = {}

      async function getGiteaTestStack(authProvider: 'keycloak' | 'dex' = 'dex'): Promise<OtomiStack> {
        const otomi = await getTestStack(authProvider)
        jest
          .spyOn(otomi, 'getApp')
          .mockImplementation((id: string) => ({ id, values: { enabled: true, ...appValues[id] } }) as any)
        return otomi
      }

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
        const otomi = await getGiteaTestStack()

        const response = await otomi.deleteGiteaUsers()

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
        const otomi = await getGiteaTestStack()

        const { results } = await otomi.deleteGiteaUsers()

        expect(results).toEqual([])
        expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
      })

      it('never deletes the organization service accounts created by the Gitea operator', async () => {
        mockGiteaClient.listUsers.mockResolvedValue([
          { username: 'organization-team-demo', email: 'team-demo@mail.com' },
          { username: 'organization-otomi', email: 'otomi@mail.com' },
          { username: 'alice', email: 'alice@example.com' },
        ])
        const otomi = await getGiteaTestStack()

        const { results } = await otomi.deleteGiteaUsers()

        expect(results.map((result) => result.username)).toEqual(['alice'])
        expect(mockGiteaClient.deleteUser.mock.calls).toEqual([['alice']])
      })

      it('never deletes the account it authenticates with when a custom admin username is configured', async () => {
        appValues.gitea = { adminUsername: 'custom-admin' }
        mockGiteaClient.listUsers.mockResolvedValue([{ username: 'custom-admin', email: 'c@example.com' }])
        const otomi = await getGiteaTestStack()

        const { results } = await otomi.deleteGiteaUsers()

        expect(results).toEqual([])
        expect(mockCreateGiteaAdminClient).toHaveBeenCalledWith('custom-admin', 'test-admin-password')
      })

      it('lists users and their personal repos without deleting anything on a dry run', async () => {
        const otomi = await getGiteaTestStack()

        const response = await otomi.deleteGiteaUsers(true)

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
        const otomi = await getGiteaTestStack()

        const { results } = await otomi.deleteGiteaUsers()

        expect(results).toEqual([
          { username: 'alice', email: 'alice@example.com', status: 'failed', error: 'gitea down' },
          { username: 'bob', email: 'bob@example.com', repos: [], status: 'deleted' },
        ])
      })

      it('fails instead of reporting an empty result when Gitea users cannot be listed', async () => {
        mockGiteaClient.listUsers.mockRejectedValue(new Error('gitea unreachable'))
        const otomi = await getGiteaTestStack()

        await expect(otomi.deleteGiteaUsers()).rejects.toThrow('gitea unreachable')
      })

      it('returns 400 and does nothing when Gitea is disabled', async () => {
        appValues.gitea = { enabled: false }
        const otomi = await getGiteaTestStack()

        await expect(otomi.deleteGiteaUsers()).rejects.toMatchObject({ code: 400 })
        expect(mockCreateGiteaAdminClient).not.toHaveBeenCalled()
        expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
      })

      it('returns 503 and does nothing when Gitea is not healthy', async () => {
        mockGiteaClient.isHealthy.mockResolvedValue(false)
        const otomi = await getGiteaTestStack()

        await expect(otomi.deleteGiteaUsers()).rejects.toMatchObject({ code: 503 })
        expect(mockGiteaClient.listUsers).not.toHaveBeenCalled()
        expect(mockGiteaClient.deleteUser).not.toHaveBeenCalled()
      })

      it.each([
        ['Keycloak is the authentication layer', 'keycloak', {}],
        ['Keycloak is disabled', 'dex', { keycloak: { enabled: false } }],
      ] as const)('deletes users when Gitea is enabled, also when %s', async (_case, authProvider, values) => {
        Object.assign(appValues, values)
        const otomi = await getGiteaTestStack(authProvider)

        const { results } = await otomi.deleteGiteaUsers()

        expect(results.map((result) => result.status)).toEqual(['deleted', 'deleted'])
      })
    })

    describe('deleteHarborUsers', () => {
      const appValues: Record<string, Record<string, unknown>> = {}

      async function getHarborTestStack(authProvider: 'keycloak' | 'dex' = 'dex'): Promise<OtomiStack> {
        const otomi = await getTestStack(authProvider)
        jest
          .spyOn(otomi, 'getApp')
          .mockImplementation((id: string) => ({ id, values: { enabled: true, ...appValues[id] } }) as any)
        return otomi
      }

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
        const otomi = await getHarborTestStack()

        const response = await otomi.deleteHarborUsers()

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
        const otomi = await getHarborTestStack()

        const { results } = await otomi.deleteHarborUsers()

        expect(results).toEqual([])
        expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
      })

      it('lists the username and email of each user without deleting anything on a dry run', async () => {
        const otomi = await getHarborTestStack()

        const response = await otomi.deleteHarborUsers(true)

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
        const otomi = await getHarborTestStack()

        const { results } = await otomi.deleteHarborUsers()

        expect(results).toEqual([
          { username: 'alice', email: 'alice@example.com', status: 'failed', error: 'harbor down' },
          { username: 'bob', email: 'bob@example.com', status: 'deleted' },
        ])
      })

      it('fails instead of reporting an empty result when Harbor users cannot be listed', async () => {
        mockHarborClient.listUsers.mockRejectedValue(new Error('harbor unreachable'))
        const otomi = await getHarborTestStack()

        await expect(otomi.deleteHarborUsers()).rejects.toThrow('harbor unreachable')
      })

      it('returns 400 and does nothing when Harbor is disabled', async () => {
        appValues.harbor = { enabled: false }
        const otomi = await getHarborTestStack()

        await expect(otomi.deleteHarborUsers()).rejects.toMatchObject({ code: 400 })
        expect(mockCreateHarborAdminClient).not.toHaveBeenCalled()
        expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
      })

      it('returns 503 and does nothing when Harbor is not healthy', async () => {
        mockHarborClient.isHealthy.mockResolvedValue(false)
        const otomi = await getHarborTestStack()

        await expect(otomi.deleteHarborUsers()).rejects.toMatchObject({ code: 503 })
        expect(mockHarborClient.listUsers).not.toHaveBeenCalled()
        expect(mockHarborClient.deleteUser).not.toHaveBeenCalled()
      })

      it.each([
        ['Keycloak is the authentication layer', 'keycloak', {}],
        ['Keycloak is disabled', 'dex', { keycloak: { enabled: false } }],
      ] as const)('deletes users when Harbor is enabled, also when %s', async (_case, authProvider, values) => {
        Object.assign(appValues, values)
        const otomi = await getHarborTestStack(authProvider)

        const { results } = await otomi.deleteHarborUsers()

        expect(results.map((result) => result.status)).toEqual(['deleted', 'deleted'])
      })
    })

    it('getUser reads the record back from Dex when AUTH_PROVIDER is dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-1', groups: ['platform-admin', 'team-blue'] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const user = await otomi.getUser('uuid-1', sessionUserArg)

      expect(user).toMatchObject({
        id: 'uuid-1',
        email: 'existing@example.com',
        isPlatformAdmin: true,
        isTeamAdmin: false,
        teams: ['blue'],
      })
    })

    it('getAllUsers reads the full list back from Dex when AUTH_PROVIDER is dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-1', email: 'a@example.com', groups: ['team-blue'] }),
        dexPassword({ userId: 'uuid-2', email: 'b@example.com', groups: ['platform-admin'] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const users = await otomi.getAllUsers(sessionUserArg)

      expect(users).toHaveLength(2)
      expect(users.map((u) => u.email)).toEqual(['a@example.com', 'b@example.com'])
    })

    it('deleteAplTeam removes the team group from Dex users when AUTH_PROVIDER is dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ email: 'a@example.com', groups: ['team-admin', 'team-blue', 'team-red'] }),
        dexPassword({ email: 'b@example.com', groups: ['team-blue'] }),
        dexPassword({ email: 'c@example.com', groups: ['team-red'] }),
      ])
      const otomi = await getTestStack('dex')

      await otomi.deleteAplTeam('blue')

      expect(mockUpdateDexPassword.mock.calls.map((c) => c[0])).toEqual([
        { email: 'a@example.com', newGroups: ['team-admin', 'team-red'] },
        { email: 'b@example.com', newGroups: [] },
      ])
      expect(otomi.doDeleteDeployment).toHaveBeenCalled()
    })

    it('deleteAplTeam aborts before deleting the team when the Dex update fails', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ groups: ['team-blue'] })])
      mockUpdateDexPassword.mockRejectedValueOnce(new Error('dex unavailable'))
      const otomi = await getTestStack('dex')

      await expect(otomi.deleteAplTeam('blue')).rejects.toThrow('dex unavailable')

      expect(otomi.git.removeDir).not.toHaveBeenCalled()
      expect(otomi.doDeleteDeployment).not.toHaveBeenCalled()
    })

    // In-memory Dex whose UpdatePassword replaces groups after a delay, like the real API, so an
    // unlocked read-modify-write would let concurrent writers overwrite each other.
    function useInMemoryDex(records: ReturnType<typeof dexPassword>[]) {
      const store = new Map(records.map((r) => [r.email, { ...r }]))
      mockListDexPasswords.mockImplementation(async () => [...store.values()].map((r) => ({ ...r })))
      mockUpdateDexPassword.mockImplementation(async ({ email, newGroups }) => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        if (newGroups) store.get(email)!.groups = newGroups
      })
      return store
    }

    it("concurrent deleteAplTeam calls do not restore each other's removed team groups", async () => {
      const store = useInMemoryDex([dexPassword({ email: 'a@example.com', groups: ['team-blue', 'team-red'] })])
      const otomi = await getTestStack('dex')

      await Promise.all([otomi.deleteAplTeam('blue'), otomi.deleteAplTeam('red')])

      expect(store.get('a@example.com')!.groups).toEqual([])
    })

    it('a concurrent editUser role change is not overwritten by deleteAplTeam', async () => {
      const store = useInMemoryDex([
        dexPassword({ userId: 'uuid-1', email: 'a@example.com', groups: ['team-blue', 'team-red'] }),
      ])
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')
      createTestTeam(otomi, 'red')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await Promise.all([
        otomi.deleteAplTeam('blue'),
        otomi.editUser('uuid-1', { isTeamAdmin: true } as User, sessionUserArg),
      ])

      expect(store.get('a@example.com')!.groups).toEqual(['team-admin', 'team-red'])
    })

    it('deleteAplTeam does not call Dex when AUTH_PROVIDER is keycloak', async () => {
      const otomi = await getTestStack('keycloak')

      await otomi.deleteAplTeam('blue')

      expect(mockListDexPasswords).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editUser looks the record up in Dex, sends newGroups, and writes nothing to Git when AUTH_PROVIDER is dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-2', email: 'legacy@example.com', groups: [] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const user = await otomi.editUser('uuid-2', { isTeamAdmin: true } as User, sessionUserArg)

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(1)
      const call = mockUpdateDexPassword.mock.calls[0][0]
      expect(call.email).toEqual('legacy@example.com')
      expect(call.newHash).toBeUndefined()
      expect(call.newGroups).toEqual(['team-admin'])
      expect(user.isTeamAdmin).toBe(true)

      expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
      expect(otomi.doDeployment).not.toHaveBeenCalled()
    })

    it('editUser recomputes the hash and sends it as newHash when a new initialPassword is supplied, in dex mode', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-5', email: 'changing@example.com', groups: [] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await otomi.editUser('uuid-5', { initialPassword: 'brand-new-plaintext' } as User, sessionUserArg)

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(1)
      const call = mockUpdateDexPassword.mock.calls[0][0]
      expect(call.email).toEqual('changing@example.com')
      expect(typeof call.newHash).toEqual('string')
      expect(call.newHash.length).toBeGreaterThan(0)
    })

    it("editUser preserves an existing user's privileges on a password-only reset, in dex mode", async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({
          userId: 'uuid-priv',
          email: 'privileged@example.com',
          groups: ['platform-admin', 'team-admin'],
        }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await otomi.editUser('uuid-priv', { initialPassword: 'brand-new-plaintext' } as User, sessionUserArg)

      expect(mockUpdateDexPassword).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'privileged@example.com',
          newGroups: expect.arrayContaining(['platform-admin', 'team-admin']),
        }),
      )
      const call = mockUpdateDexPassword.mock.calls[0][0]
      expect(call.newGroups).toHaveLength(2)
    })

    it('editUser rejects an attempted email change in dex mode without calling Dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-6', email: 'original@example.com', groups: [] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await expect(
        otomi.editUser('uuid-6', { email: 'changed@example.com' } as User, sessionUserArg),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editUser accepts an unchanged email in dex mode', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-6', email: 'original@example.com', groups: [] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const user = await otomi.editUser('uuid-6', { email: 'original@example.com' } as User, sessionUserArg)

      expect(user.email).toEqual('original@example.com')
      expect(mockUpdateDexPassword).toHaveBeenCalledWith(expect.objectContaining({ email: 'original@example.com' }))
    })

    it('editUser rejects a too-short initialPassword in dex mode without calling Dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-7', email: 'shortpw@example.com', groups: [] }),
      ])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await expect(
        otomi.editUser('uuid-7', { initialPassword: 'short' } as User, sessionUserArg),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers looks users up in Dex, calls Dex UpdatePassword with the new groups, and writes nothing to Git', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-1', groups: ['team-blue'] })])
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')
      createTestTeam(otomi, 'red')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      const result = await otomi.editTeamUsers([{ id: 'uuid-1', teams: ['blue', 'red'] }], sessionUserArg)

      expect(mockUpdateDexPassword).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'existing@example.com', newGroups: ['team-blue', 'team-red'] }),
      )
      expect(result).toEqual([{ id: 'uuid-1', teams: ['blue', 'red'] }])
      expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
      expect(otomi.doDeployments).not.toHaveBeenCalled()
    })

    it('editTeamUsers skips unchanged static and team-admin records in a full directory batch', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({
          userId: 'platform-admin',
          email: 'platform-admin@example.com',
          groups: ['platform-admin', 'admin'],
        }),
        dexPassword({ userId: 'team-admin', email: 'team-admin@example.com', groups: ['team-admin', 'team-blue'] }),
        dexPassword({ userId: 'other-user', email: 'other@example.com', groups: ['team-red'] }),
      ])
      mockUpdateDexPassword.mockImplementation(async ({ email }) => {
        if (email === 'platform-admin@example.com')
          throw new Error('static passwords: read-only cannot update password')
      })
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')
      createTestTeam(otomi, 'red')
      const sessionUserArg = {
        isPlatformAdmin: false,
        isTeamAdmin: true,
        email: 'team-admin@example.com',
        teams: ['blue'],
      } as SessionUser
      const data = [
        { id: 'platform-admin', teams: [] },
        { id: 'team-admin', teams: ['blue'] },
        { id: 'other-user', teams: ['red', 'blue'] },
      ]

      await expect(otomi.editTeamUsers(data, sessionUserArg)).resolves.toEqual(data)

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(1)
      expect(mockUpdateDexPassword).toHaveBeenCalledWith({
        email: 'other@example.com',
        newGroups: ['team-red', 'team-blue'],
      })
      expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
    })

    it('editTeamUsers treats reordered memberships as unchanged', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ groups: ['team-red', 'team-blue'] })])
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')
      createTestTeam(otomi, 'red')
      const sessionUserArg = { isPlatformAdmin: true } as SessionUser
      const data = [{ id: 'uuid-1', teams: ['blue', 'red'] }]

      await expect(otomi.editTeamUsers(data, sessionUserArg)).resolves.toEqual(data)

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers clears memberships while preserving the team-admin role', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ groups: ['team-admin', 'team-blue'] })])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true } as SessionUser

      await expect(otomi.editTeamUsers([{ id: 'uuid-1', teams: [] }], sessionUserArg)).resolves.toEqual([
        { id: 'uuid-1', teams: [] },
      ])

      expect(mockUpdateDexPassword).toHaveBeenCalledWith({
        email: 'existing@example.com',
        newGroups: ['team-admin'],
      })
    })

    it('editTeamUsers rejects a request that omits teams instead of wiping all groups in Dex', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-1', groups: ['team-blue'] })])
      const otomi = await getTestStack('dex')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      await expect(
        otomi.editTeamUsers([{ id: 'uuid-1' } as Pick<User, 'id' | 'teams'>], sessionUserArg),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers rejects a request naming a team that does not exist instead of persisting it as a Dex group', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-1', groups: ['team-blue'] })])
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      await expect(
        otomi.editTeamUsers([{ id: 'uuid-1', teams: ['blue', 'does-not-exist'] }], sessionUserArg),
      ).rejects.toMatchObject({ code: 404 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers rejects and writes nothing to Git when a Dex call fails partway through a batch', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'user-a', email: 'user-a@example.com', groups: ['team-blue'] }),
        dexPassword({ userId: 'user-b', email: 'user-b@example.com', groups: ['team-blue'] }),
      ])
      mockUpdateDexPassword.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('dex unavailable'))
      const otomi = await getTestStack('dex')
      createTestTeam(otomi, 'blue')
      createTestTeam(otomi, 'red')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      await expect(
        otomi.editTeamUsers(
          [
            { id: 'user-a', teams: ['blue', 'red'] },
            { id: 'user-b', teams: ['blue', 'red'] },
          ],
          sessionUserArg,
        ),
      ).rejects.toThrow()

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(2)
      expect(otomi.git.writeTextFile).not.toHaveBeenCalled()
      expect(otomi.doDeployments).not.toHaveBeenCalled()
    })

    it('deleteUser looks the record up in Dex, calls Dex DeletePassword, and removes nothing from Git', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-3', email: 'todelete@example.com' })])
      const otomi = await getTestStack('dex')

      await otomi.deleteUser('uuid-3')

      expect(mockDeleteDexPassword).toHaveBeenCalledWith('todelete@example.com')
      expect(otomi.git.removeFile).not.toHaveBeenCalled()
    })

    it('deleteUser purges the Dex identity (session/token cascade) before deleting the password', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-5', email: 'loggedin@example.com' })])
      mockListUserIdentitiesByUserId.mockResolvedValueOnce([{ userId: 'uuid-5', connectorId: 'local' }])
      const otomi = await getTestStack('dex')

      await otomi.deleteUser('uuid-5')

      expect(mockListUserIdentitiesByUserId).toHaveBeenCalledWith('uuid-5')
      expect(mockDeleteDexUserIdentity).toHaveBeenCalledWith('uuid-5', 'local')
      expect(mockDeleteDexPassword).toHaveBeenCalledWith('loggedin@example.com')
    })

    it('deleteUser resumes purging remaining identities when a prior partial purge already deleted the password', async () => {
      // Simulates a retry after DeleteUserIdentity's cascade already removed the password
      // record on a previous attempt, before a later identity's deletion failed.
      mockListDexPasswords.mockResolvedValue([])
      mockListUserIdentitiesByUserId.mockResolvedValueOnce([
        { userId: 'uuid-6', connectorId: 'google', email: 'resumed@example.com' },
      ])
      const otomi = await getTestStack('dex')

      await otomi.deleteUser('uuid-6')

      expect(mockDeleteDexUserIdentity).toHaveBeenCalledWith('uuid-6', 'google')
      expect(mockDeleteDexPassword).toHaveBeenCalledWith('resumed@example.com')
    })

    it('deleteUser is a no-op when neither a password nor an identity remains (already fully purged)', async () => {
      mockListDexPasswords.mockResolvedValue([])
      mockListUserIdentitiesByUserId.mockResolvedValueOnce([])
      const otomi = await getTestStack('dex')

      await expect(otomi.deleteUser('uuid-7')).rejects.toMatchObject({ code: 404 })

      expect(mockDeleteDexUserIdentity).not.toHaveBeenCalled()
      expect(mockDeleteDexPassword).not.toHaveBeenCalled()
    })

    it('deleteUser aborts and calls nothing else when Dex provisioning fails', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-4', email: 'todelete-fail@example.com' })])
      mockDeleteDexPassword.mockRejectedValueOnce(new Error('dex unavailable'))
      const otomi = await getTestStack('dex')

      await expect(otomi.deleteUser('uuid-4')).rejects.toThrow()

      expect(otomi.git.removeFile).not.toHaveBeenCalled()
    })

    it('logout calls Dex TerminateSessionsByUser with the decoded raw Dex user id when AUTH_PROVIDER is dex', async () => {
      // Dex's `sub` claim is base64(protobuf) of { user_id: 'session-user', conn_id: 'local' }.
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      const otomi = await getTestStack('dex')

      await otomi.logout(dexUser)

      expect(mockTerminateSessionsByUser).toHaveBeenCalledWith('session-user')
    })

    it('logout does not call Dex when AUTH_PROVIDER is keycloak', async () => {
      const otomi = await getTestStack('keycloak')

      await otomi.logout(sessionUser)

      expect(mockTerminateSessionsByUser).not.toHaveBeenCalled()
    })

    it('logout resolves even when Dex TerminateSessionsByUser fails', async () => {
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      mockTerminateSessionsByUser.mockRejectedValueOnce(new Error('dex unavailable'))
      const otomi = await getTestStack('dex')

      await expect(otomi.logout(dexUser)).resolves.toBeUndefined()
      expect(mockTerminateSessionsByUser).toHaveBeenCalledWith('session-user')
    })

    it('resetOwnPassword updates the password, revokes existing Dex sessions, and leaves groups untouched when the current password verifies', async () => {
      // Dex's `sub` claim is base64(protobuf) of { user_id: 'session-user', conn_id: 'local' }.
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      const otomi = await getTestStack('dex')

      await otomi.resetOwnPassword(dexUser, 'correct-current-pw', 'brand-new-password')

      expect(mockVerifyDexPassword).toHaveBeenCalledWith(dexUser.email, 'correct-current-pw')
      const call = mockUpdateDexPassword.mock.calls[0][0]
      expect(call).toMatchObject({ email: dexUser.email })
      expect(call).not.toHaveProperty('newGroups')
      expect(mockTerminateSessionsByUser).toHaveBeenCalledWith('session-user')
    })

    it('resetOwnPassword revokes sessions before writing the new hash, so a failed update never leaves the old password replaced with sessions still alive', async () => {
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      const otomi = await getTestStack('dex')
      const callOrder: string[] = []
      mockTerminateSessionsByUser.mockImplementationOnce(async () => {
        callOrder.push('terminate')
        return 0
      })
      mockUpdateDexPassword.mockImplementationOnce(async () => {
        callOrder.push('update')
      })

      await otomi.resetOwnPassword(dexUser, 'correct-current-pw', 'brand-new-password')

      expect(callOrder).toEqual(['terminate', 'update'])
    })

    it('resetOwnPassword leaves the password unchanged when session revocation fails, so a retry with the same current password is safe', async () => {
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      mockTerminateSessionsByUser.mockRejectedValueOnce(new Error('dex unavailable'))
      const otomi = await getTestStack('dex')

      await expect(otomi.resetOwnPassword(dexUser, 'correct-current-pw', 'brand-new-password')).rejects.toThrow()

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects with 401 and applies no change when the current password is wrong', async () => {
      mockVerifyDexPassword.mockResolvedValueOnce(false)
      const otomi = await getTestStack('dex')

      await expect(otomi.resetOwnPassword(sessionUser, 'wrong-pw', 'brand-new-password')).rejects.toMatchObject({
        code: 400,
      })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a new password identical to the current one, before verifying it or touching Dex', async () => {
      const otomi = await getTestStack('dex')

      await expect(otomi.resetOwnPassword(sessionUser, 'same-password', 'same-password')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockTerminateSessionsByUser).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a new password shorter than 8 characters before verifying the current one', async () => {
      const otomi = await getTestStack('dex')

      await expect(otomi.resetOwnPassword(sessionUser, 'correct-current-pw', 'short')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a new password over 72 bytes before verifying the current one', async () => {
      const otomi = await getTestStack('dex')

      await expect(otomi.resetOwnPassword(sessionUser, 'correct-current-pw', 'a'.repeat(73))).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects when AUTH_PROVIDER is keycloak', async () => {
      const otomi = await getTestStack('keycloak')

      await expect(otomi.resetOwnPassword(sessionUser, 'current-pw', 'brand-new-password')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects for the default platform admin, whose password is a Dex staticPassword, not a storage record', async () => {
      const otomi = await getTestStack('dex')

      await expect(otomi.resetOwnPassword(platformAdminSession, 'current-pw', 'brand-new-password')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })
  })
})

describe('getVersions', () => {
  let otomiStack: OtomiStack

  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('should return versions with otomi version from settings', async () => {
    const mockSettings = { otomi: { version: '1.2.3' } }
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue(mockSettings)

    const result = await (otomiStack as any).getVersions('abc123')

    expect(result).toHaveProperty('core', '1.2.3')
    expect(result).toHaveProperty('api')
    expect(result).toHaveProperty('console')
    expect(result).toHaveProperty('values', 'abc123')
    expect(otomiStack.getSettings).toHaveBeenCalledWith(['otomi'])
  })

  test('should fallback to env.VERSIONS.core when otomi.version is not available', async () => {
    const mockSettings = { otomi: undefined }
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue(mockSettings)

    const result = await (otomiStack as any).getVersions('def456')

    expect(result).toHaveProperty('core')
    expect(result).toHaveProperty('api')
    expect(result).toHaveProperty('console')
    expect(result).toHaveProperty('values', 'def456')
  })

  test('should fallback to process.env.npm_package_version when env.VERSIONS.api is not available', async () => {
    const originalNpmVersion = process.env.npm_package_version
    process.env.npm_package_version = '5.0.0'

    const mockSettings = { otomi: { version: '1.2.3' } }
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue(mockSettings)

    const result = await (otomiStack as any).getVersions('ghi789')

    expect(result).toHaveProperty('core', '1.2.3')
    expect(result).toHaveProperty('api')
    expect(result).toHaveProperty('console')
    expect(result).toHaveProperty('values', 'ghi789')

    process.env.npm_package_version = originalNpmVersion
  })

  test('should handle undefined otomi settings gracefully', async () => {
    const mockSettings = {}
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue(mockSettings)

    const result = await (otomiStack as any).getVersions('xyz123')

    expect(result).toHaveProperty('core')
    expect(result).toHaveProperty('api')
    expect(result).toHaveProperty('console')
    expect(result).toHaveProperty('values', 'xyz123')
  })

  test('should pass through currentSha as values field', async () => {
    const mockSettings = { otomi: { version: '1.0.0' } }
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue(mockSettings)

    const testSha = 'unique-commit-sha-123'
    const result = await (otomiStack as any).getVersions(testSha)

    expect(result.values).toBe(testSha)
    expect(typeof result.values).toBe('string')
  })

  test('should return all required version fields', async () => {
    const mockSettings = { otomi: { version: '1.0.0' } }
    jest.spyOn(otomiStack, 'getSettings').mockResolvedValue(mockSettings)

    const result = await (otomiStack as any).getVersions('test-sha')

    expect(Object.keys(result).sort()).toEqual(['api', 'console', 'core', 'values'])
    expect(typeof result.core).toBe('string')
    expect(typeof result.api).toBe('string')
    expect(typeof result.console).toBe('string')
    expect(typeof result.values).toBe('string')
  })
})

describe('PodService', () => {
  let otomiStack: OtomiStack
  let clientMock: {
    listNamespacedPod: jest.Mock
    listPodForAllNamespaces: jest.Mock
  }

  beforeEach(() => {
    otomiStack = new OtomiStack()
    clientMock = {
      listNamespacedPod: jest.fn(),
      listPodForAllNamespaces: jest.fn(),
    }
    // Override the API client
    ;(otomiStack as any).getApiClient = jest.fn(() => clientMock)
  })

  describe('getK8sPodLabelsForWorkload', () => {
    const baseLabels = { 'app.kubernetes.io/name': 'test', custom: 'label' }

    it('should return labels on primary Istio selector (namespaced)', async () => {
      clientMock.listNamespacedPod.mockResolvedValue({ items: [{ metadata: { labels: baseLabels } }] })

      const labels = await otomiStack.getK8sPodLabelsForWorkload('test', 'default')

      expect(clientMock.listNamespacedPod).toHaveBeenCalledWith({
        namespace: 'default',
        labelSelector: 'service.istio.io/canonical-name=test',
      })
      expect(labels).toEqual(baseLabels)
    })

    it('should fallback to RabbitMQ selector when primary returns none', async () => {
      clientMock.listNamespacedPod
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce({ items: [{ metadata: { labels: { rabbit: 'yes' } } }] })

      const labels = await otomiStack.getK8sPodLabelsForWorkload('test', 'default')

      expect(clientMock.listNamespacedPod).toHaveBeenCalledTimes(2)
      expect(clientMock.listNamespacedPod).toHaveBeenCalledWith({
        namespace: 'default',
        labelSelector: 'service.istio.io/canonical-name=test',
      })
      expect(clientMock.listNamespacedPod).toHaveBeenCalledWith({
        namespace: 'default',
        labelSelector: 'service.istio.io/canonical-name=test-rabbitmq-cluster',
      })
      expect(labels).toEqual({ rabbit: 'yes' })
    })

    it('should go through all fallback selectors and return empty object if none found', async () => {
      clientMock.listNamespacedPod.mockResolvedValue({ items: [] })

      const labels = await otomiStack.getK8sPodLabelsForWorkload('foo', 'bar')

      expect(clientMock.listNamespacedPod).toHaveBeenCalledTimes(5)
      expect(labels).toEqual({})
    })

    it('should search across all namespaces when no namespace provided', async () => {
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: [{ metadata: { labels: { global: 'yes' } } }] })

      const labels = await otomiStack.getK8sPodLabelsForWorkload('global', undefined)

      expect(clientMock.listPodForAllNamespaces).toHaveBeenCalledWith({
        labelSelector: 'service.istio.io/canonical-name=global',
      })
      expect(labels).toEqual({ global: 'yes' })
    })
  })

  describe('listUniquePodNamesByLabel', () => {
    it('should return empty array when no pods found (namespaced)', async () => {
      clientMock.listNamespacedPod.mockResolvedValue({ items: [] })

      const names = await otomiStack.listUniquePodNamesByLabel('app=test', 'default')

      expect(names).toEqual([])
      expect(clientMock.listNamespacedPod).toHaveBeenCalledWith({ namespace: 'default', labelSelector: 'app=test' })
    })

    it('should return full names for unique bases', async () => {
      const pods = [
        { metadata: { name: 'frontend-abc123' } },
        { metadata: { name: 'backend-def456' } },
        { metadata: { name: 'db-gh789' } },
      ]
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: pods })

      const names = await otomiStack.listUniquePodNamesByLabel('app=all')

      expect(names).toEqual(['frontend-abc123', 'backend-def456', 'db-gh789'])
    })

    it('should filter out duplicate base names, keeping first occurrence', async () => {
      const pods = [
        { metadata: { name: 'app-1-a1' } },
        { metadata: { name: 'app-1-b2' } },
        { metadata: { name: 'app-2-c3' } },
        { metadata: { name: 'app-2-d4' } },
      ]
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: pods })

      const names = await otomiStack.listUniquePodNamesByLabel('app=dup')

      expect(names).toEqual(['app-1-a1', 'app-2-c3'])
    })

    it('should handle pod names without dashes', async () => {
      const pods = [{ metadata: { name: 'singlename' } }]
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: pods })

      const names = await otomiStack.listUniquePodNamesByLabel('app=uniq')

      expect(names).toEqual(['singlename'])
    })
  })
})

describe('APL code repositories tests', () => {
  let otomiStack: OtomiStack
  let mockGit: jest.Mocked<Git>

  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()

    const { FileStore } = require('./fileStore/file-store')
    otomiStack.fileStore = new FileStore()

    mockGit = mockDeep<Git>()
    otomiStack.git = mockGit

    const { getSessionStack } = require('src/middleware')
    jest.mocked(getSessionStack).mockResolvedValue(otomiStack)

    createTestTeam(otomiStack, 'demo', {})

    const codeRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: {
        labels: {
          'apl.io/teamId': 'demo',
        },
        name: 'code-1',
      },
      spec: {
        gitService: 'gitea',
        repositoryUrl: 'https://gitea.test.com',
      },
      status: {},
    }

    otomiStack.fileStore.setTeamResource(codeRepo)

    jest.spyOn(otomiStack, 'doDeployment').mockResolvedValue()
    jest.spyOn(otomiStack, 'doDeleteDeployment').mockResolvedValue()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('should create an internal code repository', async () => {
    const codeRepo = await otomiStack.createAplCodeRepo('demo', {
      metadata: {
        name: 'code-2',
      },
      spec: {
        gitService: 'gitea',
        repositoryUrl: 'https://gitea-new.test.com',
      },
      kind: 'AplTeamCodeRepo',
    })

    expect(codeRepo).toEqual({
      kind: 'AplTeamCodeRepo',
      metadata: {
        labels: {
          'apl.io/teamId': 'demo',
        },
        name: 'code-2',
      },
      spec: {
        gitService: 'gitea',
        repositoryUrl: 'https://gitea-new.test.com',
      },
      status: expect.any(Object),
    })

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'code-2')
    expect(stored).toBeDefined()
    expect(stored?.metadata.name).toBe('code-2')
    expect(stored?.spec.gitService).toBe('gitea')
    expect(stored?.spec.repositoryUrl).toBe('https://gitea-new.test.com')
    expect(stored?.spec.private).toBeUndefined()
    expect(stored?.spec.secret).toBeUndefined()

    expect(otomiStack.doDeployment).toHaveBeenCalled()
  })

  test('should get an existing internal code repository', () => {
    const result = otomiStack.getAplCodeRepo('demo', 'code-1')

    expect(result).toEqual({
      kind: 'AplTeamCodeRepo',
      metadata: {
        labels: {
          'apl.io/teamId': 'demo',
        },
        name: 'code-1',
      },
      spec: {
        gitService: 'gitea',
        repositoryUrl: 'https://gitea.test.com',
      },
      status: {},
    })
  })

  test('should edit an existing internal code repository', async () => {
    const codeRepo = await otomiStack.editAplCodeRepo('demo', 'code-1', {
      spec: {
        gitService: 'gitea',
        repositoryUrl: 'https://gitea-updated.test.com',
      },
    })

    expect(codeRepo.metadata.name).toBe('code-1')
    expect(codeRepo.spec.gitService).toBe('gitea')
    expect(codeRepo.spec.repositoryUrl).toBe('https://gitea-updated.test.com')
    expect(codeRepo.spec.private).toBeUndefined()
    expect(codeRepo.spec.secret).toBeUndefined()

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'code-1')
    expect(stored?.spec.repositoryUrl).toBe('https://gitea-updated.test.com')
    expect(stored?.spec.private).toBeUndefined()
    expect(stored?.spec.secret).toBeUndefined()

    expect(otomiStack.doDeployment).toHaveBeenCalled()
  })

  test('should delete an existing internal code repository', async () => {
    let stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'code-1')
    expect(stored).toBeDefined()

    await otomiStack.deleteAplCodeRepo('demo', 'code-1')

    stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'code-1')
    expect(stored).toBeUndefined()

    expect(otomiStack.doDeleteDeployment).toHaveBeenCalled()
  })

  test.each([
    {
      input: 'github.com/github-samples/pets-workshop',
      expected: 'https://github.com/github-samples/pets-workshop.git',
    },
    {
      input: 'https://github.com/github-samples/pets-workshop',
      expected: 'https://github.com/github-samples/pets-workshop.git',
    },
    {
      input: 'https://github.com/github-samples/pets-workshop/',
      expected: 'https://github.com/github-samples/pets-workshop.git',
    },
    {
      input: 'https://github.com/github-samples/pets-workshop.git',
      expected: 'https://github.com/github-samples/pets-workshop.git',
    },
    {
      input: 'https://github.com/github-samples/pets-workshop.git/',
      expected: 'https://github.com/github-samples/pets-workshop.git',
    },
  ])('should create an external public code repository and normalize url: $input', async ({ input, expected }) => {
    const codeRepo = await otomiStack.createAplCodeRepo('demo', {
      metadata: {
        name: 'ext-pub-1',
      },
      spec: {
        gitService: 'github',
        repositoryUrl: input,
      },
      kind: 'AplTeamCodeRepo',
    })

    expect(codeRepo.metadata.name).toBe('ext-pub-1')
    expect(codeRepo.metadata.labels['apl.io/teamId']).toBe('demo')
    expect(codeRepo.spec.gitService).toBe('github')
    expect(codeRepo.spec.repositoryUrl).toBe(expected)
    expect(codeRepo.spec.private).toBeFalsy()
    expect(codeRepo.spec.secret).toBeUndefined()

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'ext-pub-1')

    expect(stored).toBeDefined()
    expect(stored?.spec.gitService).toBe('github')
    expect(stored?.spec.repositoryUrl).toBe(expected)
    expect(stored?.spec.secret).toBeUndefined()

    expect(otomiStack.doDeployment).toHaveBeenCalled()
  })

  test.each(['ssh://git@github.com/github-samples/pets-workshop.git'])(
    'should reject unsupported ssh repository url: %s',
    async (repositoryUrl) => {
      await expect(
        otomiStack.createAplCodeRepo('demo', {
          metadata: {
            name: 'ext-pub-1',
          },
          spec: {
            gitService: 'github',
            repositoryUrl,
          },
          kind: 'AplTeamCodeRepo',
        }),
      ).rejects.toThrow()
    },
  )

  test('should reject duplicate external repository url after normalization', async () => {
    await otomiStack.createAplCodeRepo('demo', {
      metadata: {
        name: 'ext-pub-1',
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.com/github-samples/pets-workshop/',
      },
      kind: 'AplTeamCodeRepo',
    })

    await expect(
      otomiStack.createAplCodeRepo('demo', {
        metadata: {
          name: 'ext-pub-2',
        },
        spec: {
          gitService: 'github',
          repositoryUrl: 'https://github.com/github-samples/pets-workshop',
        },
        kind: 'AplTeamCodeRepo',
      }),
    ).rejects.toThrow('Code repository URL already exists')
  })

  test('should get an existing external public code repository', () => {
    const extPubRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: {
        name: 'ext-pub-get',
        labels: {
          'apl.io/teamId': 'demo',
        },
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.test.com',
      },
      status: {},
    }

    otomiStack.fileStore.setTeamResource(extPubRepo)

    const result = otomiStack.getAplCodeRepo('demo', 'ext-pub-get')

    expect(result).toEqual(extPubRepo)
  })

  test('should edit an existing external public code repository', async () => {
    const extPubRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: {
        name: 'ext-pub-edit',
        labels: {
          'apl.io/teamId': 'demo',
        },
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.test.com',
      },
      status: {},
    }

    otomiStack.fileStore.setTeamResource(extPubRepo)

    const codeRepo = await otomiStack.editAplCodeRepo('demo', 'ext-pub-edit', {
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github-updated.test.com',
      },
    })

    expect(codeRepo.metadata.name).toBe('ext-pub-edit')
    expect(codeRepo.spec.gitService).toBe('github')
    expect(codeRepo.spec.repositoryUrl).toBe('https://github-updated.test.com')
    expect(codeRepo.spec.secret).toBeUndefined()

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'ext-pub-edit')
    expect(stored?.spec.repositoryUrl).toBe('https://github-updated.test.com')
    expect(stored?.spec.secret).toBeUndefined()

    expect(otomiStack.doDeployment).toHaveBeenCalled()
  })

  test('should delete an existing external public code repository', async () => {
    const extPubRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: {
        name: 'ext-pub-del',
        labels: {
          'apl.io/teamId': 'demo',
        },
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.test.com',
      },
      status: {},
    }

    otomiStack.fileStore.setTeamResource(extPubRepo)

    await otomiStack.deleteAplCodeRepo('demo', 'ext-pub-del')

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'ext-pub-del')
    expect(stored).toBeUndefined()

    expect(otomiStack.doDeleteDeployment).toHaveBeenCalled()
  })

  test('should create an external private code repository', async () => {
    const codeRepo = await otomiStack.createAplCodeRepo('demo', {
      metadata: {
        name: 'ext-priv-1',
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.com/github-samples/pets-workshop/',
        private: true,
        secret: 'test',
      },
      kind: 'AplTeamCodeRepo',
    })

    expect(codeRepo.metadata.name).toBe('ext-priv-1')
    expect(codeRepo.metadata.labels['apl.io/teamId']).toBe('demo')
    expect(codeRepo.spec.gitService).toBe('github')
    expect(codeRepo.spec.repositoryUrl).toBe('https://github.com/github-samples/pets-workshop.git')
    expect(codeRepo.spec.private).toBe(true)
    expect(codeRepo.spec.secret).toBe('test')

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'ext-priv-1')

    expect(stored).toBeDefined()
    expect(stored?.spec.gitService).toBe('github')
    expect(stored?.spec.repositoryUrl).toBe('https://github.com/github-samples/pets-workshop.git')
    expect(stored?.spec.private).toBe(true)
    expect(stored?.spec.secret).toBe('test')

    expect(otomiStack.doDeployment).toHaveBeenCalled()
  })

  test('should edit an existing external private code repository', async () => {
    const extPrivRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: {
        name: 'ext-priv-edit',
        labels: {
          'apl.io/teamId': 'demo',
        },
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.test.com',
        private: true,
        secret: 'test',
      },
      status: {},
    }

    otomiStack.fileStore.setTeamResource(extPrivRepo)

    const codeRepo = await otomiStack.editAplCodeRepo('demo', 'ext-priv-edit', {
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.test.com',
        private: true,
        secret: 'test-updated',
      },
    })

    expect(codeRepo.metadata.name).toBe('ext-priv-edit')
    expect(codeRepo.spec.gitService).toBe('github')
    expect(codeRepo.spec.repositoryUrl).toBe('https://github.test.com')
    expect(codeRepo.spec.private).toBe(true)
    expect(codeRepo.spec.secret).toBe('test-updated')

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'ext-priv-edit')
    expect(stored?.spec.private).toBe(true)
    expect(stored?.spec.secret).toBe('test-updated')

    expect(otomiStack.doDeployment).toHaveBeenCalled()
  })

  test('should delete an existing external private code repository', async () => {
    const extPrivRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: {
        name: 'ext-priv-del',
        labels: {
          'apl.io/teamId': 'demo',
        },
      },
      spec: {
        gitService: 'github',
        repositoryUrl: 'https://github.test.com',
        private: true,
        secret: 'test',
      },
      status: {},
    }

    otomiStack.fileStore.setTeamResource(extPrivRepo)

    await otomiStack.deleteAplCodeRepo('demo', 'ext-priv-del')

    const stored = otomiStack.fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'ext-priv-del')
    expect(stored).toBeUndefined()

    expect(otomiStack.doDeleteDeployment).toHaveBeenCalled()
  })
})

describe('OtomiStack.migrateGitSettings', () => {
  let stack: OtomiStack
  const mockFilestoreGet = jest.fn().mockImplementation(() => {
    return {
      spec: {
        enabled: true,
      },
    }
  })
  const mockSaveApp = jest.fn()
  const mockCommit = jest.fn().mockResolvedValue(undefined)
  const mockPushToNewRemote = jest.fn().mockResolvedValue(undefined)
  const mockRootPull = jest.fn().mockResolvedValue(undefined)
  const mockRootFileStoreSet = jest.fn()
  const mockRefreshGitClient = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    stack = new OtomiStack()
    stack.editor = 'test@example.com'
    ;(stack as any).sessionId = 'test-session-id'
    ;(stack as any).gitConfig = {
      repoUrl: 'https://old.example.com/repo.git',
      branch: 'main',
      username: 'user',
      password: 'pass',
      email: 'old@example.com',
    }
    jest.spyOn(stack as any, 'getSettings').mockReturnValue({
      otomi: { git: { repoUrl: 'https://old.example.com/repo.git', branch: 'main', email: 'old@example.com' } },
    })
    jest.spyOn(stack as any, 'extractAndStoreSettingsSecrets').mockResolvedValue(undefined)
    jest.spyOn(require('src/utils'), 'getValuesSchema').mockResolvedValue({ properties: {} })
    jest.spyOn(stack as any, 'saveSettings').mockResolvedValue(undefined)
    ;(stack as any).fileStore = { set: jest.fn(), get: mockFilestoreGet }
    ;(stack as any).saveAppToggle = mockSaveApp
    ;(stack as any).git = {
      commit: mockCommit,
      pushToNewRemote: mockPushToNewRemote,
    }
    jest.spyOn(require('src/middleware'), 'getSessionStack').mockResolvedValue({
      git: { git: { pull: mockRootPull } },
      fileStore: { set: mockRootFileStoreSet },
      refreshGitClient: mockRefreshGitClient,
      gitConfig: stack.gitConfig,
    })
    jest.spyOn(require('src/middleware/session'), 'cleanSession').mockResolvedValue(undefined)
    ;(stack as any).getApiClient = jest.fn().mockReturnValue({
      createNamespacedSecret: jest.fn(),
    })
  })

  afterEach(() => jest.restoreAllMocks())

  it('commits and pushes to new remote when repoUrl changes and remote is empty', async () => {
    await stack.migrateGitSettings(
      {
        repoUrl: 'https://new.example.com/repo.git',
        username: 'user',
        password: 'pass',
        email: 'new@example.com',
        branch: 'main',
      },
      false,
    )

    expect(mockFilestoreGet).toHaveBeenCalled()
    expect(mockSaveApp).toHaveBeenCalledWith({ spec: { enabled: false } })
    expect(mockCommit).toHaveBeenCalled()
    expect(mockPushToNewRemote).toHaveBeenCalled()
    expect(mockRefreshGitClient).toHaveBeenCalled()
  })

  it('commits and pushes to new remote when branch changes and remote is empty', async () => {
    await stack.migrateGitSettings(
      {
        repoUrl: 'https://old.example.com/repo.git',
        username: 'user',
        password: 'pass',
        email: 'old@example.com',
        branch: 'new-branch',
      },
      false,
    )

    expect(mockFilestoreGet).toHaveBeenCalled()
    expect(mockSaveApp).toHaveBeenCalledWith({ spec: { enabled: false } })
    expect(mockCommit).toHaveBeenCalled()
    expect(mockPushToNewRemote).toHaveBeenCalled()
    expect(mockRefreshGitClient).toHaveBeenCalled()
  })

  it('throws BadRequestError when repoUrl changes and remote already has content', async () => {
    await expect(
      stack.migrateGitSettings(
        {
          repoUrl: 'https://new.example.com/repo.git',
          username: 'user',
          password: 'pass',
          email: 'new@example.com',
          branch: 'main',
        },
        true,
      ),
    ).rejects.toThrow(new BadRequestError('Branch main in repository is not empty'))

    expect(mockFilestoreGet).not.toHaveBeenCalled()
    expect(mockSaveApp).not.toHaveBeenCalled()
    expect(mockCommit).not.toHaveBeenCalled()
    expect(mockPushToNewRemote).not.toHaveBeenCalled()
    expect(mockRefreshGitClient).not.toHaveBeenCalled()
  })

  it('only stores config without migration when only credentials change', async () => {
    await stack.migrateGitSettings(
      {
        repoUrl: 'https://old.example.com/repo.git',
        username: 'new-user',
        password: 'new-pass',
        email: 'new@example.com',
        branch: 'main',
      },
      false,
    )

    expect(mockFilestoreGet).not.toHaveBeenCalled()
    expect(mockSaveApp).not.toHaveBeenCalled()
    expect(mockCommit).not.toHaveBeenCalled()
    expect(mockPushToNewRemote).not.toHaveBeenCalled()
    expect(mockRefreshGitClient).toHaveBeenCalled()
  })
})

describe('OtomiStack locked state', () => {
  let stack: OtomiStack

  beforeEach(() => {
    stack = new OtomiStack()
  })

  it('starts with locked = false', () => {
    expect(stack.locked).toBe(false)
  })

  it('getApiStatus returns { locked: false } initially', () => {
    expect(stack.getApiStatus()).toEqual({ locked: false })
  })

  it('setLocked(true) makes getApiStatus return { locked: true }', () => {
    stack.setLocked(true)
    expect(stack.getApiStatus()).toEqual({ locked: true })
  })

  it('setLocked(false) resets locked', () => {
    stack.setLocked(true)
    stack.setLocked(false)
    expect(stack.getApiStatus()).toEqual({ locked: false })
  })
})

describe('getRepoBranches', () => {
  let otomiStack: OtomiStack

  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()

    const { FileStore } = require('./fileStore/file-store')
    otomiStack.fileStore = new FileStore()

    createTestTeam(otomiStack, 'demo', {})

    const codeRepo: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: { name: 'code-1', labels: { 'apl.io/teamId': 'demo' } },
      spec: { gitService: 'gitea', repositoryUrl: 'https://gitea.test.com' },
      status: {},
    }
    otomiStack.fileStore.setTeamResource(codeRepo)

    jest.spyOn(otomiStack, 'getApp').mockReturnValue({ id: 'gitea', values: { enabled: true } } as App)
    jest
      .spyOn(otomiStack, 'getSettings')
      .mockResolvedValue({ cluster: { name: '', provider: 'custom', domainSuffix: 'test.example.com' } })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('should return ["HEAD"] when no codeRepoName is provided', async () => {
    const result = await otomiStack.getRepoBranches('', 'demo')
    expect(result).toEqual(['HEAD'])
  })

  it('should return ["HEAD"] when repo has no repositoryUrl', async () => {
    const codeRepoNoUrl: AplCodeRepoResponse = {
      kind: 'AplTeamCodeRepo',
      metadata: { name: 'no-url-repo', labels: { 'apl.io/teamId': 'demo' } },
      spec: { gitService: 'gitea' } as any,
      status: {},
    }
    otomiStack.fileStore.setTeamResource(codeRepoNoUrl)

    const result = await otomiStack.getRepoBranches('no-url-repo', 'demo')
    expect(result).toEqual(['HEAD'])
  })

  it('should return branches from extractRepositoryRefs', async () => {
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({ git: mockGitInstance, url: 'https://gitea.test.com' })
    ;(extractRepositoryRefs as jest.Mock).mockResolvedValue(['main', 'develop'])

    const result = await otomiStack.getRepoBranches('code-1', 'demo')

    expect(getAuthenticatedGitClient).toHaveBeenCalledWith(
      'https://gitea.test.com',
      'demo',
      'test.example.com',
      expect.anything(),
      undefined,
    )
    expect(extractRepositoryRefs).toHaveBeenCalledWith('https://gitea.test.com', mockGitInstance)
    expect(result).toEqual(['main', 'develop'])
  })

  it('should return [] when extractRepositoryRefs throws', async () => {
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({ git: mockGitInstance, url: 'https://gitea.test.com' })
    ;(extractRepositoryRefs as jest.Mock).mockRejectedValue(new Error('Network error'))

    const result = await otomiStack.getRepoBranches('code-1', 'demo')
    expect(result).toEqual([])
  })

  it('should return [] when getAuthenticatedGitClient throws', async () => {
    ;(getAuthenticatedGitClient as jest.Mock).mockRejectedValue(new Error('Auth failed'))

    const result = await otomiStack.getRepoBranches('code-1', 'demo')
    expect(result).toEqual([])
  })

  it('should clean up the SSH key file after fetching branches', async () => {
    const keyPath = '/tmp/otomi/sshKey-test'
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
      keyPath,
    })
    ;(extractRepositoryRefs as jest.Mock).mockResolvedValue(['main'])
    ;(pathExists as jest.Mock).mockResolvedValue(true)

    await otomiStack.getRepoBranches('code-1', 'demo')

    expect(pathExists).toHaveBeenCalledWith(keyPath)
    expect(unlink).toHaveBeenCalledWith(keyPath)
  })

  it('should clean up the SSH key file if an error is thrown while fetching branches', async () => {
    const keyPath = '/tmp/otomi/sshKey-test'
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
      keyPath,
    })
    ;(extractRepositoryRefs as jest.Mock).mockRejectedValue(new Error('test error'))
    ;(pathExists as jest.Mock).mockResolvedValue(true)

    await otomiStack.getRepoBranches('code-1', 'demo')

    expect(pathExists).toHaveBeenCalledWith(keyPath)
    expect(unlink).toHaveBeenCalledWith(keyPath)
  })
})

describe('getTestRepoConnect', () => {
  let otomiStack: OtomiStack

  beforeEach(async () => {
    otomiStack = new OtomiStack()
    await otomiStack.init()

    const { FileStore } = require('./fileStore/file-store')
    otomiStack.fileStore = new FileStore()

    jest.spyOn(otomiStack, 'getApp').mockReturnValue({ id: 'gitea', values: { enabled: true } } as App)
    jest
      .spyOn(otomiStack, 'getSettings')
      .mockResolvedValue({ cluster: { name: '', provider: 'custom', domainSuffix: 'test.example.com' } })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('should return { status: "success" } when git.listRemote succeeds', async () => {
    const mockGitInstance = { listRemote: jest.fn().mockResolvedValue('') }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
    })

    const result = await otomiStack.getTestRepoConnect('https://gitea.test.com', 'demo', 'my-secret')

    expect(result).toEqual({ status: 'success' })
    expect(mockGitInstance.listRemote).toHaveBeenCalledWith(['https://gitea.test.com'])
  })

  it('should return { status: "failed" } when git.listRemote throws', async () => {
    const mockGitInstance = { listRemote: jest.fn().mockRejectedValue(new Error('Connection refused')) }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
    })

    const result = await otomiStack.getTestRepoConnect('https://gitea.test.com', 'demo', 'my-secret')

    expect(result).toEqual({
      status: 'failed',
      message:
        'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.',
    })
  })

  it('should return { status: "failed" } when getAuthenticatedGitClient throws', async () => {
    ;(getAuthenticatedGitClient as jest.Mock).mockRejectedValue(new Error('Invalid credentials'))

    const result = await otomiStack.getTestRepoConnect('https://gitea.test.com', 'demo', 'my-secret')

    expect(result).toEqual({
      status: 'failed',
      message:
        'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.',
    })
  })

  it('should clean up the SSH key file after testing connection', async () => {
    const keyPath = '/tmp/otomi/sshKey-test'
    const mockGitInstance = { listRemote: jest.fn().mockResolvedValue('') }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
      keyPath,
    })
    ;(pathExists as jest.Mock).mockResolvedValue(true)

    await otomiStack.getTestRepoConnect('https://gitea.test.com', 'demo', 'my-secret')

    expect(pathExists).toHaveBeenCalledWith(keyPath)
    expect(unlink).toHaveBeenCalledWith(keyPath)
  })
})

describe('reloadAfterPublish', () => {
  let root: OtomiStack
  beforeEach(() => {
    root = new OtomiStack()
    const { FileStore } = require('./fileStore/file-store')
    root.fileStore = new FileStore()
    root.fileStore.commitSha = 'loaded'
  })

  test('makes the next sync reload, because the in-memory update can differ from git', () => {
    root.reloadAfterPublish()
    expect(root.fileStore.commitSha).toBeUndefined()
    expect((root as any).syncAgain).toBe(false)
  })

  test('makes a running sync run once more, because loadValues() can drop the published write', () => {
    ;(root as any).syncing = true
    root.reloadAfterPublish()
    expect((root as any).syncAgain).toBe(true)
  })
})

describe('requestSync', () => {
  test('reloads the FileStore when an earlier load failed after the checkout was already updated', async () => {
    const root = new OtomiStack()
    root.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
    root.git.commitSha = 'remote'
    jest.spyOn(root.git, 'isRootClone').mockReturnValue(true)
    const { FileStore } = require('./fileStore/file-store')
    root.fileStore = new FileStore()
    root.fileStore.commitSha = 'old'
    jest.spyOn(require('src/git/connect'), 'default').mockResolvedValue('remote')
    const pull = jest.spyOn(root.git, 'pull')
    const loadValues = jest.spyOn(root, 'loadValues').mockResolvedValue(undefined)

    await root.requestSync()

    expect(pull).not.toHaveBeenCalled()
    expect(loadValues).toHaveBeenCalled()
  })

  describe('one sync at a time', () => {
    let root: OtomiStack
    let syncWithGit: jest.SpyInstance
    beforeEach(() => {
      root = new OtomiStack()
      root.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
      jest.spyOn(root.git, 'isRootClone').mockReturnValue(true)
      syncWithGit = jest.spyOn(root as any, 'syncWithGit')
    })

    test('runs one more pass for all requests during a sync', async () => {
      let finishFirst!: () => void
      syncWithGit.mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)))
      syncWithGit.mockResolvedValue(undefined)
      const first = root.requestSync()
      await root.requestSync()
      await root.requestSync()
      expect(syncWithGit).toHaveBeenCalledTimes(1)
      finishFirst()
      await first
      expect(syncWithGit).toHaveBeenCalledTimes(2)
    })

    test('runs again after a failed sync', async () => {
      syncWithGit.mockRejectedValueOnce(new Error('fetch failed'))
      syncWithGit.mockResolvedValue(undefined)
      await expect(root.requestSync()).rejects.toThrow('fetch failed')
      await root.requestSync()
      expect(syncWithGit).toHaveBeenCalledTimes(2)
    })

    test('only runs on Root', async () => {
      jest.spyOn(root.git, 'isRootClone').mockReturnValue(false)
      await expect(root.requestSync()).rejects.toThrow('Only Root syncs')
    })
  })
})

describe('publishing after a conflict', () => {
  const record = { filePath: 'env/teams/demo/settings.yaml', content: {} } as any
  let session: OtomiStack
  let requestSync: jest.Mock

  beforeEach(() => {
    session = new OtomiStack('editor@example.com', 'session-id')
    session.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
    requestSync = jest.fn().mockResolvedValue(undefined)
    jest.mocked(require('src/middleware').getSessionStack).mockResolvedValue({ requestSync } as any)
  })

  test('syncs Root and still reports the conflict', async () => {
    jest.spyOn(session.git, 'save').mockRejectedValue(new GitConflictError('CONFLICT'))
    await expect(session.doDeployment(record)).rejects.toBeInstanceOf(GitConflictError)
    expect(requestSync).toHaveBeenCalled()
  })

  test('reports the conflict when the sync fails too', async () => {
    jest.spyOn(session.git, 'save').mockRejectedValue(new GitConflictError('CONFLICT'))
    requestSync.mockRejectedValue(new Error('fetch failed'))
    await expect(session.doDeployment(record)).rejects.toBeInstanceOf(GitConflictError)
  })

  test('does not sync on other errors', async () => {
    jest.spyOn(session.git, 'save').mockRejectedValue(new Error('disk full'))
    await expect(session.doDeployment(record)).rejects.toThrow('disk full')
    expect(requestSync).not.toHaveBeenCalled()
  })
})
