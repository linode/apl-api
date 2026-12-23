import Debug from 'debug'
import { readFile } from 'fs/promises'
import { isEqual, unset } from 'lodash'
import { CleanOptions } from 'simple-git'
import { FileStore } from 'src/fileStore/file-store'
import getRepo, { getWorktreeRepo, Git } from 'src/git'
import { cleanAllSessions, lockApi } from 'src/middleware'
import { AplTeamSettingsResponse, Core, GitConfig, TeamSelfService } from 'src/otomi-models'
import { getSanitizedErrorMessage } from 'src/utils'
import {
  API_NAMESPACE,
  cleanEnv,
  GIT_INIT_MAX_RETRIES,
  GIT_INIT_RETRY_INTERVAL_MS,
  GIT_LOCAL_PATH,
} from 'src/validators'
import { parse as parseYaml } from 'yaml'
import getLatestRemoteCommitSha, { getAuthenticatedUrl } from './git/connect'
import { setApiStatusInConfigMap } from './k8s-operations'
import { readGitConfig } from './values/git-config'
import { GIT_WORKTREES_PATH } from './values/worktree'

const debug = Debug('otomi:otomi-stack')

const env = cleanEnv({
  API_NAMESPACE,
  GIT_INIT_MAX_RETRIES,
  GIT_INIT_RETRY_INTERVAL_MS,
  GIT_LOCAL_PATH,
})

const clusterSettingsFilePath = 'env/settings/cluster.yaml'

export default class OtomiStack {
  private coreValues: Core
  editor?: string
  sessionId?: string
  isLoaded = false
  public locked = false
  gitConfig: GitConfig
  git: Git
  fileStore: FileStore
  private syncing = false
  private syncAgain = false

  constructor(editor?: string, sessionId?: string) {
    this.editor = editor
    this.sessionId = sessionId ?? 'main'
  }

  getApiStatus(): { locked: boolean } {
    return { locked: this.locked }
  }

  setLocked(value: boolean): void {
    this.locked = value
  }

  getRepoPath() {
    if (env.isTest || this.sessionId === 'main') return env.GIT_LOCAL_PATH
    return `${GIT_WORKTREES_PATH}/${this.sessionId}`
  }

  async init(): Promise<void> {
    if (env.isProd) {
      const corePath = '/etc/otomi/core.yaml'
      this.coreValues = parseYaml(await readFile(corePath, 'utf8')) as Core
    } else {
      this.coreValues = {
        ...parseYaml(await readFile('./test/core.yaml', 'utf8')),
        ...parseYaml(await readFile('./test/apps.yaml', 'utf8')),
      }
    }
  }

  async initRepo(existingStore?: FileStore): Promise<void> {
    if (existingStore) {
      this.fileStore = existingStore
      return
    }
    // Load all files into the in-memory store
    this.fileStore = await FileStore.load(this.getRepoPath())
    this.fileStore.commitSha = this.git.commitSha
  }

  async updateGitConfig(): Promise<void> {
    try {
      this.gitConfig = await readGitConfig()
    } catch {
      // Do not raise errors, but keep existing configuration
    }
  }

  async refreshGitClient(): Promise<void> {
    const updatedConfig = {
      url: getAuthenticatedUrl(this.gitConfig),
      email: this.gitConfig.email,
      branch: this.gitConfig.branch,
    }
    const currentConfig = this.git
      ? {
          url: this.git.urlAuth,
          email: this.git.email,
          branch: this.git.branch,
        }
      : undefined
    if (!isEqual(updatedConfig, currentConfig)) {
      await lockApi()
      await cleanAllSessions()
      // the new repo or branch may not contain our last push
      Git.latestSha = undefined
      this.isLoaded = false
      await this.initGit()
    }
  }

  async initGit(inflateValues = true): Promise<void> {
    await this.init()
    // every editor gets their own folder to detect conflicts upon deploy
    const path = this.getRepoPath()
    if (!this.gitConfig) {
      this.gitConfig = await readGitConfig()
    }

    const maxRetries = env.GIT_INIT_MAX_RETRIES
    const timeoutMs = env.GIT_INIT_RETRY_INTERVAL_MS
    let attempt = 0
    // Use the env var password as the initial value; refresh from K8s on retries
    // to pick up ESO credential syncs that happen after pod startup (e.g. git provider switch).
    for (;;) {
      const { repoUrl: url, branch } = this.gitConfig
      try {
        this.git = await getRepo(path, this.gitConfig)
        await this.git.pull()
        //TODO fetch this url from the repo
        if (await this.git.fileExists(clusterSettingsFilePath)) break
        debug(`Values are not present at ${url}:${branch}`)
      } catch (e) {
        // Remove password from error message
        const errorMessage = getSanitizedErrorMessage(e)
        debug(`Error while initializing git repository: ${errorMessage}`)
        debug(`Git repository is not ready: ${url}:${branch}`)
      }
      attempt++
      if (attempt >= maxRetries) {
        console.error(`Git repository could not be initialized after ${maxRetries} attempts, exiting`)
        process.exit(1)
      }
      debug(`Trying again in ${timeoutMs} ms (attempt ${attempt}/${maxRetries})`)
      await new Promise((resolve) => setTimeout(resolve, timeoutMs))
      // Re-read password from K8s in case ESO has just synced fresh credentials
      try {
        this.gitConfig = await readGitConfig()
      } catch {
        // K8s not reachable or secret absent — keep the current password
      }
    }

    if (inflateValues) {
      await this.loadValues()
      await this.unlockApi()
    }
    debug(`Values are loaded for ${this.editor} in ${this.sessionId}`)
  }

  async initGitWorktree(mainRepo: Git): Promise<void> {
    await this.init()
    debug(`Creating worktree for session ${this.sessionId}`)

    const { branch } = mainRepo
    try {
      await mainRepo.git.revparse(`--verify refs/heads/${branch}`)
    } catch (error) {
      const errorMessage = getSanitizedErrorMessage(error)
      throw new Error(`Main repository does not have branch '${branch}'. Cannot create worktree. ${errorMessage}`)
    }

    const worktreePath = this.getRepoPath()
    this.git = await getWorktreeRepo(mainRepo, worktreePath, mainRepo.branch)
    this.fileStore = new FileStore()

    debug(`Worktree created for ${this.editor} in ${this.sessionId}`)
  }

  getTeamIds(): string[] {
    return this.fileStore.getTeamIds()
  }

  getTeamSelfServiceFlags(id: string): TeamSelfService {
    const data = this.getAplTeam(id)
    return data.spec.selfService
  }

  getCore(): Core {
    return this.coreValues
  }

  getAplTeam(name: string): AplTeamSettingsResponse {
    const settingsResponse = this.fileStore.getTeamResource(
      'AplTeamSettingSet',
      name,
      'settings',
    ) as AplTeamSettingsResponse
    if (!settingsResponse) {
      throw new Error(`Team ${name} not found`)
    }
    unset(settingsResponse, 'spec.password') // Remove password from the response
    return settingsResponse
  }

  async loadValues(): Promise<void> {
    debug('Loading values')
    await this.initRepo()
    this.isLoaded = true
  }

  /** Brings Root's checkout and FileStore up to date. Runs one sync at a time; a request during a sync runs it again. */
  async requestSync(): Promise<void> {
    if (!this.git.isRootClone()) throw new Error('Only Root syncs with the remote')
    if (this.syncing) {
      this.syncAgain = true
      return
    }
    this.syncing = true
    try {
      do {
        this.syncAgain = false
        await this.syncWithGit()
      } while (this.syncAgain)
    } finally {
      this.syncing = false
    }
  }

  /** The in-memory update can differ from git, for example after a merge, so the next sync reloads. */
  reloadAfterPublish(): void {
    this.fileStore.commitSha = undefined
    // the running sync can swap in a FileStore without this write
    if (this.syncing) this.syncAgain = true
  }

  private async syncWithGit(): Promise<void> {
    const pushedBefore = Git.latestSha
    const latest = await getLatestRemoteCommitSha(this.git)
    if (!latest) return
    if (latest !== this.git.commitSha) await this.pullLatest()
    if (this.git.commitSha !== this.fileStore.commitSha) await this.loadValues()
    // only now, so new sessions never start from a commit the FileStore doesn't hold yet
    if (Git.latestSha === pushedBefore) Git.latestSha = this.git.commitSha
  }

  private async pullLatest(): Promise<void> {
    debug('Local values differentiate from Git repository, retrieving latest values')
    // Remove all .dec files
    await this.git.git.clean([CleanOptions.FORCE, CleanOptions.IGNORED_ONLY, CleanOptions.RECURSIVE])
    await this.git.pull()
  }

  private async unlockApi() {
    // Always start unlocked on startup and persist that to the ConfigMap
    this.locked = false
    if (!env.isTest) {
      await setApiStatusInConfigMap(env.API_NAMESPACE, false)
    }
  }
}
