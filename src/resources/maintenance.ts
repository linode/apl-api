import { APL_SECRETS_NAMESPACE, GITEA_SECRETS_NAME, PLATFORM_SECRETS_NAME } from 'src/constants'
import { BadRequestError, HttpError, OtomiError } from 'src/error'
import { getSecretValues } from 'src/k8s-operations'
import {
  GiteaUserDeletion,
  GiteaUserDeletionResult,
  HarborUserDeletion,
  HarborUserDeletionResult,
} from 'src/otomi-models'
import {
  createGiteaAdminClient,
  GiteaAdminClient,
  giteaErrorMessage,
  GiteaUser,
  isProtectedGiteaUser,
} from 'src/utils/giteaUtils'
import {
  createHarborAdminClient,
  HARBOR_ADMIN_USERNAME,
  HarborAdminClient,
  harborErrorMessage,
  HarborUser,
  isProtectedHarborUser,
} from 'src/utils/harborUtils'
import { ValuesRepository } from 'src/values/values-repository'

async function giteaAdminClient(adminUsername: string): Promise<GiteaAdminClient> {
  const giteaSecrets = await getSecretValues(GITEA_SECRETS_NAME, APL_SECRETS_NAMESPACE)
  if (!giteaSecrets?.adminPassword) {
    const error = new OtomiError('Gitea admin credentials not found')
    error.code = 500
    throw error
  }
  return createGiteaAdminClient(adminUsername, giteaSecrets.adminPassword)
}

async function deleteGiteaUser(
  gitea: GiteaAdminClient,
  { username, email }: GiteaUser,
  dryRun: boolean,
): Promise<GiteaUserDeletionResult> {
  try {
    const repos = await gitea.listUserRepos(username)
    if (dryRun) return { username, email, repos, status: 'dry-run' }
    await gitea.deleteUser(username)
    console.info(`Deleted Gitea user ${username} and personal repositories: ${repos.join(', ') || 'none'}`)
    return { username, email, repos, status: 'deleted' }
  } catch (err) {
    const error = giteaErrorMessage(err)
    console.warn(`Failed to delete Gitea user ${username}: ${error}`)
    return { username, email, status: 'failed', error }
  }
}

async function harborAdminClient(): Promise<HarborAdminClient> {
  const platformSecrets = await getSecretValues(PLATFORM_SECRETS_NAME, APL_SECRETS_NAMESPACE)
  if (!platformSecrets?.adminPassword) {
    throw new HttpError(500, 'Admin password not found in platform secrets')
  }
  return createHarborAdminClient(HARBOR_ADMIN_USERNAME, platformSecrets.adminPassword)
}

async function deleteHarborUser(
  harbor: HarborAdminClient,
  { userId, username, email }: HarborUser,
  dryRun: boolean,
): Promise<HarborUserDeletionResult> {
  if (dryRun) return { username, email, status: 'dry-run' }
  try {
    await harbor.deleteUser(userId)
    console.info(`Deleted Harbor user ${username}`)
    return { username, email, status: 'deleted' }
  } catch (err) {
    const error = harborErrorMessage(err)
    console.warn(`Failed to delete Harbor user ${username}: ${error}`)
    return { username, email, status: 'failed', error }
  }
}

/** Clean-up of the users the platform's Gitea and Harbor collected. */
export class Maintenance {
  constructor(private values: ValuesRepository) {}

  /** Deletes every Gitea user except the protected ones, with their personal repositories. */
  async deleteGiteaUsers(dryRun = false): Promise<GiteaUserDeletion> {
    const giteaValues = this.values.getAppValues('gitea')
    if (!giteaValues?.enabled) throw new BadRequestError('Deleting Gitea users requires Gitea to be enabled.')
    const adminUsername = (giteaValues.adminUsername as string) || 'otomi-admin'
    const gitea = await giteaAdminClient(adminUsername)
    if (!(await gitea.isHealthy())) throw new HttpError(503, 'Gitea is not running or not healthy.')
    const users = (await gitea.listUsers()).filter((user) => !isProtectedGiteaUser(user.username, adminUsername))
    const results: GiteaUserDeletionResult[] = []
    for (const user of users) {
      results.push(await deleteGiteaUser(gitea, user, dryRun))
    }
    return { dryRun, results }
  }

  /** Deletes every Harbor user except the protected ones. */
  async deleteHarborUsers(dryRun = false): Promise<HarborUserDeletion> {
    if (!this.values.isAppEnabled('harbor'))
      throw new BadRequestError('Deleting Harbor users requires Harbor to be enabled.')
    const harbor = await harborAdminClient()
    if (!(await harbor.isHealthy())) throw new HttpError(503, 'Harbor is not running or not healthy.')
    const users = (await harbor.listUsers()).filter((user) => !isProtectedHarborUser(user))
    const results: HarborUserDeletionResult[] = []
    for (const user of users) {
      results.push(await deleteHarborUser(harbor, user, dryRun))
    }
    return { dryRun, results }
  }
}
