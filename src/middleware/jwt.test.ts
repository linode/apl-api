import { DEX_NO_GROUPS_SENTINEL } from 'src/clients/dexConstants'
import { JWT } from 'src/otomi-models'
import { getUser } from './jwt'

const email = 'test@user.net'
const platformAdminGroups = ['platform-admin', 'all-teams-admin']
const teamAdminGroups = ['team-admin']
const teamMemberGroups = ['team-member']
const multiTeamGroups = ['team-team1', 'team-team2']
const multiTeamUser = ['team1', 'team2']
const platformAdminJWT: JWT = {
  email,
  groups: platformAdminGroups,
  sub: 'mock-sub-value',
}
const teamAdminJWT: JWT = { ...platformAdminJWT, groups: teamAdminGroups }
const teamMemberJWT: JWT = { ...platformAdminJWT, groups: teamMemberGroups }
const multiTeamJWT: JWT = { ...platformAdminJWT, groups: multiTeamGroups }
const noGroupsJWT: JWT = { ...platformAdminJWT, groups: [DEX_NO_GROUPS_SENTINEL] }

describe('JWT claims mapping', () => {
  test('A user in either platform-admin or all-teams-admin group should get platformAdmin role and have isPlatformAdmin', () => {
    const user = getUser(platformAdminJWT, [])
    expect(user.isPlatformAdmin).toBeTruthy()
  })

  test('The auth_time of the token is kept on the session user', () => {
    const user = getUser({ ...platformAdminJWT, authTime: 1764590000 }, [])
    expect(user.authTime).toBe(1764590000)
  })

  test('A user in team-admin group should get teamAdmin role and have isTeamAdmin', () => {
    const user = getUser(teamAdminJWT, [])
    expect(user.isTeamAdmin).toBeTruthy()
  })

  test('A user in team-member group should get teamMember role and not have either isPlatformAdmin or isTeamAdmin', () => {
    const user = getUser(teamMemberJWT, [])
    expect(user.isPlatformAdmin).toBeFalsy()
    expect(user.isTeamAdmin).toBeFalsy()
  })

  test('Dex no-groups sentinel grants no role and no team membership', () => {
    const user = getUser(noGroupsJWT, [])
    expect(user.roles).toEqual([])
    expect(user.teams).toEqual([])
    expect(user.isPlatformAdmin).toBeFalsy()
    expect(user.isTeamAdmin).toBeFalsy()
  })

  test('Multiple team groups should result in the same amount of teams existing', async () => {
    const user = getUser(multiTeamJWT, multiTeamUser)
    expect(user.teams).toEqual(multiTeamUser)
    expect(user.isPlatformAdmin).toBeFalsy()
  })

  test("Non existing team groups should not be added to the user's list of teams", async () => {
    const user = getUser({ ...multiTeamJWT, groups: [...multiTeamGroups, 'team-nonexist'] }, multiTeamUser)
    expect(user.teams).toEqual(multiTeamUser)
    expect(user.isPlatformAdmin).toBeFalsy()
  })
})
