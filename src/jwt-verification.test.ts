const mockJwtVerify = jest.fn()
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: mockJwtVerify }))

import { verifyJwt } from './jwt-verification'

describe('verifyJwt', () => {
  const base = { sub: 'sub-1', email: 'jane@example.com', groups: ['team-demo'] }

  // An IdP may omit name for users without a first and last name; that must not block login.
  it('accepts a token without a name claim', async () => {
    mockJwtVerify.mockResolvedValue({ payload: base })
    await expect(verifyJwt('Bearer t')).resolves.toMatchObject(base)
  })

  // The console compares auth_time across a logout re-login to tell silent SSO from a fresh login.
  it('passes the auth_time claim through as authTime', async () => {
    mockJwtVerify.mockResolvedValue({ payload: { ...base, auth_time: 1764590000 } })
    await expect(verifyJwt('t')).resolves.toMatchObject({ authTime: 1764590000 })
  })

  it('leaves authTime undefined when the token has no auth_time claim', async () => {
    mockJwtVerify.mockResolvedValue({ payload: base })
    await expect(verifyJwt('t')).resolves.toHaveProperty('authTime', undefined)
  })

  it('rejects a token without email or sub', async () => {
    mockJwtVerify.mockResolvedValue({ payload: { sub: 'sub-1' } })
    await expect(verifyJwt('t')).rejects.toThrow('JWT missing required claims')
    mockJwtVerify.mockResolvedValue({ payload: { email: base.email } })
    await expect(verifyJwt('t')).rejects.toThrow('JWT missing required claims')
  })
})
