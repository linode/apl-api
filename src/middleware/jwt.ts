/* eslint-disable no-param-reassign */
import Debug from 'debug'
import { RequestHandler } from 'express'
import { DEX_NO_GROUPS_SENTINEL } from 'src/clients/dexConstants'
import { verifyJwt } from 'src/jwt-verification'
import { getMockEmail, getMockGroups } from 'src/mocks'
import { JWT, OpenApiRequestExt, SessionUser } from 'src/otomi-models'
import { cleanEnv } from 'src/validators'
import { resources } from 'src/resources'

const debug = Debug('otomi:jwt-middleware')

const env = cleanEnv({})

/** Team groups only count for teams that exist: users can be in a team-* group before its team is created. */
export function getUser(user: JWT, teamIds: string[]): SessionUser {
  const sessionUser: SessionUser = {
    ...user,
    teams: [],
    roles: [],
    isPlatformAdmin: false,
    isTeamAdmin: false,
    authz: {},
  }
  // Dex gives groups, not roles, so map group names to roles
  user?.groups?.forEach((group) => {
    // Dex placeholder for "no groups" (see DEX_NO_GROUPS_SENTINEL) - carries no role or team.
    if (group === DEX_NO_GROUPS_SENTINEL) return
    if (['platform-admin', 'all-teams-admin'].includes(group)) {
      if (!sessionUser.roles.includes('platformAdmin')) {
        sessionUser.isPlatformAdmin = true
        sessionUser.roles.push('platformAdmin')
      }
    } else if (['team-admin'].includes(group)) {
      if (!sessionUser.roles.includes('teamAdmin')) {
        sessionUser.isTeamAdmin = true
        sessionUser.roles.push('teamAdmin')
      }
    } else if (!sessionUser.roles.includes('teamMember')) sessionUser.roles.push('teamMember')
    // if in team-(not admin), remove 'team-' prefix
    const teamId = group.substring(5)
    if (group.substring(0, 5) === 'team-' && group !== 'team-admin' && !sessionUser.teams.includes(teamId)) {
      if (teamIds.includes(teamId)) sessionUser.teams.push(teamId)
    }
  })
  return sessionUser
}

export function jwtMiddleware(): RequestHandler {
  return async function nextHandler(req: OpenApiRequestExt, res, next): Promise<any> {
    const token = req.header('Authorization')
    const teamIds = resources(req).teams.ids()

    // Development mode - bypass real JWT verification
    if (env.isDev) {
      req.user = getUser(
        {
          email: getMockEmail(),
          groups: getMockGroups(),
          roles: [],
          sub: 'mock-sub-value',
        },
        teamIds,
      )
      return next()
    }

    // No token - anonymous request
    if (!token) {
      debug('anonymous request')
      return next()
    }

    try {
      // Cryptographically verify JWT with JWKS
      const payload = await verifyJwt(token)

      // Extract user info from verified payload
      const { email, roles, groups, sub, authTime } = payload

      req.user = getUser({ email, roles: roles || [], groups: groups || [], sub, authTime }, teamIds)

      return next()
    } catch (error: any) {
      return res.status(401).send({
        message: 'Unauthorized',
        error: `JWT verification failed: ${error.message}`,
      })
    }
  }
}
