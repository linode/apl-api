import Debug from 'debug'
import { RequestHandler } from 'express'
import { remove } from 'fs-extra'
import { rm } from 'fs/promises'
import http from 'http'
import { join } from 'path'
import { Server } from 'socket.io'
import { ApiLockedError, ApiNotReadyError } from 'src/error'
import { verifyJwt } from 'src/jwt-verification'
import { OpenApiRequestExt } from 'src/otomi-models'
import { default as OtomiStack } from 'src/otomi-stack'
import { API_NAMESPACE, cleanEnv, EDITOR_INACTIVITY_TIMEOUT } from 'src/validators'
import { GIT_WORKTREES_PATH } from 'src/values/worktree'
import { v4 as uuidv4 } from 'uuid'
import { setApiStatusInConfigMap } from '../k8s-operations'
import { getSanitizedErrorMessage } from '../utils'
import { beginSocketAuthAttempt, SocketAuthRateLimitError } from './rate-limit'

const debug = Debug('otomi:session')
const env = cleanEnv({
  EDITOR_INACTIVITY_TIMEOUT,
  API_NAMESPACE,
})

export type DbMessage = {
  state: 'clean' | 'corrupt'
  editor: string
  reason: 'deploy' | 'revert' | 'conflict' | 'restored'
  sha?: string
}

// instantiate read-only version of the stack
let readOnlyStack: OtomiStack
let sessions: Record<string, OtomiStack> = {}
// handler to get the correct stack for the user: if never touched any data give the main otomiStack
export const getSessionStack = async (sessionId?: string): Promise<OtomiStack> => {
  if (!readOnlyStack) {
    readOnlyStack = new OtomiStack()
    await readOnlyStack.init()
  }
  if (!sessionId || !sessions[sessionId]) return readOnlyStack
  return sessions[sessionId]
}
export const setSessionStack = async (editor: string, sessionId: string): Promise<OtomiStack> => {
  if (env.isTest) return readOnlyStack
  if (!sessions[sessionId]) {
    debug(`Creating session ${sessionId} for user ${editor}`)
    sessions[sessionId] = new OtomiStack(editor, sessionId)
    await sessions[sessionId].initGitWorktree(readOnlyStack.git)
    sessions[sessionId].fileStore.copyFrom(readOnlyStack.fileStore)
  } else sessions[sessionId].sessionId = sessionId
  return sessions[sessionId]
}

export const getEditors = () => Object.keys(sessions)

export const lockApi = async (): Promise<void> => {
  if (!readOnlyStack) {
    debug('readOnlyStack is not set')
  }
  readOnlyStack.setLocked(true)
  if (process.env.NODE_ENV !== 'test') {
    await setApiStatusInConfigMap(env.API_NAMESPACE, true)
  }
}

export const cleanAllSessions = async (): Promise<void> => {
  debug(`Cleaning all editor sessions`)
  await rm(GIT_WORKTREES_PATH, { recursive: true, force: true })
  sessions = {}
}

export const cleanSession = async (sessionId: string): Promise<void> => {
  debug(`Cleaning session ${sessionId}`)
  const session = sessions[sessionId]
  const worktreePath = join(GIT_WORKTREES_PATH, sessionId)
  if (session?.git) {
    try {
      await readOnlyStack.git.removeWorktree(worktreePath)
    } catch (error) {
      const errorMessage = getSanitizedErrorMessage(error)
      debug(`Error removing worktree for session ${sessionId}: ${errorMessage}`)
      await remove(worktreePath)
    }
  } else {
    await remove(worktreePath)
  }
  delete sessions[sessionId]
}

// These routes write without a session OtomiStack; the list goes away with OtomiStack, see docs/adr/0004
const migratedPaths = [
  /^\/v2\/teams(\/[^/]+)?$/i,
  /^\/v1\/users(\/[^/]+)?$/i,
  /^\/v1\/teams\/[^/]+\/users$/i,
  /^\/v2\/user\/(logout|reset-password)$/i,
  /^\/v1\/settings\/[^/]+$/i,
  /^\/v1\/objwizard$/i,
  /^\/v1\/apps\/[^/]+(\/[^/]+)?$/i,
  /^\/v1\/teams\/[^/]+\/policies\/[^/]+$/i,
  /^\/v2\/catalogs(\/|$)/i,
  /^\/v2\/git$/i,
  /^\/v2\/namespaces\/[^/]+\/sealedsecrets(\/[^/]+)?$/i,
  /^\/v2\/(netpols|services|builds|policies|coderepos|workloads|sealedsecrets)$/i,
  /^\/v2\/teams\/[^/]+\/(netpols|services|builds|policies|coderepos|workloads|sealedsecrets)(\/|$)/i,
]

let io: Server
export const getIo = () => io

// we use session middleware so we can give each user their own otomiStack
// with a snapshot of the db, the moment they start touching data
export function sessionMiddleware(server: http.Server): RequestHandler {
  // socket setup - only create Socket.IO if we have a server and not in tests
  if (!env.isTest && server) {
    io = new Server(server, { path: '/ws' })
    io.engine.use(async (req: http.IncomingMessage, res: http.ServerResponse, next: (error?: Error) => void) => {
      if (req.method === 'OPTIONS') return next()

      const sid = new URL(req.url || '/', 'http://localhost').searchParams.get('sid')
      const isUpgrade = req.headers.upgrade?.toLowerCase() === 'websocket'
      const token = req.headers.authorization
      // Browsers cannot set headers on upgrades. Engine.IO validates the sid,
      // which can only belong to a session created by an authenticated handshake.
      if (isUpgrade && sid && !token) return next()
      try {
        const completeAuthAttempt = await beginSocketAuthAttempt(req.socket.remoteAddress || 'unknown', req.headers)
        if (!token?.trim()) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ message: 'Unauthorized' }))
        }

        await verifyJwt(token)
        await completeAuthAttempt()
      } catch (error) {
        debug(`Transport JWT verification failed: ${getSanitizedErrorMessage(error)}`)
        if (error instanceof SocketAuthRateLimitError) {
          res.writeHead(error.data.status, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ message: error.message, retryAfter: error.data.retryAfter }))
        } else {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ message: 'Unauthorized' }))
        }
      }
      return next()
    })
    io.use(async (socket, next) => {
      const token: unknown = socket.handshake.auth.token ?? socket.handshake.headers.authorization
      if (typeof token !== 'string' || !token.trim()) {
        return next(new Error('Unauthorized'))
      }

      try {
        const { data, handshake } = socket
        const completeAuthAttempt = await beginSocketAuthAttempt(handshake.address, handshake.headers)
        const { email, sub, groups, roles } = await verifyJwt(token)
        await completeAuthAttempt()
        data.email = email
        data.sub = sub
        data.groups = groups
        data.roles = roles
      } catch (error) {
        if (error instanceof SocketAuthRateLimitError) return next(error)
        debug(`Socket JWT verification failed: ${getSanitizedErrorMessage(error)}`)
        return next(new Error('Unauthorized'))
      }
      return next()
    })
    io.on('connection', (socket) => {
      socket.on('error', console.error)
      const users: { id: string; email: string }[] = []
      for (const [id, { data }] of io.of('/').sockets) {
        users.push({
          id,
          email: data.email,
        })
      }
      socket.emit('users', users)
      // notify existing users
      socket.broadcast.emit('user connected', {
        userID: socket.id,
        email: socket.data.email,
      })
    })
  }

  return async function nextHandler(req: OpenApiRequestExt, res, next): Promise<any> {
    // Engine.IO owns /ws/. Do not create editor sessions for unmatched /ws requests.
    if (req.path === '/ws' || req.path.startsWith('/ws/')) {
      return res.sendStatus(404)
    }
    if (!env.isTest && (!readOnlyStack || !readOnlyStack.isLoaded)) throw new ApiNotReadyError()
    const { email } = req.user || {}
    const roStack = await getSessionStack()
    // eslint-disable-next-line no-param-reassign
    req.otomi = roStack

    // Logout and self-service password reset touch Dex only, not the values repo. Skip
    // editor-session creation and the API-locked check: no worktree to leak or clean up,
    // and users can still log out / reset their password during git migration.
    if (req.path === '/v2/user/logout' || req.path === '/v2/user/reset-password') return next()

    if (['patch', 'post', 'put', 'delete'].includes(req.method.toLowerCase())) {
      // Block all write operations when the API is locked (git migration completed)
      if (readOnlyStack?.locked) throw new ApiLockedError()
      const path = req.path.replace(/\/$/, '')
      if (migratedPaths.some((pattern) => pattern.test(path))) return next()

      // bootstrap session stack with unique sessionId to manipulate data
      const sessionId = uuidv4() as string
      // eslint-disable-next-line no-param-reassign
      req.otomi = await setSessionStack(email, sessionId)
      // not on 'close': that also fires when the client disconnects while the request still runs
      res.on('finish', () => {
        cleanSession(sessionId).catch((e) =>
          debug(`Cleaning session ${sessionId} failed: ${getSanitizedErrorMessage(e)}`),
        )
      })
      return next()
    }
    return next()
  }
}
