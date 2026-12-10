import axios from 'axios'

// The short name harbor-core.harbor does not resolve in the otomi-api pod
export const HARBOR_INTERNAL_API_URL = 'http://harbor-core.harbor.svc.cluster.local/api/v2.0'
export const HARBOR_ADMIN_USERNAME = 'admin'
// Harbor's maximum page_size
const PAGE_SIZE = 100
const HARBOR_ADMIN_USER_ID = 1
// Components the user API depends on; optional ones like trivy must not block user maintenance
const REQUIRED_HEALTHY_COMPONENTS = ['core', 'database']

export interface HarborUser {
  userId: number
  username: string
  email: string
}

export function isProtectedHarborUser({ userId, username }: HarborUser): boolean {
  return userId === HARBOR_ADMIN_USER_ID || username.toLowerCase() === HARBOR_ADMIN_USERNAME
}

export interface HarborAdminClient {
  isHealthy(): Promise<boolean>
  listUsers(): Promise<HarborUser[]>
  deleteUser(userId: number): Promise<void>
}

export function createHarborAdminClient(
  username: string,
  password: string,
  baseURL = HARBOR_INTERNAL_API_URL,
): HarborAdminClient {
  const api = axios.create({ baseURL, auth: { username, password }, timeout: 30000 })
  return {
    async isHealthy() {
      try {
        const { data } = await api.get<{ components?: { name: string; status: string }[] }>('/health')
        return REQUIRED_HEALTHY_COMPONENTS.every((name) =>
          data.components?.some((component) => component.name === name && component.status === 'healthy'),
        )
      } catch {
        return false
      }
    },
    async listUsers() {
      const users: HarborUser[] = []
      for (let page = 1; ; page++) {
        const { data } = await api.get<{ user_id: number; username: string; email: string }[]>('/users', {
          params: { page, page_size: PAGE_SIZE },
        })
        users.push(...data.map(({ user_id, username: name, email }) => ({ userId: user_id, username: name, email })))
        if (data.length < PAGE_SIZE) return users
      }
    },
    async deleteUser(userId) {
      await api.delete(`/users/${userId}`)
    },
  }
}

export function harborErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const apiMessage = (err.response?.data as { errors?: { message?: string }[] } | undefined)?.errors?.[0]?.message
    return apiMessage ?? err.message
  }
  return err instanceof Error ? err.message : String(err)
}
