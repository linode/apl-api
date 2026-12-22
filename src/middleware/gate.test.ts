import type { Request, Response } from 'express'
import { ApiLockedError, ApiNotReadyError } from 'src/error'
import { gateMiddleware } from './gate'

const runOn = (method: string, path: string, status = { loaded: true, locked: false }) => {
  const req = {
    method,
    path,
    app: { locals: { resources: { session: { apiStatus: () => status } } } },
  } as unknown as Request
  const res = { sendStatus: jest.fn() } as unknown as Response
  const next = jest.fn()
  gateMiddleware()(req, res, next)
  return { res, next }
}

describe('gate middleware', () => {
  it.each(['/ws', '/ws/', '/ws/other'])('leaves %s to Engine.IO', (path) => {
    const { res, next } = runOn('POST', path)

    expect(res.sendStatus).toHaveBeenCalledWith(404)
    expect(next).not.toHaveBeenCalled()
  })

  it('rejects every request until Root has its values', () => {
    expect(() => runOn('GET', '/v2/teams', { loaded: false, locked: false })).toThrow(ApiNotReadyError)
  })

  it.each(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])('passes %s requests', (method) => {
    expect(runOn(method, '/v2/teams').next).toHaveBeenCalledTimes(1)
  })

  it.each(['post', 'PUT', 'PATCH', 'DELETE'])('rejects %s requests while the API is locked', (method) => {
    expect(() => runOn(method, '/v2/teams', { loaded: true, locked: true })).toThrow(ApiLockedError)
  })

  it('still serves reads while the API is locked', () => {
    expect(runOn('GET', '/v2/teams', { loaded: true, locked: true }).next).toHaveBeenCalledTimes(1)
  })

  it.each(['/v2/user/logout', '/v2/user/reset-password'])('lets %s through while the API is locked', (path) => {
    expect(runOn('POST', path, { loaded: true, locked: true }).next).toHaveBeenCalledTimes(1)
  })
})
