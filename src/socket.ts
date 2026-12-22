import Debug from 'debug'
import http from 'http'
import { Server } from 'socket.io'
import { verifyJwt } from 'src/jwt-verification'
import { beginSocketAuthAttempt, SocketAuthRateLimitError } from 'src/middleware/rate-limit'
import { getSanitizedErrorMessage } from 'src/utils'

const debug = Debug('otomi:socket')

let io: Server
export const getIo = () => io

/** Socket.IO on /ws, for the console's live status updates. Every transport and socket needs a valid JWT. */
export function createSocketServer(server: http.Server): void {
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
