import axios from 'axios'
import { createHarborAdminClient, harborErrorMessage, isProtectedHarborUser } from './harborUtils'

jest.mock('axios', () => {
  const actual = jest.requireActual('axios')
  return { ...actual, create: jest.fn(), isAxiosError: actual.isAxiosError }
})

const mockApi = { get: jest.fn(), delete: jest.fn() }

describe('harborUtils', () => {
  beforeEach(() => {
    ;(axios.create as jest.Mock).mockReturnValue(mockApi)
    mockApi.get.mockReset()
    mockApi.delete.mockReset()
  })

  it('authenticates with the admin credentials against the internal Harbor service', () => {
    createHarborAdminClient('admin', 'secret')

    expect(axios.create).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: 'http://harbor-core.harbor.svc.cluster.local/api/v2.0',
        auth: { username: 'admin', password: 'secret' },
      }),
    )
  })

  it('lists users across all pages', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      user_id: i + 2,
      username: `user${i}`,
      email: `user${i}@example.com`,
    }))
    mockApi.get
      .mockResolvedValueOnce({ data: page1 })
      .mockResolvedValueOnce({ data: [{ user_id: 500, username: 'last', email: 'l@x' }] })

    const users = await createHarborAdminClient('u', 'p').listUsers()

    expect(users).toHaveLength(101)
    expect(users[100]).toEqual({ userId: 500, username: 'last', email: 'l@x' })
    expect(mockApi.get).toHaveBeenNthCalledWith(1, '/users', { params: { page: 1, page_size: 100 } })
    expect(mockApi.get).toHaveBeenNthCalledWith(2, '/users', { params: { page: 2, page_size: 100 } })
  })

  it.each([
    [
      'core and database are healthy',
      [
        { name: 'core', status: 'healthy' },
        { name: 'database', status: 'healthy' },
        { name: 'trivy', status: 'unhealthy' },
      ],
      true,
    ],
    [
      'the database is unhealthy',
      [
        { name: 'core', status: 'healthy' },
        { name: 'database', status: 'unhealthy' },
      ],
      false,
    ],
    ['core is missing', [{ name: 'database', status: 'healthy' }], false],
  ])('is healthy when %s: %s', async (_case, components, expected) => {
    mockApi.get.mockResolvedValue({ data: { status: 'unhealthy', components } })

    await expect(createHarborAdminClient('u', 'p').isHealthy()).resolves.toBe(expected)
    expect(mockApi.get).toHaveBeenCalledWith('/health')
  })

  it('is not healthy when Harbor is unreachable', async () => {
    mockApi.get.mockRejectedValue(new axios.AxiosError('connect ECONNREFUSED'))

    await expect(createHarborAdminClient('u', 'p').isHealthy()).resolves.toBe(false)
  })

  it('deletes a user by id', async () => {
    mockApi.delete.mockResolvedValue({})

    await createHarborAdminClient('u', 'p').deleteUser(7)

    expect(mockApi.delete).toHaveBeenCalledWith('/users/7')
  })

  it('prefers the Harbor API error message', () => {
    const err = new axios.AxiosError('Request failed with status code 403')
    err.response = { data: { errors: [{ code: 'FORBIDDEN', message: 'User with ID 1 cannot be deleted' }] } } as any

    expect(harborErrorMessage(err)).toBe('User with ID 1 cannot be deleted')
    expect(harborErrorMessage(new axios.AxiosError('timeout of 30000ms exceeded'))).toBe('timeout of 30000ms exceeded')
    expect(harborErrorMessage(new Error('boom'))).toBe('boom')
  })
})

describe('isProtectedHarborUser', () => {
  it.each([
    [1, 'renamed-admin', true],
    [5, 'admin', true],
    [5, 'ADMIN', true],
    [5, 'alice', false],
    [5, 'administrator', false],
  ])('user %i %s is protected: %s', (userId, username, expected) => {
    expect(isProtectedHarborUser({ userId, username, email: '' })).toBe(expected)
  })
})
