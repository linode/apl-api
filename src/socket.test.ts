import http from 'http'
import type { Server, Socket } from 'socket.io'
import request from 'supertest'

const mockVerifyJwt = jest.fn()
const mockIoUse = jest.fn()
const mockIoOn = jest.fn()
const mockIoOf = jest.fn()
const mockEngineUse = jest.fn()
const mockBeginSocketAuthAttempt = jest.fn()
const mockCompleteAuthAttempt = jest.fn()

jest.mock('src/jwt-verification', () => ({
  verifyJwt: (...args: unknown[]) => mockVerifyJwt(...args),
}))

jest.mock('src/middleware/rate-limit', () => ({
  beginSocketAuthAttempt: (...args: unknown[]) => mockBeginSocketAuthAttempt(...args),
  SocketAuthRateLimitError: class extends Error {
    data = { status: 429, retryAfter: 60 }
  },
}))

jest.mock('socket.io', () => ({
  Server: jest.fn().mockImplementation(() => ({
    use: mockIoUse,
    on: mockIoOn,
    of: mockIoOf,
    engine: { use: mockEngineUse, on: jest.fn() },
  })),
}))

type SocketModule = typeof import('./socket')

describe('socket server', () => {
  let socketModule: SocketModule

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.resetModules()
    socketModule = await import('./socket')
  })

  describe('transport authentication', () => {
    let server: http.Server

    beforeEach(async () => {
      const { Server: RealServer } = jest.requireActual<typeof import('socket.io')>('socket.io')
      const { Server: MockServer } = await import('socket.io')
      jest.mocked(MockServer).mockImplementationOnce((httpServer) => new RealServer(httpServer, { path: '/ws' }))
      server = http.createServer()
      socketModule.createSocketServer(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      mockVerifyJwt.mockResolvedValue({ email: 'verified@example.com' })
      mockBeginSocketAuthAttempt.mockResolvedValue(mockCompleteAuthAttempt)
      mockCompleteAuthAttempt.mockResolvedValue(undefined)
    })

    afterEach(async () => {
      await new Promise<void>((resolve) => socketModule.getIo().close(() => resolve()))
    })

    const websocketUrl = (sid?: string): string => {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP listening address')
      return `ws://127.0.0.1:${address.port}/ws/?EIO=4&transport=websocket${sid ? `&sid=${sid}` : ''}`
    }

    it.each([undefined, 'unknown-session'])('rejects unauthenticated WebSockets or forged sids (%s)', async (sid) => {
      await new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(websocketUrl(sid))
        socket.addEventListener('open', () => {
          socket.close()
          reject(new Error('Unauthenticated WebSocket was accepted'))
        })
        socket.addEventListener('error', () => resolve())
      })

      expect(socketModule.getIo().engine.clientsCount).toBe(0)
      expect(mockVerifyJwt).not.toHaveBeenCalled()
    })

    it('allows browser WebSocket upgrades of authenticated polling sessions', async () => {
      const token = 'upgrade-test-token'
      const res = await request(server).get('/ws/?EIO=4&transport=polling').set('Authorization', token)
      const { sid } = JSON.parse(res.text.substring(1))
      mockVerifyJwt.mockClear()

      await new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(websocketUrl(sid))
        socket.addEventListener('open', () => socket.send('2probe'))
        socket.addEventListener('error', () => reject(new Error('Authenticated upgrade was rejected')))
        socket.addEventListener('message', ({ data }) => {
          if (data !== '3probe') return reject(new Error('Unexpected upgrade probe response'))
          socket.send('5')
          socket.close()
        })
        socket.addEventListener('close', () => resolve())
      })

      expect(mockVerifyJwt).not.toHaveBeenCalled()
    })

    it('rejects upgrades of closed polling sessions', async () => {
      const token = 'upgrade-test-token'
      const res = await request(server).get('/ws/?EIO=4&transport=polling').set('Authorization', token)
      const { sid } = JSON.parse(res.text.substring(1))
      await request(server)
        .post(`/ws/?EIO=4&transport=polling&sid=${sid}`)
        .set('Authorization', token)
        .send('1')
        .expect(200)
      mockVerifyJwt.mockClear()

      await new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(websocketUrl(sid))
        socket.addEventListener('open', () => {
          socket.close()
          reject(new Error('Closed session was accepted'))
        })
        socket.addEventListener('error', () => resolve())
      })

      expect(mockVerifyJwt).not.toHaveBeenCalled()
    })

    it.each(['get', 'post'] as const)(
      'rejects an unauthenticated initial %s without allocating a session',
      async (method) => {
        await request(server)[method]('/ws/?EIO=4&transport=polling').expect(401, { message: 'Unauthorized' })

        expect(socketModule.getIo().engine.clientsCount).toBe(0)
        expect(mockVerifyJwt).not.toHaveBeenCalled()
      },
    )

    it.each(['expired token', 'invalid signature', 'wrong issuer', 'wrong audience'])(
      'rejects invalid handshake credentials (%s)',
      async (message) => {
        mockVerifyJwt.mockRejectedValueOnce(new Error(message))

        await request(server)
          .get('/ws/?EIO=4&transport=polling')
          .set('Authorization', 'Bearer invalid-token')
          .expect(401, { message: 'Unauthorized' })

        expect(socketModule.getIo().engine.clientsCount).toBe(0)
      },
    )

    it('creates a transport session only after JWT verification', async () => {
      const res = await request(server)
        .get('/ws/?EIO=4&transport=polling')
        .set('Authorization', 'Bearer valid-token')
        .expect(200)

      expect(JSON.parse(res.text.substring(1))).toHaveProperty('sid')
      expect(socketModule.getIo().engine.clientsCount).toBe(1)
      expect(mockVerifyJwt).toHaveBeenCalledWith('Bearer valid-token')
    })

    it('requires authentication on subsequent polling POSTs even with a valid sid', async () => {
      const res = await request(server).get('/ws/?EIO=4&transport=polling').set('Authorization', 'Bearer valid-token')
      const { sid } = JSON.parse(res.text.substring(1))
      mockVerifyJwt.mockClear()

      await request(server)
        .post(`/ws/?EIO=4&transport=polling&sid=${sid}`)
        .send('40')
        .expect(401, { message: 'Unauthorized' })

      expect(mockVerifyJwt).not.toHaveBeenCalled()
      expect(socketModule.getIo().of('/').sockets.size).toBe(0)
    })

    it('accepts an authenticated polling POST and connects the socket', async () => {
      const res = await request(server).get('/ws/?EIO=4&transport=polling').set('Authorization', 'Bearer valid-token')
      const { sid } = JSON.parse(res.text.substring(1))

      await request(server)
        .post(`/ws/?EIO=4&transport=polling&sid=${sid}`)
        .set('Authorization', 'Bearer valid-token')
        .send('40')
        .expect(200)
      const poll = await request(server)
        .get(`/ws/?EIO=4&transport=polling&sid=${sid}`)
        .set('Authorization', 'Bearer valid-token')
        .expect(200)

      expect(poll.text).toContain('verified@example.com')
      expect(socketModule.getIo().of('/').sockets.size).toBe(1)
    })
  })

  describe('socket authentication', () => {
    type SocketMiddleware = Parameters<Server['use']>[0]
    let authenticate: SocketMiddleware

    const createSocket = (token?: unknown, authorization?: string): Socket =>
      ({
        id: 'socket-id',
        handshake: {
          auth: token === undefined ? {} : { token },
          headers: { authorization },
        },
        data: {},
        on: jest.fn(),
        emit: jest.fn(),
        broadcast: { emit: jest.fn() },
      }) as unknown as Socket

    beforeEach(() => {
      socketModule.createSocketServer({} as http.Server)
      ;[[authenticate]] = mockIoUse.mock.calls
      mockVerifyJwt.mockResolvedValue({ email: 'verified@example.com' })
      mockBeginSocketAuthAttempt.mockResolvedValue(mockCompleteAuthAttempt)
      mockCompleteAuthAttempt.mockResolvedValue(undefined)
    })

    it.each([undefined, '', '   ', 123, {}, ['token']])('rejects a missing or malformed token (%p)', async (token) => {
      const next = jest.fn()

      await authenticate(createSocket(token), next)

      expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'Unauthorized' }))
      expect(mockVerifyJwt).not.toHaveBeenCalled()
      expect(mockCompleteAuthAttempt).not.toHaveBeenCalled()
    })

    it.each(['valid-token', 'Bearer valid-token'])('verifies handshake auth.token (%s)', async (token) => {
      const socket = createSocket(token)
      const next = jest.fn()

      await authenticate(socket, next)

      expect(mockVerifyJwt).toHaveBeenCalledWith(token)
      expect(socket.data.email).toBe('verified@example.com')
      expect(mockCompleteAuthAttempt).toHaveBeenCalledTimes(1)
      expect(next).toHaveBeenCalledWith()
    })

    it('verifies the Authorization header when auth.token is absent', async () => {
      const next = jest.fn()

      await authenticate(createSocket(undefined, 'Bearer header-token'), next)

      expect(mockVerifyJwt).toHaveBeenCalledWith('Bearer header-token')
      expect(next).toHaveBeenCalledWith()
    })

    it('prefers auth.token over the Authorization header', async () => {
      await authenticate(createSocket('auth-token', 'Bearer header-token'), jest.fn())

      expect(mockVerifyJwt).toHaveBeenCalledWith('auth-token')
    })

    it.each([
      'invalid signature',
      'expired token',
      'wrong issuer',
      'wrong audience',
      'missing claims',
      'JWKS unavailable',
    ])('rejects verification failures (%s)', async (message) => {
      mockVerifyJwt.mockRejectedValueOnce(new Error(message))
      const socket = createSocket('invalid-token')
      const next = jest.fn()

      await authenticate(socket, next)

      expect(next).toHaveBeenCalledTimes(1)
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'Unauthorized' }))
      expect(socket.data.email).toBeUndefined()
      expect(mockCompleteAuthAttempt).not.toHaveBeenCalled()
    })

    it('rejects rate-limited connections before verifying JWTs', async () => {
      const { SocketAuthRateLimitError } = await import('src/middleware/rate-limit')
      const error = new SocketAuthRateLimitError(60)
      mockBeginSocketAuthAttempt.mockRejectedValueOnce(error)
      const next = jest.fn()

      await authenticate(createSocket('valid-token'), next)

      expect(next).toHaveBeenCalledWith(error)
      expect(mockVerifyJwt).not.toHaveBeenCalled()
      expect(mockCompleteAuthAttempt).not.toHaveBeenCalled()
    })

    it('uses the verified identity for user events', async () => {
      const socket = createSocket('valid-token')
      socket.handshake.auth.email = 'spoofed@example.com'
      await authenticate(socket, jest.fn())
      mockIoOf.mockReturnValue({ sockets: new Map([[socket.id, socket]]) })
      const [, onConnection] = mockIoOn.mock.calls.find(([event]) => event === 'connection')!

      onConnection(socket)

      expect(socket.emit).toHaveBeenCalledWith('users', [{ id: socket.id, email: 'verified@example.com' }])
      expect(socket.broadcast.emit).toHaveBeenCalledWith('user connected', {
        userID: socket.id,
        email: 'verified@example.com',
      })
    })
  })
})
