import Debug from 'debug'
import { pathExists, unlink } from 'fs-extra'
import { SimpleGit } from 'simple-git'
import { APL_SECRETS_NAMESPACE, GITEA_SECRETS_NAME } from 'src/constants'
import { AlreadyExists, ValidationError } from 'src/error'
import { getSecretValues, isK8sReachable } from 'src/k8s-operations'
import { AplCodeRepoRequest, AplCodeRepoResponse, DeepPartial, TestRepoConnect } from 'src/otomi-models'
import {
  extractRepositoryRefs,
  getAuthenticatedGitClient,
  getGiteaRepoUrls,
  normalizeRepoUrl,
} from 'src/utils/codeRepoUtils'
import { cleanEnv } from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'
import { TeamResourceRules, TeamResources } from './team-resources'

const debug = Debug('otomi:resources:coderepos')
const env = cleanEnv({})
const CONNECT_FAILED =
  'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.'

type CodeRepoSpec = AplCodeRepoRequest['spec']

/** External URLs are normalized, so the same repository can't be added twice in another notation. */
function normalizedUrl({ gitService, repositoryUrl, private: isPrivate }: CodeRepoSpec): string | null {
  if (gitService === 'gitea') return repositoryUrl.trim().replace(/\/$/, '')
  return normalizeRepoUrl(repositoryUrl, isPrivate ?? false, false)
}

function withoutUnusedFields<Spec extends DeepPartial<CodeRepoSpec>>(spec: Spec = {} as Spec): Spec {
  const cleaned = { ...spec }
  if (!cleaned.private) delete cleaned.secret
  if (cleaned.gitService === 'gitea') delete cleaned.private
  return cleaned
}

export const codeRepoRules = (
  teamRepos: (teamId: string) => AplCodeRepoResponse[],
): TeamResourceRules<AplCodeRepoRequest> => ({
  checkNew(repo, teamId) {
    const url = normalizedUrl(repo.spec)
    if (teamRepos(teamId).some((existing) => normalizedUrl(existing.spec) === url))
      throw new AlreadyExists('Code repository URL already exists')
  },
})

/** Code repos are stored with a normalized URL and without fields their git service doesn't use. */
export class CodeRepos extends TeamResources<AplCodeRepoRequest, AplCodeRepoResponse> {
  constructor(values: ValuesRepository) {
    super(
      values,
      'AplTeamCodeRepo',
      'Code repo',
      codeRepoRules((teamId) => values.getTeamResources('AplTeamCodeRepo', teamId) as AplCodeRepoResponse[]),
    )
  }

  async create(editor: string, teamId: string, repo: AplCodeRepoRequest): Promise<AplCodeRepoResponse> {
    const repositoryUrl = normalizedUrl(repo.spec)
    if (!repositoryUrl) throw new ValidationError('Invalid repository URL')
    return super.create(editor, teamId, { ...repo, spec: withoutUnusedFields({ ...repo.spec, repositoryUrl }) })
  }

  async replace(editor: string, teamId: string, name: string, repo: AplCodeRepoRequest): Promise<AplCodeRepoResponse> {
    return super.replace(editor, teamId, name, { ...repo, spec: withoutUnusedFields(repo.spec) })
  }

  async patch(
    editor: string,
    teamId: string,
    name: string,
    repo: DeepPartial<AplCodeRepoRequest>,
  ): Promise<AplCodeRepoResponse> {
    return super.patch(editor, teamId, name, { ...repo, spec: withoutUnusedFields(repo.spec) })
  }

  /** The branches and tags of the repository; HEAD when no repository is given. */
  async branches(teamId: string, name: string): Promise<string[]> {
    if (!name) return ['HEAD']
    const { repositoryUrl, secret } = this.get(teamId, name).spec
    if (!repositoryUrl) return ['HEAD']
    try {
      return await this.withGitClient(teamId, repositoryUrl, secret, (git, url) => extractRepositoryRefs(url, git))
    } catch (error) {
      debug('Error getting branches:', error?.response?.data?.message || error?.message)
      return []
    }
  }

  async testConnection(teamId: string, repositoryUrl: string, secretName: string): Promise<TestRepoConnect> {
    try {
      await this.withGitClient(teamId, repositoryUrl, secretName, (git, url) => git.listRemote([url]))
      return { status: 'success' }
    } catch (error) {
      debug('Error testing repo connection:', error?.response?.data?.message || error?.message)
      return { status: 'failed', message: CONNECT_FAILED }
    }
  }

  /** The URLs of the team's repositories in the internal Gitea. */
  async internalUrls(teamId: string): Promise<string[]> {
    if ((env.isDev && !(await isK8sReachable())) || !teamId || teamId === 'admin') return []
    const gitea = this.values.getAppValues('gitea')
    if (!gitea?.enabled) return []
    const username = (gitea.adminUsername as string) || 'otomi-admin'
    const giteaSecrets = await getSecretValues(GITEA_SECRETS_NAME, APL_SECRETS_NAMESPACE)
    const domainSuffix = this.values.getSetting('cluster')?.domainSuffix
    return (await getGiteaRepoUrls(username, giteaSecrets?.adminPassword, `team-${teamId}`, domainSuffix)) || []
  }

  private async withGitClient<T>(
    teamId: string,
    repositoryUrl: string,
    secretName: string | undefined,
    use: (git: SimpleGit, url: string) => Promise<T>,
  ): Promise<T> {
    const { git, url, keyPath } = await getAuthenticatedGitClient(
      repositoryUrl,
      teamId,
      this.values.getSetting('cluster')?.domainSuffix,
      this.values.getAppValues('gitea'),
      secretName,
    )
    try {
      return await use(git, url)
    } finally {
      if (keyPath && (await pathExists(keyPath))) await unlink(keyPath)
    }
  }
}
