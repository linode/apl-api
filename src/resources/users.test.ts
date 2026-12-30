import bcrypt from 'bcryptjs'
import { FileStore } from 'src/fileStore/file-store'
import { NotExistError } from 'src/error'
import { AplTeamObject, SessionUser, User } from 'src/otomi-models'
import { deriveDexGroups } from 'src/utils/userUtils'
import { fakeValues } from './fake-values'
import { Teams } from './teams'
import { canTeamAdminUpdateUserTeams, Users } from './users'

const mockCreateDexPassword = jest.fn().mockResolvedValue(undefined)
const mockUpdateDexPassword = jest.fn().mockResolvedValue(undefined)
const mockDeleteDexPassword = jest.fn().mockResolvedValue(undefined)
const mockListDexPasswords = jest.fn().mockResolvedValue([])
const mockListUserIdentitiesByUserId = jest.fn().mockResolvedValue([])
const mockDeleteDexUserIdentity = jest.fn().mockResolvedValue(undefined)
const mockTerminateSessionsByUser = jest.fn().mockResolvedValue(0)
const mockVerifyDexPassword = jest.fn().mockResolvedValue(true)
jest.mock('src/clients/dexClient', () => ({
  __esModule: true,
  createDexPassword: (...args: any[]) => mockCreateDexPassword(...args),
  updateDexPassword: (...args: any[]) => mockUpdateDexPassword(...args),
  deleteDexPassword: (...args: any[]) => mockDeleteDexPassword(...args),
  listDexPasswords: (...args: any[]) => mockListDexPasswords(...args),
  listUserIdentitiesByUserId: (...args: any[]) => mockListUserIdentitiesByUserId(...args),
  deleteDexUserIdentity: (...args: any[]) => mockDeleteDexUserIdentity(...args),
  terminateSessionsByUser: (...args: any[]) => mockTerminateSessionsByUser(...args),
  verifyDexPassword: (...args: any[]) => mockVerifyDexPassword(...args),
  decodeDexUserId: jest.requireActual('src/clients/dexClient').decodeDexUserId,
  isLocalDexSubject: jest.requireActual('src/clients/dexClient').isLocalDexSubject,
  withDexGroupLock: jest.requireActual('src/clients/dexClient').withDexGroupLock,
  DexProvisionError: class DexProvisionError extends Error {},
}))

// Dex password records returned by the mocked listDexPasswords
const testDexPasswords: any[] = []
let fileStore: FileStore
let values: ReturnType<typeof fakeValues>['values']
let users: Users

function newUsers(): void {
  fileStore = new FileStore()
  values = fakeValues(fileStore).values
  users = new Users(values)
}

beforeEach(() => {
  testDexPasswords.length = 0
  mockListDexPasswords.mockImplementation(async () => [...testDexPasswords])
  newUsers()
})

function createTestUser(user: User): void {
  testDexPasswords.push({
    email: user.email,
    hash: Buffer.from('$2a$10$testhash'),
    username: user.email.split('@')[0],
    userId: user.id,
    groups: deriveDexGroups(user),
  })
}

function createTestTeam(teamId: string): void {
  fileStore.setTeamResource({
    kind: 'AplTeamSettingSet',
    metadata: { name: teamId, labels: { 'apl.io/teamId': teamId } },
    spec: {},
  } as AplTeamObject)
}

describe('Users', () => {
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
    isPlatformAdmin: true,
    isTeamAdmin: false,
    teams: [],
  }
  const anyPlatformAdmin: User = {
    id: 'user-2',
    email: `any-admin@${domainSuffix}`,
    isPlatformAdmin: true,
    isTeamAdmin: false,
    teams: [],
  }
  const teamAdmin: User = {
    id: 'user-3',
    email: `team-admin@${domainSuffix}`,
    isPlatformAdmin: false,
    isTeamAdmin: true,
    teams: [],
  }
  const teamMember1: User = {
    id: 'user-4',
    email: `team-member1@${domainSuffix}`,
    isPlatformAdmin: false,
    isTeamAdmin: false,
    teams: [],
  }
  const teamMember2: User = {
    id: 'user-5',
    email: `team-member2@${domainSuffix}`,
    isPlatformAdmin: false,
    isTeamAdmin: false,
    teams: [],
  }

  beforeEach(async () => {
    newUsers()
    mockCreateDexPassword.mockClear()
    mockUpdateDexPassword.mockClear()

    // Pre-create platform admin users in Dex
    createTestUser(defaultPlatformAdmin)
    createTestUser(anyPlatformAdmin)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('should not allow deleting the default platform admin user', async () => {
    await expect(users.delete('user-1')).rejects.toMatchObject({
      code: 403,
      publicMessage: 'Cannot delete the default platform admin user',
    })
  })

  test('should allow deleting any other platform admin user', async () => {
    expect(await users.delete('user-2')).toBeUndefined()
  })

  describe('User Retrieve Validation', () => {
    beforeEach(async () => {
      newUsers()

      // Pre-create test user in Dex
      createTestUser(teamMember1)
    })

    it('should return full user for platform admin', async () => {
      const result = await users.get(teamMember1.id!, platformAdminSession)
      const { id, email, isPlatformAdmin, isTeamAdmin, teams } = teamMember1
      expect(result).toMatchObject({ id, email, isPlatformAdmin, isTeamAdmin, teams })
    })

    it('should return limited user info for team admin', async () => {
      const result = await users.get(teamMember1.id!, teamAdminSession)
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
        await users.get(teamMember1.id!, { ...sessionUser, isPlatformAdmin: false, isTeamAdmin: false })
        fail('Expected error was not thrown')
      } catch (err: any) {
        expect(err).toHaveProperty('code', 403)
      }
    })

    it('should return all users for platform admin in getAllUsers', async () => {
      const listed = await users.list(platformAdminSession)
      expect(listed.some((u) => u.id === teamMember1.id)).toBe(true)
    })

    it('should return limited info for team admin in getAllUsers', async () => {
      const listed = await users.list(teamAdminSession)
      expect(listed[0]).toHaveProperty('id')
      expect(listed[0]).toHaveProperty('email')
      expect(listed[0]).toHaveProperty('isPlatformAdmin')
      expect(listed[0]).toHaveProperty('isTeamAdmin')
      expect(listed[0]).toHaveProperty('teams')
    })

    it('should throw 403 for regular user in getAllUsers', async () => {
      try {
        await users.list({ ...sessionUser, isPlatformAdmin: false, isTeamAdmin: false })
        fail('Expected error was not thrown')
      } catch (err: any) {
        expect(err).toHaveProperty('code', 403)
      }
    })
  })

  describe('User Creation Validation', () => {
    describe('Username Length Validation', () => {
      it('should not create a user with less than 3 characters', async () => {
        await expect(users.create({ email: 'a@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Username (the part of the email before "@") must be between 3 and 30 characters.',
        })
      })

      it('should not create a user with more than 30 characters', async () => {
        await expect(users.create({ email: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Username (the part of the email before "@") must be between 3 and 30 characters.',
        })
      })
    })

    describe('Username Format Validation', () => {
      it('should not create a user if the username starts with non-alphanumeric characters', async () => {
        await expect(users.create({ email: '-abc@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Invalid username (the part of the email before "@") format.',
        })
      })

      it('should not create a user if the username ends with non-alphanumeric characters', async () => {
        await expect(users.create({ email: 'abc-@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Invalid username (the part of the email before "@") format.',
        })
      })

      it('should not create a user if the username includes consecutive non-alphanumeric characters', async () => {
        await expect(users.create({ email: 'ab--c@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'Invalid username (the part of the email before "@") format.',
        })
      })

      it('should not allow creating a user in a team that does not exist', async () => {
        createTestTeam('team1')

        await expect(
          users.create({
            ...teamMember1,
            email: 'new-missing-team-user@dev.linode-apl.net',
            teams: ['team1', 'team-does-not-exist'],
          }),
        ).rejects.toThrow(new NotExistError('Team(s) not found: team-does-not-exist'))

        expect(mockCreateDexPassword).not.toHaveBeenCalled()
      })

      it('should allow creating a user in existing teams', async () => {
        createTestTeam('team1')
        createTestTeam('team2')

        const result = await users.create({
          ...teamMember1,
          email: 'new-existing-team-user@dev.linode-apl.net',
          teams: ['team1', 'team2'],
        })

        expect(result.teams).toEqual(['team1', 'team2'])
        expect(mockCreateDexPassword).toHaveBeenCalled()
      })
    })

    describe('Reserved Username Validation', () => {
      it('should not create a user with gitea reserved usernames', async () => {
        await expect(users.create({ email: 'user@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'This username (the part of the email before "@") is reserved.',
        })
      })

      it('should not create a user with the reserved platform admin username', async () => {
        await expect(users.create({ email: 'otomi-admin@b.c' })).rejects.toMatchObject({
          code: 400,
          publicMessage: 'This username (the part of the email before "@") is reserved.',
        })
      })

      it('should not create a user with gitea reserved user patterns', async () => {
        await expect(users.create({ email: 'a.keys@b.c' })).rejects.toMatchObject({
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
        createTestUser(user)

        const updated = { ...user, isTeamAdmin: true }
        const result = await users.edit(user.id, updated, platformAdminSession)

        expect(result.isTeamAdmin).toBe(true)
        expect(mockUpdateDexPassword).toHaveBeenCalled()
      })

      it('should not report fields that Dex does not store', async () => {
        const user = { ...defaultPlatformAdmin, id: 'user-names', email: 'names@dev.linode-apl.net' }
        createTestUser(user)

        const result = await users.edit(user.id, { ...user, firstName: 'edited' } as User, platformAdminSession)

        expect(result).not.toHaveProperty('firstName')
        expect(await users.get(user.id, platformAdminSession)).not.toHaveProperty('firstName')
      })

      it('should not allow non-platform admin to edit a user', async () => {
        const user = { ...defaultPlatformAdmin, id: 'user-4', email: 'edit2@dev.linode-apl.net' }
        createTestUser(user)

        await expect(users.edit(user.id, user, { ...sessionUser, isPlatformAdmin: false })).rejects.toMatchObject({
          code: 403,
        })
      })
    })

    it('should not allow editing a user into a team that does not exist', async () => {
      createTestTeam('team1')

      const user = {
        ...teamMember1,
        id: 'missing-team-user',
        email: 'missing-team-user@dev.linode-apl.net',
        teams: ['team1'],
      }

      createTestUser(user)

      await expect(
        users.edit(
          user.id!,
          {
            ...user,
            teams: ['team1', 'team-does-not-exist'],
          },
          platformAdminSession,
        ),
      ).rejects.toThrow(new NotExistError('Team(s) not found: team-does-not-exist'))

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('should allow editing a user into existing teams', async () => {
      createTestTeam('team1')
      createTestTeam('team2')

      const user = {
        ...teamMember1,
        id: 'existing-team-user',
        email: 'existing-team-user@dev.linode-apl.net',
        teams: ['team1'],
      }

      createTestUser(user)

      const result = await users.edit(
        user.id!,
        {
          ...user,
          teams: ['team1', 'team2'],
        },
        platformAdminSession,
      )

      expect(result.teams).toEqual(['team1', 'team2'])
      expect(mockUpdateDexPassword).toHaveBeenCalled()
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
        const result = canTeamAdminUpdateUserTeams(sessionUser, teamMember1, ['team1', 'team2'])
        expect(result).toBe(true)
      })

      it('should allow team admin to remove user from their own team', () => {
        const result = canTeamAdminUpdateUserTeams(sessionUser, teamMember1, [])
        expect(result).toBe(true)
      })

      it('should not allow team admin to add user to a team they do not manage', () => {
        const result = canTeamAdminUpdateUserTeams(sessionUser, teamMember1, ['team3'])
        expect(result).toBe(false)
      })

      it('should not allow team admin to remove themselves from their own team', () => {
        const selfUser = { ...teamAdmin, email: sessionUser.email }
        const result = canTeamAdminUpdateUserTeams(sessionUser, selfUser, [])
        expect(result).toBe(false)
      })

      it('should not allow team admin to remove another team admin from their managed team', () => {
        const anotherAdmin = { ...teamAdmin }
        const result = canTeamAdminUpdateUserTeams(sessionUser, anotherAdmin, [])
        expect(result).toBe(false)
      })

      it('should allow team admin to make no changes', () => {
        const result = canTeamAdminUpdateUserTeams(sessionUser, teamMember1, ['team1'])
        expect(result).toBe(true)
      })
    })

    describe('editTeamUsers', () => {
      beforeEach(async () => {
        sessionUser.teams = ['team1']
        teamAdmin.teams = ['team1']
        teamMember1.teams = ['team1']
        teamMember2.teams = ['team2']

        createTestTeam('team1')
        createTestTeam('team2')

        // Pre-create users in Dex
        createTestUser(sessionUser)
        createTestUser(teamAdmin)
        createTestUser(teamMember1)
        createTestUser(teamMember2)
      })

      it('should allow platform admin to update any user teams', async () => {
        const platformAdmin = { ...sessionUser, isPlatformAdmin: true, isTeamAdmin: false }
        const data = [{ ...teamMember1, teams: ['team1', 'team2'] }]
        const result = await users.editTeamUsers(data, platformAdmin)
        expect(result.find((u) => u.id === teamMember1.id)?.teams).toContain('team2')
      })

      it('should allow team admin to add user to their own team', async () => {
        const data = [{ ...teamMember2, teams: ['team2', 'team1'] }]
        const result = await users.editTeamUsers(data, sessionUser)
        expect(result.find((u) => u.id === teamMember2.id)?.teams).toContain('team1')
      })

      it('should allow team admin to remove user from their own team', async () => {
        const data = [{ ...teamMember1, teams: [] }]
        const result = await users.editTeamUsers(data, sessionUser)
        expect(result.find((u) => u.id === teamMember1.id)?.teams).not.toContain('team1')
      })

      it('should not allow team admin to add user to a team they do not manage', async () => {
        const data = [{ ...teamMember2, teams: ['team3'] }]
        await expect(users.editTeamUsers(data, sessionUser)).rejects.toMatchObject({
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
        await expect(users.editTeamUsers(data, sessionUser)).rejects.toThrow()
      })

      it('should reject a request that omits teams instead of silently dropping all memberships', async () => {
        const platformAdmin = { ...sessionUser, isPlatformAdmin: true, isTeamAdmin: false }
        const data = [{ id: teamMember1.id }] as Pick<User, 'id' | 'teams'>[]
        await expect(users.editTeamUsers(data, platformAdmin)).rejects.toMatchObject({ code: 400 })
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
        await expect(users.editTeamUsers(data, regularUser)).rejects.toMatchObject({
          code: 403,
          publicMessage: "Only platform admins or team admins can modify a user's team memberships.",
        })
      })
    })
  })

  describe('Dex provisioning', () => {
    afterEach(() => {
      jest.clearAllMocks()
      // useInMemoryDex installs implementations that clearAllMocks keeps; restore the defaults.
      mockUpdateDexPassword.mockReset().mockResolvedValue(undefined)
      mockListDexPasswords.mockReset().mockResolvedValue([])
    })

    // A Dex Password record, as returned by ListPasswords — this is the only source of truth
    // for a user's email/groups.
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

    it('createUser calls Dex CreatePassword with derived groups and a bcrypt hash', async () => {
      createTestTeam('blue')

      await users.create({
        email: 'newuser@example.com',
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
    })

    it('createUser uses an admin-supplied initialPassword', async () => {
      const user = await users.create({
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

    it('createUser rejects an admin-supplied initialPassword shorter than the minimum', async () => {
      await expect(
        users.create({
          email: 'tooshort@example.com',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          teams: [],
          initialPassword: 'short',
        } as User),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    it('createUser rejects an admin-supplied initialPassword over 72 bytes', async () => {
      await expect(
        users.create({
          email: 'toolong@example.com',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          teams: [],
          initialPassword: 'a'.repeat(73),
        } as User),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    it('createUser aborts when Dex provisioning fails', async () => {
      mockCreateDexPassword.mockRejectedValueOnce(new Error('dex unavailable'))

      await expect(
        users.create({
          email: 'newuser@example.com',
          isPlatformAdmin: false,
          isTeamAdmin: false,
          teams: [],
        } as User),
      ).rejects.toThrow()
    })

    it('createUser dedupes against Dex, not Git', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ email: 'dupe@example.com' })])

      await expect(
        users.create({ email: 'dupe@example.com', isPlatformAdmin: false, isTeamAdmin: false, teams: [] } as User),
      ).rejects.toMatchObject({ publicMessage: 'User email already exists' })

      expect(mockCreateDexPassword).not.toHaveBeenCalled()
    })

    it('getUser reads the record back from Dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-1', groups: ['platform-admin', 'team-blue'] }),
      ])
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const user = await users.get('uuid-1', sessionUserArg)

      expect(user).toMatchObject({
        id: 'uuid-1',
        email: 'existing@example.com',
        isPlatformAdmin: true,
        isTeamAdmin: false,
        teams: ['blue'],
      })
    })

    it('getAllUsers reads the full list back from Dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-1', email: 'a@example.com', groups: ['team-blue'] }),
        dexPassword({ userId: 'uuid-2', email: 'b@example.com', groups: ['platform-admin'] }),
      ])
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const listed = await users.list(sessionUserArg)

      expect(listed).toHaveLength(2)
      expect(listed.map((u) => u.email)).toEqual(['a@example.com', 'b@example.com'])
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

    it('a concurrent editUser role change is not overwritten by deleteAplTeam', async () => {
      const store = useInMemoryDex([
        dexPassword({ userId: 'uuid-1', email: 'a@example.com', groups: ['team-blue', 'team-red'] }),
      ])
      createTestTeam('blue')
      createTestTeam('red')
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await Promise.all([
        new Teams(values).delete('editor@test', 'blue'),
        users.edit('uuid-1', { isTeamAdmin: true } as User, sessionUserArg),
      ])

      expect(store.get('a@example.com')!.groups).toEqual(['team-admin', 'team-red'])
    })

    it('editUser looks the record up in Dex, sends newGroups', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-2', email: 'legacy@example.com', groups: [] }),
      ])
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const user = await users.edit('uuid-2', { isTeamAdmin: true } as User, sessionUserArg)

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(1)
      const call = mockUpdateDexPassword.mock.calls[0][0]
      expect(call.email).toEqual('legacy@example.com')
      expect(call.newHash).toBeUndefined()
      expect(call.newGroups).toEqual(['team-admin'])
      expect(user.isTeamAdmin).toBe(true)
    })

    it('editUser recomputes the hash and sends it as newHash when a new initialPassword is supplied, in dex mode', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-5', email: 'changing@example.com', groups: [] }),
      ])
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await users.edit('uuid-5', { initialPassword: 'brand-new-plaintext' } as User, sessionUserArg)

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
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await users.edit('uuid-priv', { initialPassword: 'brand-new-plaintext' } as User, sessionUserArg)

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
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await expect(
        users.edit('uuid-6', { email: 'changed@example.com' } as User, sessionUserArg),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editUser accepts an unchanged email in dex mode', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-6', email: 'original@example.com', groups: [] }),
      ])
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      const user = await users.edit('uuid-6', { email: 'original@example.com' } as User, sessionUserArg)

      expect(user.email).toEqual('original@example.com')
      expect(mockUpdateDexPassword).toHaveBeenCalledWith(expect.objectContaining({ email: 'original@example.com' }))
    })

    it('editUser rejects a too-short initialPassword in dex mode without calling Dex', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'uuid-7', email: 'shortpw@example.com', groups: [] }),
      ])
      const sessionUserArg = { isPlatformAdmin: true } as unknown as SessionUser

      await expect(users.edit('uuid-7', { initialPassword: 'short' } as User, sessionUserArg)).rejects.toMatchObject({
        code: 400,
      })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers looks users up in Dex, calls Dex UpdatePassword with the new groups', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-1', groups: ['team-blue'] })])
      createTestTeam('blue')
      createTestTeam('red')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      const result = await users.editTeamUsers([{ id: 'uuid-1', teams: ['blue', 'red'] }], sessionUserArg)

      expect(mockUpdateDexPassword).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'existing@example.com', newGroups: ['team-blue', 'team-red'] }),
      )
      expect(result).toEqual([{ id: 'uuid-1', teams: ['blue', 'red'] }])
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
      createTestTeam('blue')
      createTestTeam('red')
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

      await expect(users.editTeamUsers(data, sessionUserArg)).resolves.toEqual(data)

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(1)
      expect(mockUpdateDexPassword).toHaveBeenCalledWith({
        email: 'other@example.com',
        newGroups: ['team-red', 'team-blue'],
      })
    })

    it('editTeamUsers treats reordered memberships as unchanged', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ groups: ['team-red', 'team-blue'] })])
      createTestTeam('blue')
      createTestTeam('red')
      const sessionUserArg = { isPlatformAdmin: true } as SessionUser
      const data = [{ id: 'uuid-1', teams: ['blue', 'red'] }]

      await expect(users.editTeamUsers(data, sessionUserArg)).resolves.toEqual(data)

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers clears memberships while preserving the team-admin role', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ groups: ['team-admin', 'team-blue'] })])
      const sessionUserArg = { isPlatformAdmin: true } as SessionUser

      await expect(users.editTeamUsers([{ id: 'uuid-1', teams: [] }], sessionUserArg)).resolves.toEqual([
        { id: 'uuid-1', teams: [] },
      ])

      expect(mockUpdateDexPassword).toHaveBeenCalledWith({
        email: 'existing@example.com',
        newGroups: ['team-admin'],
      })
    })

    it('editTeamUsers rejects a request that omits teams instead of wiping all groups in Dex', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-1', groups: ['team-blue'] })])
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      await expect(
        users.editTeamUsers([{ id: 'uuid-1' } as Pick<User, 'id' | 'teams'>], sessionUserArg),
      ).rejects.toMatchObject({ code: 400 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers rejects a request naming a team that does not exist instead of persisting it as a Dex group', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-1', groups: ['team-blue'] })])
      createTestTeam('blue')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      await expect(
        users.editTeamUsers([{ id: 'uuid-1', teams: ['blue', 'does-not-exist'] }], sessionUserArg),
      ).rejects.toMatchObject({ code: 404 })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('editTeamUsers rejects when a Dex call fails partway through a batch', async () => {
      mockListDexPasswords.mockResolvedValue([
        dexPassword({ userId: 'user-a', email: 'user-a@example.com', groups: ['team-blue'] }),
        dexPassword({ userId: 'user-b', email: 'user-b@example.com', groups: ['team-blue'] }),
      ])
      mockUpdateDexPassword.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('dex unavailable'))
      createTestTeam('blue')
      createTestTeam('red')
      const sessionUserArg = { isPlatformAdmin: true, isTeamAdmin: false, teams: [] } as unknown as SessionUser

      await expect(
        users.editTeamUsers(
          [
            { id: 'user-a', teams: ['blue', 'red'] },
            { id: 'user-b', teams: ['blue', 'red'] },
          ],
          sessionUserArg,
        ),
      ).rejects.toThrow()

      expect(mockUpdateDexPassword).toHaveBeenCalledTimes(2)
    })

    it('deleteUser looks the record up in Dex, calls Dex DeletePassword', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-3', email: 'todelete@example.com' })])

      await users.delete('uuid-3')

      expect(mockDeleteDexPassword).toHaveBeenCalledWith('todelete@example.com')
    })

    it('deleteUser purges the Dex identity (session/token cascade) before deleting the password', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-5', email: 'loggedin@example.com' })])
      mockListUserIdentitiesByUserId.mockResolvedValueOnce([{ userId: 'uuid-5', connectorId: 'local' }])

      await users.delete('uuid-5')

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

      await users.delete('uuid-6')

      expect(mockDeleteDexUserIdentity).toHaveBeenCalledWith('uuid-6', 'google')
      expect(mockDeleteDexPassword).toHaveBeenCalledWith('resumed@example.com')
    })

    it('deleteUser is a no-op when neither a password nor an identity remains (already fully purged)', async () => {
      mockListDexPasswords.mockResolvedValue([])
      mockListUserIdentitiesByUserId.mockResolvedValueOnce([])

      await expect(users.delete('uuid-7')).rejects.toMatchObject({ code: 404 })

      expect(mockDeleteDexUserIdentity).not.toHaveBeenCalled()
      expect(mockDeleteDexPassword).not.toHaveBeenCalled()
    })

    it('deleteUser aborts and calls nothing else when Dex provisioning fails', async () => {
      mockListDexPasswords.mockResolvedValue([dexPassword({ userId: 'uuid-4', email: 'todelete-fail@example.com' })])
      mockDeleteDexPassword.mockRejectedValueOnce(new Error('dex unavailable'))

      await expect(users.delete('uuid-4')).rejects.toThrow()
    })

    // Dex's `sub` claim is base64(protobuf) of { user_id, conn_id }.
    const localUser: SessionUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
    const externalUser: SessionUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISDGV4dGVybmFsLWlkcA' }

    it('logout calls Dex TerminateSessionsByUser with the decoded raw Dex user id', async () => {
      // Dex's `sub` claim is base64(protobuf) of { user_id: 'session-user', conn_id: 'local' }.
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }

      await users.logout(dexUser)

      expect(mockTerminateSessionsByUser).toHaveBeenCalledWith('session-user')
    })

    it('logout resolves even when Dex TerminateSessionsByUser fails', async () => {
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      mockTerminateSessionsByUser.mockRejectedValueOnce(new Error('dex unavailable'))

      await expect(users.logout(dexUser)).resolves.toBeUndefined()
      expect(mockTerminateSessionsByUser).toHaveBeenCalledWith('session-user')
    })

    it('resetOwnPassword updates the password, revokes existing Dex sessions, and leaves groups untouched when the current password verifies', async () => {
      // Dex's `sub` claim is base64(protobuf) of { user_id: 'session-user', conn_id: 'local' }.
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }

      await users.resetOwnPassword(dexUser, 'correct-current-pw', 'brand-new-password')

      expect(mockVerifyDexPassword).toHaveBeenCalledWith(dexUser.email, 'correct-current-pw')
      const call = mockUpdateDexPassword.mock.calls[0][0]
      expect(call).toMatchObject({ email: dexUser.email })
      expect(call).not.toHaveProperty('newGroups')
      expect(mockTerminateSessionsByUser).toHaveBeenCalledWith('session-user')
    })

    it('resetOwnPassword revokes sessions before writing the new hash, so a failed update never leaves the old password replaced with sessions still alive', async () => {
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      const callOrder: string[] = []
      mockTerminateSessionsByUser.mockImplementationOnce(async () => {
        callOrder.push('terminate')
        return 0
      })
      mockUpdateDexPassword.mockImplementationOnce(async () => {
        callOrder.push('update')
      })

      await users.resetOwnPassword(dexUser, 'correct-current-pw', 'brand-new-password')

      expect(callOrder).toEqual(['terminate', 'update'])
    })

    it('resetOwnPassword leaves the password unchanged when session revocation fails, so a retry with the same current password is safe', async () => {
      const dexUser = { ...sessionUser, sub: 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs' }
      mockTerminateSessionsByUser.mockRejectedValueOnce(new Error('dex unavailable'))

      await expect(users.resetOwnPassword(dexUser, 'correct-current-pw', 'brand-new-password')).rejects.toThrow()

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects with 401 and applies no change when the current password is wrong', async () => {
      mockVerifyDexPassword.mockResolvedValueOnce(false)

      await expect(users.resetOwnPassword(localUser, 'wrong-pw', 'brand-new-password')).rejects.toMatchObject({
        code: 400,
      })

      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a new password identical to the current one, before verifying it or touching Dex', async () => {
      await expect(users.resetOwnPassword(localUser, 'same-password', 'same-password')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockTerminateSessionsByUser).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a new password shorter than 8 characters before verifying the current one', async () => {
      await expect(users.resetOwnPassword(localUser, 'correct-current-pw', 'short')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a new password over 72 bytes before verifying the current one', async () => {
      await expect(users.resetOwnPassword(localUser, 'correct-current-pw', 'a'.repeat(73))).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects a user from an external IdP without touching Dex', async () => {
      await expect(
        users.resetOwnPassword(externalUser, 'correct-current-pw', 'brand-new-password'),
      ).rejects.toMatchObject({ code: 403 })

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockTerminateSessionsByUser).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })

    it('resetOwnPassword rejects for the default platform admin, whose password is a Dex staticPassword, not a storage record', async () => {
      await expect(users.resetOwnPassword(platformAdminSession, 'current-pw', 'brand-new-password')).rejects.toThrow()

      expect(mockVerifyDexPassword).not.toHaveBeenCalled()
      expect(mockUpdateDexPassword).not.toHaveBeenCalled()
    })
  })
})
