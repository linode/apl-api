import Debug from 'debug'
import { generate as generatePassword } from 'generate-password'
import { isEqual, pick } from 'lodash'
import {
  createDexPassword,
  decodeDexUserId,
  deleteDexPassword,
  deleteDexUserIdentity,
  DexProvisionError,
  isLocalDexSubject,
  listDexPasswords,
  listUserIdentitiesByUserId,
  Password,
  terminateSessionsByUser,
  updateDexPassword,
  verifyDexPassword,
  withDexGroupLock,
} from 'src/clients/dexClient'
import { AlreadyExists, BadRequestError, ForbiddenError, HttpError, NotExistError } from 'src/error'
import { SessionUser, User } from 'src/otomi-models'
import { hashPassword } from 'src/utils/passwordUtils'
import { deriveDexGroups, dexPasswordToUser, isValidUsername } from 'src/utils/userUtils'
import { cleanEnv, DEFAULT_PLATFORM_ADMIN_EMAIL } from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'
import { v4 as uuidv4 } from 'uuid'

const debug = Debug('otomi:resources:users')
const env = cleanEnv({ DEFAULT_PLATFORM_ADMIN_EMAIL })

const MIN_PASSWORD_LENGTH = 8
// bcrypt only reads the first 72 bytes.
const MAX_PASSWORD_BYTES = 72

type TeamMembership = Pick<User, 'id' | 'teams'>

function assertPasswordLength(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new HttpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  if (Buffer.byteLength(password, 'utf-8') > MAX_PASSWORD_BYTES) {
    throw new HttpError(400, `Password must be at most ${MAX_PASSWORD_BYTES} bytes.`)
  }
}

function initialPassword(supplied?: string): string {
  if (!supplied) {
    return generatePassword({
      length: 16,
      numbers: true,
      symbols: '!@#$%&*',
      lowercase: true,
      uppercase: true,
      strict: true,
    })
  }
  assertPasswordLength(supplied)
  return supplied
}

function forSession(user: User, sessionUser: SessionUser): User {
  if (sessionUser.isPlatformAdmin) return user
  if (sessionUser.isTeamAdmin) {
    const { id, email, isPlatformAdmin, isTeamAdmin, teams } = user
    return { id, email, isPlatformAdmin, isTeamAdmin, teams } as User
  }
  throw new ForbiddenError()
}

/** Team admins may only change memberships of the teams they manage, and can't remove themselves or other team admins. */
export function canTeamAdminUpdateUserTeams(sessionUser: SessionUser, existingUser: User, updatedUserTeams: string[]) {
  if (!sessionUser.isTeamAdmin) return false

  const sessionUserTeams = new Set(sessionUser.teams)
  const oldTeams = new Set(existingUser.teams)
  const newTeams = new Set(updatedUserTeams)
  const addedTeams = [...newTeams].filter((team) => !oldTeams.has(team))
  const removedTeams = [...oldTeams].filter((team) => !newTeams.has(team))

  if (![...addedTeams, ...removedTeams].every((team) => sessionUserTeams.has(team))) return false
  const removesAdmin = existingUser.email === sessionUser.email || existingUser.isTeamAdmin
  return !(removesAdmin && removedTeams.some((team) => sessionUserTeams.has(team)))
}

function assertCanUpdateUserTeams(sessionUser: SessionUser, existingUser: User, newTeams: string[]): void {
  if (!sessionUser.isPlatformAdmin && !canTeamAdminUpdateUserTeams(sessionUser, existingUser, newTeams)) {
    throw new ForbiddenError(
      'Team admins are permitted to add or remove users only within the teams they manage. However, they cannot remove themselves or other team admins from those teams.',
    )
  }
}

/** Users are stored in Dex, not in the Values Repository. Only the team names are read from it. */
export class Users {
  constructor(private values: ValuesRepository) {}

  async list(sessionUser: SessionUser): Promise<User[]> {
    return (await listDexPasswords()).map((password) => forSession(dexPasswordToUser(password), sessionUser))
  }

  async get(id: string, sessionUser: SessionUser): Promise<User> {
    const { user } = await this.lookup(id)
    return forSession(user, sessionUser)
  }

  async create(data: User): Promise<User> {
    const { valid, error } = isValidUsername(data.email.split('@')[0])
    if (!valid) throw new HttpError(400, error as string)

    const password = initialPassword(data.initialPassword)
    // Only fields Dex stores, so the response matches a later GET.
    const user: User = {
      ...pick(data, ['email', 'isPlatformAdmin', 'isTeamAdmin', 'teams']),
      id: uuidv4(),
      initialPassword: password,
    }
    this.assertTeamsExist(user)
    if ((await listDexPasswords()).some((p) => p.email === user.email)) {
      throw new AlreadyExists('User email already exists')
    }

    await createDexPassword({
      id: user.id as string,
      email: user.email,
      passwordHash: await hashPassword(password),
      username: user.email.split('@')[0],
      groups: deriveDexGroups(user),
    })
    return user
  }

  async edit(id: string, data: User, sessionUser: SessionUser): Promise<User> {
    if (!sessionUser.isPlatformAdmin) throw new ForbiddenError('Only platform admins can modify user details.')
    return withDexGroupLock(() => this.editLocked(id, data))
  }

  async delete(id: string): Promise<void> {
    // Deleting an identity cascades to its password record, so on retry the password may
    // already be gone. Look up both instead of gating on the password alone.
    const [passwords, identities] = await Promise.all([listDexPasswords(), listUserIdentitiesByUserId(id)])
    const email = passwords.find((p) => p.userId === id)?.email ?? identities[0]?.email
    if (!email) throw new NotExistError(`User ${id} not found`)
    if (email === env.DEFAULT_PLATFORM_ADMIN_EMAIL) {
      throw new ForbiddenError('Cannot delete the default platform admin user')
    }
    for (const identity of identities) {
      await deleteDexUserIdentity(identity.userId, identity.connectorId)
    }
    await deleteDexPassword(email)
  }

  async editTeamUsers(data: TeamMembership[], sessionUser: SessionUser): Promise<TeamMembership[]> {
    if (!sessionUser.isPlatformAdmin && !sessionUser.isTeamAdmin) {
      throw new ForbiddenError("Only platform admins or team admins can modify a user's team memberships.")
    }
    return withDexGroupLock(async () => {
      const passwords = await listDexPasswords()
      const updated: TeamMembership[] = []
      for (const membership of data) {
        updated.push(await this.updateTeams(membership, sessionUser, passwords))
      }
      return updated
    })
  }

  async logout(user: SessionUser): Promise<void> {
    if (!user.sub) return
    try {
      await terminateSessionsByUser(decodeDexUserId(user.sub))
    } catch (err) {
      const cause = err instanceof DexProvisionError ? err.cause : err
      debug(`Dex TerminateSessionsByUser failed for ${user.sub}: ${cause}`)
    }
  }

  async resetOwnPassword(user: SessionUser, currentPassword: string, newPassword: string): Promise<void> {
    if (user.email === env.DEFAULT_PLATFORM_ADMIN_EMAIL) {
      throw new ForbiddenError(
        "The default platform admin's password is managed via cluster configuration and cannot be reset here.",
      )
    }
    if (!user.sub) throw new DexProvisionError('Session has no Dex subject; cannot revoke existing sessions.')
    // The password is looked up by email, which an external user can share with a local account.
    if (!isLocalDexSubject(user.sub)) {
      throw new ForbiddenError('Your password is managed by an external identity provider and cannot be reset here.')
    }
    if (newPassword === currentPassword) throw new BadRequestError('New password must differ from the current one.')
    assertPasswordLength(newPassword)
    if (!(await verifyDexPassword(user.email, currentPassword))) {
      throw new BadRequestError('Current password is incorrect.')
    }
    // Revoke before writing the new hash: if this fails, the old password is still valid and the
    // caller can safely retry. Reversing the order would let a failed write-after-revoke leave the
    // password changed with sessions still alive, with no safe way for the caller to retry.
    await terminateSessionsByUser(decodeDexUserId(user.sub))
    await updateDexPassword({ email: user.email, newHash: await hashPassword(newPassword) })
  }

  private async lookup(id: string): Promise<{ match: Password; user: User }> {
    const match = (await listDexPasswords()).find((p) => p.userId === id)
    if (!match) throw new NotExistError(`User ${id} not found`)
    return { match, user: dexPasswordToUser(match) }
  }

  private async editLocked(id: string, data: User): Promise<User> {
    const { match, user: existingUser } = await this.lookup(id)
    // email is immutable in Dex
    if (data.email !== undefined && data.email !== existingUser.email) {
      throw new BadRequestError('User email cannot be changed.')
    }
    // groups are merged individually so an omitted field is kept, not wiped.
    const user: User = {
      ...existingUser,
      id,
      email: existingUser.email,
      isPlatformAdmin: data.isPlatformAdmin ?? existingUser.isPlatformAdmin,
      isTeamAdmin: data.isTeamAdmin ?? existingUser.isTeamAdmin,
      teams: data.teams ?? existingUser.teams,
    }
    this.assertTeamsExist(user)
    if (data.initialPassword) assertPasswordLength(data.initialPassword)
    // A hash is only recomputed when the caller supplied a new password.
    const newHash = data.initialPassword ? await hashPassword(data.initialPassword) : undefined
    await updateDexPassword({ email: match.email, newHash, newGroups: deriveDexGroups(user) })
    return user
  }

  private async updateTeams(
    membership: TeamMembership,
    sessionUser: SessionUser,
    passwords: Password[],
  ): Promise<TeamMembership> {
    if (!membership.id) throw new NotExistError(`User id is required`)
    if (!membership.teams) throw new BadRequestError(`User teams is required`)
    const match = passwords.find((p) => p.userId === membership.id)
    if (!match) throw new NotExistError(`User not found`)

    const existingUser = dexPasswordToUser(match)
    assertCanUpdateUserTeams(sessionUser, existingUser, membership.teams)
    const updatedUser: User = { ...existingUser, teams: membership.teams }
    this.assertTeamsExist(updatedUser)
    // Unchanged records may include the read-only static bootstrap admin.
    if (!isEqual(new Set(existingUser.teams), new Set(updatedUser.teams))) {
      const newGroups = deriveDexGroups(updatedUser)
      await updateDexPassword({ email: match.email, newGroups })
      match.groups = newGroups
    }
    return { id: updatedUser.id!, teams: updatedUser.teams || [] }
  }

  private assertTeamsExist(user: User): void {
    const teamIds = new Set(this.values.getTeamIds())
    const missing = (user.teams ?? []).filter((teamId) => !teamIds.has(teamId))
    if (missing.length > 0) throw new NotExistError(`Team(s) not found: ${missing.join(', ')}`)
  }
}
