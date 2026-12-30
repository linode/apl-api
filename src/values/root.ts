import Debug from 'debug'
import { readFile, rm } from 'fs/promises'
import { isEqual } from 'lodash'
import { CleanOptions } from 'simple-git'
import { FileStore } from 'src/fileStore/file-store'
import getRepo, { Git } from 'src/git'
import getLatestRemoteCommitSha, { getAuthenticatedUrl } from 'src/git/connect'
import { setApiStatusInConfigMap } from 'src/k8s-operations'
import { Core, GitConfig } from 'src/otomi-models'
import { getSanitizedErrorMessage } from 'src/utils'
import {
  API_NAMESPACE,
  cleanEnv,
  GIT_INIT_MAX_RETRIES,
  GIT_INIT_RETRY_INTERVAL_MS,
  GIT_LOCAL_PATH,
} from 'src/validators'
import { parse as parseYaml } from 'yaml'
import { readGitConfig } from './git-config'
import { GIT_WORKTREES_PATH } from './worktree'

const debug = Debug('otomi:values:root')

const env = cleanEnv({
  API_NAMESPACE,
  GIT_INIT_MAX_RETRIES,
  GIT_INIT_RETRY_INTERVAL_MS,
  GIT_LOCAL_PATH,
})

const clusterSettingsFilePath = 'env/settings/cluster.yaml'

/** The API's clone of the Values Repository and its FileStore. Reads are served from here. See docs/adr/0004. */
export class Root {
  isLoaded = false
  /** Set after a git migration: writes would go to the old repository until the pod restarts. */
  locked = false
  gitConfig: GitConfig
  git: Git
  fileStore = new FileStore()
  private core: Core
  private syncing = false
  private syncAgain = false

  /** core.yaml: the namespaces and apps of the platform. */
  getCore(): Core {
    return this.core
  }

  async init(): Promise<void> {
    if (env.isProd) {
      this.core = parseYaml(await readFile('/etc/otomi/core.yaml', 'utf8')) as Core
    } else {
      this.core = {
        ...parseYaml(await readFile('./test/core.yaml', 'utf8')),
        ...parseYaml(await readFile('./test/apps.yaml', 'utf8')),
      }
    }
  }

  async updateGitConfig(): Promise<void> {
    try {
      this.gitConfig = await readGitConfig()
    } catch {
      // Do not raise errors, but keep existing configuration
    }
  }

  /** Clones again when gitConfig points to another repository or branch, and locks the API until then. */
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
      await this.lock()
      await rm(GIT_WORKTREES_PATH, { recursive: true, force: true })
      // the new repo or branch may not contain our last push
      Git.latestSha = undefined
      this.isLoaded = false
      await this.initGit()
    }
  }

  async initGit(inflateValues = true): Promise<void> {
    await this.init()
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
        this.git = await getRepo(env.GIT_LOCAL_PATH, this.gitConfig)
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
      await this.unlock()
    }
    debug('Values are loaded')
  }

  async loadValues(): Promise<void> {
    debug('Loading values')
    this.fileStore = await FileStore.load(env.GIT_LOCAL_PATH)
    this.fileStore.commitSha = this.git.commitSha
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
    // only now, so new worktrees never start from a commit the FileStore doesn't hold yet
    if (Git.latestSha === pushedBefore) Git.latestSha = this.git.commitSha
  }

  private async pullLatest(): Promise<void> {
    debug('Local values differentiate from Git repository, retrieving latest values')
    // Remove all .dec files
    await this.git.git.clean([CleanOptions.FORCE, CleanOptions.IGNORED_ONLY, CleanOptions.RECURSIVE])
    await this.git.pull()
  }

  private async lock(): Promise<void> {
    this.locked = true
    if (!env.isTest) await setApiStatusInConfigMap(env.API_NAMESPACE, true)
  }

  /** Root always starts unlocked, and stores that in the ConfigMap. */
  private async unlock(): Promise<void> {
    this.locked = false
    if (!env.isTest) await setApiStatusInConfigMap(env.API_NAMESPACE, false)
  }
}
