import { CoreV1Api, KubeConfig } from '@kubernetes/client-node'
import Debug from 'debug'
import { CleanOptions } from 'simple-git'

import { getRegions, ObjectStorageKeyRegions, Region, ResourcePage } from '@linode/api-v4'
import { pathExists, unlink } from 'fs-extra'
import { readFile } from 'fs/promises'
import { isEqual, map, omit, pick, set, unset } from 'lodash'
import { getAppList } from 'src/app'
import { APL_SECRETS_NAMESPACE, GITEA_SECRETS_NAME, PLATFORM_SECRETS_NAME } from 'src/constants'
import {
  BadRequestError,
  ForbiddenError,
  GitConflictError,
  HttpError,
  NotExistError,
  OtomiError,
  ValidationError,
} from 'src/error'
import { getSettingsFileMaps } from 'src/fileStore/file-map'
import { FileStore } from 'src/fileStore/file-store'
import getRepo, { getWorktreeRepo, Git } from 'src/git'
import { cleanAllSessions, getSessionStack, lockApi } from 'src/middleware'
import {
  AplBuildResponse,
  AplCodeRepoResponse,
  AplKind,
  AplNetpolResponse,
  AplPolicyResponse,
  AplRecord,
  AplServiceResponse,
  AplTeamObject,
  AplTeamSettingsResponse,
  AplWorkloadResponse,
  App,
  Cloudtty,
  Core,
  GitConfig,
  GiteaUserDeletion,
  GiteaUserDeletionResult,
  HarborUserDeletion,
  HarborUserDeletionResult,
  K8sService,
  ObjWizard,
  Policies,
  Policy,
  SealedSecretManifestResponse,
  Service,
  ServiceSpec,
  Session,
  SessionUser,
  Settings,
  SettingsInfo,
  Team,
  TeamSelfService,
  TestRepoConnect,
  toTeamObject,
  WorkloadName,
} from 'src/otomi-models'
import { getSanitizedErrorMessage, getServiceUrl, getValuesSchema, removeBlankAttributes } from 'src/utils'
import {
  API_NAMESPACE,
  CATALOG_CACHE_PATH,
  cleanEnv,
  CUSTOM_ROOT_CA,
  DEFAULT_PLATFORM_ADMIN_EMAIL,
  EDITOR_INACTIVITY_TIMEOUT,
  GIT_BRANCH,
  GIT_CONFIG_SECRET_NAME,
  GIT_CONFIG_SECRET_NAMESPACE,
  GIT_EMAIL,
  GIT_INIT_MAX_RETRIES,
  GIT_INIT_RETRY_INTERVAL_MS,
  GIT_LOCAL_PATH,
  GIT_PASSWORD,
  GIT_REPO_URL,
  GIT_USER,
  HELM_CHART_CATALOG,
  HIDDEN_APPS,
  KUBECONFIG_ALLOW_INSECURE,
  KUBECONFIG_EXPIRATION_SECONDS,
  KUBECONFIG_SERVICEACCOUNT,
  OBJ_STORAGE_APPS,
  OBJECT_STORAGE_UI_EXCLUSIONS,
  PREINSTALLED_EXCLUDED_APPS,
  TTY_IMAGE_REPOSITORY,
  TTY_IMAGE_TAG,
  VERSIONS,
} from 'src/validators'
import { parse as parseYaml } from 'yaml'
import { getResourceFilePath } from './fileStore/file-map'
import getLatestRemoteCommitSha, { getAuthenticatedUrl } from './git/connect'
import {
  checkPodExists,
  getCloudttyActiveTime,
  getKubernetesVersion,
  getSecretValues,
  getTeamSecretsFromK8s,
  isK8sReachable,
  mergeCanaryServices,
  setApiStatusInConfigMap,
  toK8sService,
  watchPodUntilRunning,
} from './k8s-operations'
import CloudTty, { ttyId } from './tty'
import { isLocalDexSubject } from './clients/dexClient'
import { extractRepositoryRefs, getAuthenticatedGitClient, getGiteaRepoUrls } from './utils/codeRepoUtils'
import {
  createGiteaAdminClient,
  GiteaAdminClient,
  giteaErrorMessage,
  GiteaUser,
  isProtectedGiteaUser,
} from './utils/giteaUtils'
import {
  createHarborAdminClient,
  HARBOR_ADMIN_USERNAME,
  HarborAdminClient,
  harborErrorMessage,
  HarborUser,
  isProtectedHarborUser,
} from './utils/harborUtils'
import { isKnativeSupported } from './utils/k8sUtils'
import { getV1ObjectFromApl } from './utils/manifests'
import { ensureSealedSecretMetadata, extractSecretPaths, getSealedSecretsPEM } from './utils/sealedSecretUtils'
import { defineClusterId, ObjectStorageClient } from './utils/wizardUtils'
import KubeCfgGenerator from './kubecfg'
import { readGitConfig, readGitSettings } from './values/git-config'
import { GIT_WORKTREES_PATH } from './values/worktree'

interface ExcludedApp extends App {
  managed: boolean
}

const debug = Debug('otomi:otomi-stack')

const env = cleanEnv({
  API_NAMESPACE,
  CATALOG_CACHE_PATH,
  CUSTOM_ROOT_CA,
  DEFAULT_PLATFORM_ADMIN_EMAIL,
  EDITOR_INACTIVITY_TIMEOUT,
  GIT_BRANCH,
  GIT_CONFIG_SECRET_NAME,
  GIT_CONFIG_SECRET_NAMESPACE,
  GIT_EMAIL,
  GIT_INIT_MAX_RETRIES,
  GIT_INIT_RETRY_INTERVAL_MS,
  GIT_LOCAL_PATH,
  GIT_PASSWORD,
  GIT_REPO_URL,
  GIT_USER,
  HELM_CHART_CATALOG,
  VERSIONS,
  PREINSTALLED_EXCLUDED_APPS,
  HIDDEN_APPS,
  OBJ_STORAGE_APPS,
  OBJECT_STORAGE_UI_EXCLUSIONS,
  TTY_IMAGE_REPOSITORY,
  TTY_IMAGE_TAG,
  KUBECONFIG_SERVICEACCOUNT,
  KUBECONFIG_EXPIRATION_SECONDS,
  KUBECONFIG_ALLOW_INSECURE,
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
  private cloudTty: CloudTty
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

  getCloudTty() {
    if (!this.cloudTty) {
      this.cloudTty = new CloudTty({
        imageRepository: env.TTY_IMAGE_REPOSITORY,
        imageTag: env.TTY_IMAGE_TAG,
      })
    }
    return this.cloudTty
  }

  async getAppList() {
    return getAppList()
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

  async getSettingsInfo(): Promise<SettingsInfo> {
    const settings = await this.getSettings(['cluster', 'dns', 'otomi', 'smtp', 'ingress'])
    const otomiInfo = pick(settings.otomi, [
      'hasExternalDNS',
      'hasExternalIDP',
      'isPreInstalled',
      'aiEnabled',
      'git.repoUrl',
      'git.branch',
      'git.username',
      'git.email',
    ])
    if (otomiInfo.git?.repoUrl?.includes('gitea-http.gitea.svc.cluster.local')) {
      otomiInfo.git.repoUrl = `https://gitea.${settings.cluster?.domainSuffix}/otomi/values`
    }
    return {
      cluster: pick(settings.cluster, ['name', 'domainSuffix', 'apiServer', 'provider', 'linode']),
      dns: pick(settings.dns, ['zones']),
      otomi: otomiInfo,
      ingressClassNames: map(settings.ingress?.classes, 'className') ?? [],
    } as SettingsInfo
  }

  async createObjWizard(data: ObjWizard, saveSettings: (settings: Settings) => Promise<unknown>): Promise<ObjWizard> {
    const { obj } = await this.getSettings(['obj'])
    const settingsdata = { obj: { ...obj, showWizard: data.showWizard } }
    const createdBuckets = [] as Array<string>
    if (data?.apiToken && data?.regionId) {
      const { cluster } = await this.getSettings(['cluster'])
      let lkeClusterId: undefined | string = defineClusterId(cluster?.name)
      if (lkeClusterId === undefined) {
        return { status: 'error', errorMessage: 'Cluster name is not found.' }
      }

      const bucketNames = {
        cnpg: `lke${lkeClusterId}-cnpg`,
        harbor: `lke${lkeClusterId}-harbor`,
        loki: `lke${lkeClusterId}-loki`,
        gitea: `lke${lkeClusterId}-gitea`,
        'kubeflow-pipelines': `lke${lkeClusterId}-kubeflow-pipelines`,
      }
      const objectStorageClient = new ObjectStorageClient(data.apiToken)
      // Create object storage buckets
      for (const bucket in bucketNames) {
        const bucketLabel = await objectStorageClient.createObjectStorageBucket(
          bucketNames[bucket] as string,
          data.regionId,
        )
        if (bucketLabel instanceof OtomiError) {
          return {
            objBuckets: createdBuckets,
            status: 'error',
            errorMessage: bucketLabel.publicMessage,
          }
        } else {
          createdBuckets.push(bucketLabel)
          debug(`${bucketLabel} bucket is created.`)
        }
      }
      // Create object storage keys
      const objStorageKey = await objectStorageClient.createObjectStorageKey(
        lkeClusterId,
        data.regionId,
        Object.values(bucketNames),
      )

      if (objStorageKey instanceof OtomiError) return { status: 'error', errorMessage: objStorageKey.publicMessage }

      const { access_key, secret_key, regions } = objStorageKey
      // The data.regionId (for example 'eu-central') does not include the zone.
      // However, we need to add the region with the zone suffix (for example 'eu-central-1') in the object storage values.
      // Therefore, we need to extract the region with the zone suffix from the s3_endpoint.
      const { s3_endpoint } = regions.find((region) => region.id === data.regionId) as ObjectStorageKeyRegions
      const [objStorageRegion] = s3_endpoint.split('.')
      debug(`Object Storage keys are created.`)
      // Modify object storage settings
      settingsdata.obj = {
        showWizard: false,
        provider: {
          type: 'linode',
          linode: {
            accessKeyId: access_key,
            buckets: bucketNames,
            region: objStorageRegion,
            secretAccessKey: secret_key,
          },
        },
      }
    }
    await saveSettings(settingsdata as Settings)
    debug('Object storage settings have been configured.')
    return {
      status: 'success',
      regionId: data.regionId,
      objBuckets: createdBuckets,
    } as ObjWizard
  }

  async getSettings(keys?: string[]): Promise<Settings> {
    const settings: Settings = {}
    const settingsFileMaps = getSettingsFileMaps(this.getRepoPath())

    // Deduplicate input
    const keySet = new Set(keys)
    // Early return: if specific keys requested, only fetch those
    if (keySet.size > 0) {
      keySet.forEach((key) => {
        const fileMap = settingsFileMaps.get(key)
        if (!fileMap) return // Skip unknown keys

        const files = this.fileStore.getPlatformResourcesByKind(fileMap.kind)
        for (const [, content] of files) {
          settings[key] = content?.spec || content
        }
      })

      if (keySet.has('otomi')) {
        // Apply otomi nodeSelector transformation if needed
        this.transformOtomiNodeSelector(settings)
        // Merge in Git configuration
        set(settings, 'otomi.git', await readGitSettings())
      }
    } else {
      // No keys specified: fetch all settings
      for (const [name, fileMap] of settingsFileMaps.entries()) {
        const files = this.fileStore.getPlatformResourcesByKind(fileMap.kind)
        for (const [, content] of files) {
          settings[name] = content?.spec || content
        }
      }

      // Apply otomi nodeSelector transformation
      this.transformOtomiNodeSelector(settings)
    }

    await this.mergeEncryptedSecretsIntoSettings(settings, keys, settingsFileMaps)

    return settings
  }

  private async mergeEncryptedSecretsIntoSettings(
    settings: Settings,
    keys: string[] | undefined,
    settingsFileMaps: Map<string, any>,
  ): Promise<void> {
    const valuesSchema = await getValuesSchema()
    const settingKeys = keys && keys.length > 0 ? keys : Array.from(settingsFileMaps.keys())

    for (const settingId of settingKeys) {
      if (!settings[settingId]) continue

      const subSchema = valuesSchema.properties?.[settingId]
      if (!subSchema) continue

      const secretPaths = extractSecretPaths(subSchema)
      if (secretPaths.length === 0) continue

      const sealedSecretName = `${settingId}-secrets`
      const manifest = this.fileStore.getNamespaceResource(
        'AplNamespaceSealedSecret',
        sealedSecretName,
        APL_SECRETS_NAMESPACE,
      )
      if (!manifest) continue

      const encryptedData = (manifest as SealedSecretManifestResponse).spec?.encryptedData || {}
      for (const dotPath of secretPaths) {
        const underscoreKey = dotPath.replace(/\./g, '_')
        if (underscoreKey in encryptedData) {
          set(settings[settingId] as Record<string, any>, dotPath, encryptedData[underscoreKey])
        }
      }
    }
  }

  private transformOtomiNodeSelector(settings: Settings): void {
    const nodeSelector = settings.otomi?.nodeSelector
    if (!Array.isArray(nodeSelector)) {
      const nodeSelectorArray = Object.entries(nodeSelector || {}).map(([name, value]) => ({
        name,
        value,
      }))
      set(settings, 'otomi.nodeSelector', nodeSelectorArray)
    }
  }

  async filterExcludedApp(apps: App | App[], k8sVersion?: string) {
    const preInstalledExcludedApps = env.PREINSTALLED_EXCLUDED_APPS.apps
    const hiddenApps = env.HIDDEN_APPS.apps
    const excludedApps = preInstalledExcludedApps.concat(hiddenApps)
    const settingsInfo = await this.getSettingsInfo()
    if (!Array.isArray(apps)) {
      if (k8sVersion && !isKnativeSupported(k8sVersion) && apps.id === 'knative') {
        // eslint-disable-next-line no-param-reassign
        ;(apps as ExcludedApp).managed = true
        return apps as ExcludedApp
      }
      if (settingsInfo.otomi && settingsInfo.otomi.isPreInstalled && excludedApps.includes(apps.id)) {
        // eslint-disable-next-line no-param-reassign
        ;(apps as ExcludedApp).managed = true
        return apps as ExcludedApp
      }
    } else if (Array.isArray(apps)) {
      let filtered = k8sVersion && !isKnativeSupported(k8sVersion) ? apps.filter((app) => app.id !== 'knative') : apps
      if (settingsInfo.otomi && settingsInfo.otomi.isPreInstalled) {
        return filtered.filter((app) => !excludedApps.includes(app.id))
      } else {
        return filtered
      }
    }
    return apps
  }

  async getTeamApp(teamId: string, id: string): Promise<App | ExcludedApp> {
    const k8sVersion = (await getKubernetesVersion()) as string | undefined
    const app = this.getApp(id)
    this.filterExcludedApp(app, k8sVersion)

    if (teamId === 'admin') return app
    return { id: app.id, enabled: app.enabled }
  }

  getApp(name: string): App {
    const filePath = getResourceFilePath('AplApp', name)
    const content = this.fileStore.get(filePath)

    if (!content) {
      throw new Error(`App ${name} not found`)
    }

    return { values: content.spec, id: content.metadata.name } as App
  }

  async getApps(): Promise<Array<App>> {
    const appList = await this.getAppList()
    const k8sVersion = (await getKubernetesVersion()) as string | undefined

    const allApps = appList.map((id) => {
      return this.getApp(id)
    })

    const providerSpecificApps = (await this.filterExcludedApp(allApps, k8sVersion)) as App[]

    return providerSpecificApps.map((app) => {
      return {
        id: app.id,
        enabled: Boolean(app.values?.enabled ?? true),
      }
    })
  }

  async getTeamApps(teamId: string): Promise<Array<App>> {
    const allApps = await this.getApps()

    if (teamId === 'admin') return allApps

    const core = this.getCore()
    const teamApps = allApps
      .map((app: App) => {
        const isShared = !!core.adminApps.find((a) => a.name === app.id)?.isShared
        const inTeamApps = !!core.teamApps.find((a) => a.name === app.id)
        if (isShared || inTeamApps) return app
      })
      .filter((app): app is App => app !== undefined)

    return teamApps.map((app) => {
      return {
        id: app.id,
        enabled: app.enabled ?? true,
      }
    })
  }

  getTeams(): Array<Team> {
    const teams: Team[] = []
    const teamIds = this.fileStore.getTeamIds()

    for (const teamId of teamIds) {
      const settingsFiles = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamSettingSet', teamId)
      for (const [, content] of settingsFiles) {
        // v1 format: return spec directly
        const team = getV1ObjectFromApl(content as AplTeamSettingsResponse) as Team
        if (team) {
          team.name = team.name || teamId
          teams.push(team as Team)
        }
      }
    }

    return teams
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

  async saveTeamConfigItem(aplTeamObject: AplTeamObject): Promise<AplRecord> {
    debug(
      `Saving ${aplTeamObject.kind} ${aplTeamObject.metadata.name} for team ${aplTeamObject.metadata.labels['apl.io/teamId']}`,
    )

    const filePath = this.fileStore.setTeamResource(aplTeamObject)
    await this.git.writeFile(filePath, aplTeamObject)

    return { filePath, content: aplTeamObject }
  }

  async deleteTeamConfigItem(kind: AplKind, teamId: string, name: string): Promise<string> {
    debug(`Removing ${kind} ${name} for team ${teamId}`)

    const filePath = this.fileStore.deleteTeamResource(kind, teamId, name)
    await this.git.removeFile(filePath)
    return filePath
  }

  getTeamAplNetpols(teamId: string): AplNetpolResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamNetworkControl', teamId)
    return Array.from(files.values()) as AplNetpolResponse[]
  }

  getAllAplNetpols(): AplNetpolResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamNetworkControl')
    return Array.from(files.values()) as AplNetpolResponse[]
  }

  async deleteGiteaUsers(dryRun = false): Promise<GiteaUserDeletion> {
    this.assertGiteaUserDeletionAllowed()
    const adminUsername = this.giteaAdminUsername()
    const gitea = await this.giteaAdminClient(adminUsername)
    if (!(await gitea.isHealthy())) throw new HttpError(503, 'Gitea is not running or not healthy.')
    const users = (await gitea.listUsers()).filter((user) => !isProtectedGiteaUser(user.username, adminUsername))
    const results: GiteaUserDeletionResult[] = []
    for (const user of users) {
      results.push(await this.deleteGiteaUser(gitea, user, dryRun))
    }
    return { dryRun, results }
  }

  private assertGiteaUserDeletionAllowed(): void {
    if (!this.isGiteaEnabled()) throw new BadRequestError('Deleting Gitea users requires Gitea to be enabled.')
  }

  private isGiteaEnabled(): boolean {
    try {
      return !!this.getApp('gitea').values?.enabled
    } catch {
      return false
    }
  }

  private giteaAdminUsername(): string {
    return (this.getApp('gitea').values?.adminUsername as string) || 'otomi-admin'
  }

  private async giteaAdminClient(adminUsername: string): Promise<GiteaAdminClient> {
    const giteaSecrets = await getSecretValues(GITEA_SECRETS_NAME, APL_SECRETS_NAMESPACE)
    if (!giteaSecrets?.adminPassword) {
      const error = new OtomiError('Gitea admin credentials not found')
      error.code = 500
      throw error
    }
    return createGiteaAdminClient(adminUsername, giteaSecrets.adminPassword)
  }

  private async deleteGiteaUser(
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

  async deleteHarborUsers(dryRun = false): Promise<HarborUserDeletion> {
    this.assertHarborUserDeletionAllowed()
    const harbor = await this.harborAdminClient()
    if (!(await harbor.isHealthy())) throw new HttpError(503, 'Harbor is not running or not healthy.')
    const users = (await harbor.listUsers()).filter((user) => !isProtectedHarborUser(user))
    const results: HarborUserDeletionResult[] = []
    for (const user of users) {
      results.push(await this.deleteHarborUser(harbor, user, dryRun))
    }
    return { dryRun, results }
  }

  private assertHarborUserDeletionAllowed(): void {
    if (!this.isHarborEnabled()) throw new BadRequestError('Deleting Harbor users requires Harbor to be enabled.')
  }

  private isHarborEnabled(): boolean {
    try {
      return !!this.getApp('harbor').values?.enabled
    } catch {
      return false
    }
  }

  private async harborAdminClient(): Promise<HarborAdminClient> {
    const platformSecrets = await getSecretValues(PLATFORM_SECRETS_NAME, APL_SECRETS_NAMESPACE)
    if (!platformSecrets?.adminPassword) {
      throw new HttpError(500, 'Admin password not found in platform secrets')
    }
    return createHarborAdminClient(HARBOR_ADMIN_USERNAME, platformSecrets.adminPassword)
  }

  private async deleteHarborUser(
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

  getTeamAplCodeRepos(teamId: string): AplCodeRepoResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamCodeRepo', teamId)
    return Array.from(files.values()) as AplCodeRepoResponse[]
  }

  getAllAplCodeRepos(): AplCodeRepoResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamCodeRepo')
    return Array.from(files.values()) as AplCodeRepoResponse[]
  }

  getAplCodeRepo(teamId: string, name: string): AplCodeRepoResponse {
    const codeRepo = this.fileStore.getTeamResource('AplTeamCodeRepo', teamId, name)
    if (!codeRepo) {
      throw new NotExistError(`Code repo ${name} not found in team ${teamId}`)
    }
    return codeRepo as AplCodeRepoResponse
  }

  async getRepoBranches(codeRepoName: string, teamId: string): Promise<string[]> {
    if (!codeRepoName) return ['HEAD']

    const coderepo = this.getAplCodeRepo(teamId, codeRepoName)
    const { repositoryUrl, secret: secretName } = coderepo.spec
    if (!repositoryUrl) return ['HEAD']
    const giteaValues = this.getApp('gitea').values
    const { cluster } = await this.getSettings(['cluster'])

    try {
      const { git, url, keyPath } = await getAuthenticatedGitClient(
        repositoryUrl,
        teamId,
        cluster?.domainSuffix,
        giteaValues,
        secretName,
      )
      try {
        return await extractRepositoryRefs(url, git)
      } catch (error) {
        const errorMessage = error?.response?.data?.message || error?.message || 'Failed to get repo branches'
        debug('Error getting branches:', errorMessage)
        return []
      } finally {
        if (keyPath && (await pathExists(keyPath))) {
          await unlink(keyPath)
        }
      }
    } catch (error) {
      debug('Error getting branches:', error?.message)
      return []
    }
  }

  async getTestRepoConnect(repositoryUrl: string, teamId: string, secretName: string): Promise<TestRepoConnect> {
    const giteaValues = this.getApp('gitea').values
    const { cluster } = await this.getSettings(['cluster'])

    try {
      const { git, url, keyPath } = await getAuthenticatedGitClient(
        repositoryUrl,
        teamId,
        cluster?.domainSuffix,
        giteaValues,
        secretName,
      )
      try {
        await git.listRemote([url])
        return { status: 'success' }
      } catch (error) {
        const errorMessage = error?.response?.data?.message || error?.message
        debug('Error testing repo connection:', errorMessage)
        return {
          status: 'failed',
          message:
            'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.',
        }
      } finally {
        if (keyPath && (await pathExists(keyPath))) {
          await unlink(keyPath)
        }
      }
    } catch (error) {
      debug('Error testing repo connection:', error?.message)
      return {
        status: 'failed',
        message:
          'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.',
      }
    }
  }

  async getInternalRepoUrls(teamId: string): Promise<string[]> {
    if ((env.isDev && !(await isK8sReachable())) || !teamId || teamId === 'admin') return []
    const gitea = this.getApp('gitea')
    if (!gitea?.values?.enabled) return []
    const { cluster } = await this.getSettings(['cluster'])
    const username = (gitea.values?.adminUsername as string) || 'otomi-admin'
    const giteaSecrets = await getSecretValues(GITEA_SECRETS_NAME, APL_SECRETS_NAMESPACE)
    const password = giteaSecrets?.adminPassword
    const orgName = `team-${teamId}`
    const domainSuffix = cluster?.domainSuffix
    const internalRepoUrls = (await getGiteaRepoUrls(username, password, orgName, domainSuffix)) || []
    return internalRepoUrls
  }

  async getDashboard(teamId: string): Promise<Array<any>> {
    const codeRepos = teamId ? this.getTeamAplCodeRepos(teamId) : this.getAllAplCodeRepos()
    const builds = teamId ? this.getTeamAplBuilds(teamId) : this.getAllAplBuilds()
    const workloads = teamId ? this.getTeamAplWorkloads(teamId) : this.getAllAplWorkloads()
    const services = teamId ? this.getTeamAplServices(teamId) : this.getAllAplServices()
    const secrets = teamId ? this.getAplSealedSecrets(teamId) : this.getAllAplSealedSecrets()
    const netpols = teamId ? this.getTeamAplNetpols(teamId) : this.getAllAplNetpols()

    return [
      { name: 'code-repositories', count: codeRepos?.length },
      { name: 'container-images', count: builds?.length },
      { name: 'workloads', count: workloads?.length },
      { name: 'services', count: services?.length },
      { name: 'secrets', count: secrets?.length },
      { name: 'network-policies', count: netpols?.length },
    ]
  }

  getTeamAplBuilds(teamId: string): AplBuildResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamBuild', teamId)
    return Array.from(files.values()) as AplBuildResponse[]
  }

  getAllAplBuilds(): AplBuildResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamBuild')
    return Array.from(files.values()) as AplBuildResponse[]
  }

  getTeamPolicies(teamId: string): Policies {
    const policies = {}
    this.getTeamAplPolicies(teamId).forEach((policy) => {
      policies[policy.metadata.name] = policy.spec
    })
    return policies
  }

  getTeamAplPolicies(teamId: string): AplPolicyResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamPolicy', teamId)
    return Array.from(files.values()) as AplPolicyResponse[]
  }

  getAllPolicies(): Record<string, Policies> {
    const teamPolicies: Record<string, Policies> = {}
    const teamIds = this.fileStore.getTeamIds()
    teamIds.forEach((teamId) => {
      teamPolicies[teamId] = this.getTeamPolicies(teamId)
    })
    return teamPolicies
  }

  getPolicy(teamId: string, id: string): Policy {
    return this.getAplPolicy(teamId, id).spec
  }

  getAplPolicy(teamId: string, id: string): AplPolicyResponse {
    const policy = this.fileStore.getTeamResource('AplTeamPolicy', teamId, id)
    if (!policy) {
      throw new NotExistError(`Policy ${id} not found in team ${teamId}`)
    }
    return policy as AplPolicyResponse
  }

  async getK8sVersion(): Promise<string> {
    return (await getKubernetesVersion()) as string
  }

  async connectCloudtty(teamId: string, sessionUser: SessionUser): Promise<Cloudtty> {
    const isAdmin = sessionUser.isPlatformAdmin
    if (!isAdmin && !sessionUser.teams.includes(teamId)) {
      throw new ForbiddenError('Cannot open a cloud shell in a team you are not a member of.')
    }
    const targetNamespace = isAdmin ? 'team-admin' : `team-${teamId}`
    if (!sessionUser.sub) {
      debug('No user sub found, cannot connect to shell.')
      throw new OtomiError(500, 'No user sub found, cannot connect to shell.')
    }
    const id = ttyId(sessionUser.sub)
    const ttyName = `tty-${id}`
    const variables = {
      FQDN: '',
      SUB: sessionUser.sub,
    }
    try {
      const { cluster } = await this.getSettings(['cluster'])
      variables.FQDN = cluster?.domainSuffix || ''
    } catch (error) {
      debug('Error getting cluster settings for cloudtty:', error.message)
    }
    if (!variables.FQDN) {
      debug('No cluster domain suffix found, cannot connect to shell.')
      throw new OtomiError(500, 'No cluster domain suffix found, cannot connect to shell.')
    }

    // if cloudtty shell does not exists then check if the pod is running and return it
    if (await checkPodExists(targetNamespace, ttyName)) {
      return { iFrameUrl: `https://tty.${variables.FQDN}/${id}` }
    }

    await this.getCloudTty().createTty(teamId, sessionUser, variables.FQDN)
    await watchPodUntilRunning(targetNamespace, ttyName)

    // check the pod every 30 minutes and terminate it after 2 hours of inactivity
    const ISACTIVE_INTERVAL = 30 * 60 * 1000
    const TERMINATE_TIMEOUT = 2 * 60 * 60 * 1000
    const intervalId = setInterval(() => {
      getCloudttyActiveTime(targetNamespace, ttyName).then(async (activeTime: number) => {
        if (activeTime > TERMINATE_TIMEOUT) {
          await this.getCloudTty().deleteTty(teamId, sessionUser)
          clearInterval(intervalId)
          debug(`Cloudtty terminated after ${TERMINATE_TIMEOUT / (60 * 60 * 1000)} hours of inactivity`)
        }
      })
    }, ISACTIVE_INTERVAL)

    return { iFrameUrl: `https://tty.${variables.FQDN}/${id}` }
  }

  async deleteCloudtty(teamId: string, sessionUser: SessionUser): Promise<void> {
    if (!sessionUser.isPlatformAdmin && !sessionUser.teams.includes(teamId)) {
      throw new ForbiddenError('Cannot delete a cloud shell in a team you are not a member of.')
    }
    await this.getCloudTty().deleteTty(teamId, sessionUser)
  }

  getTeamAplWorkloads(teamId: string): AplWorkloadResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamWorkload', teamId)
    return Array.from(files.values()) as AplWorkloadResponse[]
  }

  getAllAplWorkloadNames(): WorkloadName[] {
    const workloads = this.getAllAplWorkloads().map((workload) => {
      const teamId = workload.metadata.labels['apl.io/teamId']
      return {
        metadata: {
          name: workload.metadata.name,
          namespace: teamId ? `team-${teamId}` : undefined,
        },
      }
    })
    return workloads
  }

  getAllAplWorkloads(): AplWorkloadResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamWorkload')
    return Array.from(files.values()) as AplWorkloadResponse[]
  }

  getAllAplServices(): AplServiceResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamService')
    return Array.from(files.values()) as AplServiceResponse[]
  }

  getTeamAplServices(teamId: string): AplServiceResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamService', teamId)
    return Array.from(files.values()) as AplServiceResponse[]
  }

  /** A conflict means git holds changes the FileStore doesn't have yet, so Root syncs before the user retries. */
  private async saveToGit(rootStack: OtomiStack): Promise<boolean> {
    try {
      return await this.git.save(this.editor!)
    } catch (e) {
      if (e instanceof GitConflictError) {
        await rootStack
          .requestSync()
          .catch((err) => debug(`Sync after conflict failed: ${getSanitizedErrorMessage(err)}`))
      }
      throw e
    }
  }

  async doDeployments(aplRecords: AplRecord[]): Promise<void> {
    const rootStack = await getSessionStack()

    try {
      // Commit and push Git changes
      const committed = await this.saveToGit(rootStack)
      // nothing was committed, so these records can be older than what Root holds
      if (!committed) return

      for (const aplRecord of aplRecords) {
        rootStack.fileStore.set(aplRecord.filePath, aplRecord.content)
      }

      rootStack.reloadAfterPublish()
      debug(`Updated root stack values with ${this.sessionId} changes`)
    } catch (e) {
      e.message = getSanitizedErrorMessage(e)
      throw e
    }
  }

  async doDeployment(aplRecord: AplRecord): Promise<void> {
    const rootStack = await getSessionStack()

    try {
      // Commit and push Git changes
      const committed = await this.saveToGit(rootStack)
      // nothing was committed, so these records can be older than what Root holds
      if (!committed) return

      rootStack.fileStore.set(aplRecord.filePath, aplRecord.content)

      rootStack.reloadAfterPublish()
      debug(`Updated root stack values with ${this.sessionId} changes`)
    } catch (e) {
      e.message = getSanitizedErrorMessage(e)
      throw e
    }
  }

  async doDeleteDeployment(filePaths: string[]): Promise<void> {
    const rootStack = await getSessionStack()

    try {
      // Commit and push Git changes
      const committed = await this.saveToGit(rootStack)
      // nothing was committed, so these records can be older than what Root holds
      if (!committed) return

      for (const filePath of filePaths) {
        rootStack.fileStore.delete(filePath)
      }

      rootStack.reloadAfterPublish()
      debug(`Updated root stack values with ${this.sessionId} changes`)
    } catch (e) {
      e.message = getSanitizedErrorMessage(e)
      throw e
    }
  }

  apiClient?: CoreV1Api

  getApiClient(): CoreV1Api {
    if (this.apiClient) return this.apiClient
    const kc = new KubeConfig()
    kc.loadFromDefault()
    this.apiClient = kc.makeApiClient(CoreV1Api)
    return this.apiClient
  }

  async getK8sPodLabelsForWorkload(workloadName: string, namespace?: string): Promise<Record<string, string>> {
    console.log('Fetching pod labels for workload', workloadName, namespace)
    const api = this.getApiClient()
    const istioKey = 'service.istio.io/canonical-name'
    const otomiKey = 'otomi.io/app'
    const instanceKey = 'app.kubernetes.io/instance'
    const nameKey = 'app.kubernetes.io/name'

    // Helper to list pods by label selector
    const listPods = async (labelSelector: string) =>
      namespace
        ? await api.listNamespacedPod({ namespace, labelSelector })
        : await api.listPodForAllNamespaces({ labelSelector })

    // 1. Primary selector: Istio canonical name
    let selector = `${istioKey}=${workloadName}`
    let res = await listPods(selector)
    let pods = res.items

    // 2. Otomi app label
    if (pods.length === 0) {
      selector = `${otomiKey}=${workloadName}`
      res = await listPods(selector)
      pods = res.items
    }

    // 3. app.kubernetes.io/instance
    if (pods.length === 0) {
      selector = `${instanceKey}=${workloadName}`
      res = await listPods(selector)
      pods = res.items
    }

    // 4. app.kubernetes.io/name
    if (pods.length === 0) {
      selector = `${nameKey}=${workloadName}`
      res = await listPods(selector)
      pods = res.items
    }

    const excludedLabels = ['helm.sh/chart', 'app.kubernetes.io/managed-by']
    const filteredLabels = Object.fromEntries(
      Object.entries(pods[0]?.metadata?.labels ?? {}).filter(([key]) => !excludedLabels.includes(key)),
    )
    // Return labels of the first matching pod, or empty object
    return pods.length > 0 ? filteredLabels : {}
  }

  async listUniquePodNamesByLabel(labelSelector: string, namespace?: string): Promise<string[]> {
    const api = this.getApiClient()

    // fetch pods, either namespaced or all
    const res = namespace
      ? await api.listNamespacedPod({ namespace, labelSelector })
      : await api.listPodForAllNamespaces({ labelSelector })

    const allPods = res.items
    if (allPods.length === 0) return []

    const seenBases = new Set<string>()
    const names: string[] = []

    for (const pod of allPods) {
      const fullName = pod.metadata?.name || ''
      // derive “base” by stripping off the last dash-segment
      const base = fullName.includes('-') ? fullName.substring(0, fullName.lastIndexOf('-')) : fullName

      if (!seenBases.has(base)) {
        seenBases.add(base)
        names.push(fullName)
      }
    }

    return names
  }

  async getK8sServices(teamId: string): Promise<Array<K8sService>> {
    if (env.isDev && !(await isK8sReachable())) return []

    const { items } = await this.getApiClient().listNamespacedService({ namespace: `team-${teamId}` })
    const mapped = items.flatMap((item) => toK8sService(item) ?? [])

    return mergeCanaryServices(mapped)
  }

  async getKubecfg(teamId: string, sessionUser: SessionUser): Promise<Record<string, any>> {
    this.getAplTeam(teamId) // will throw if not existing
    const isAdmin = sessionUser.isPlatformAdmin
    if (!isAdmin && !sessionUser.teams.includes(teamId)) {
      throw new ForbiddenError('Cannot generate a kubeconfig for a team you are not a member of.')
    }
    const targetNamespace = `team-${teamId}`
    const saNamespace = isAdmin ? 'team-admin' : targetNamespace
    if (typeof sessionUser.sub !== 'string' || !sessionUser.sub) {
      debug('No user sub found, cannot create kubeconfig.')
      throw new OtomiError(500, 'No user sub found, cannot create kubeconfig.')
    }
    const {
      cluster: { name, apiServer },
    } = (await this.getSettings(['cluster'])) as Record<string, any>
    if (!apiServer) {
      throw new ValidationError('Cluster API server URL is not defined in settings, cannot generate kubeconfig.')
    }
    const cfgGenerator = new KubeCfgGenerator({
      serviceAccount: env.KUBECONFIG_SERVICEACCOUNT,
      clusterName: name,
      apiServer,
      expirationSeconds: env.KUBECONFIG_EXPIRATION_SECONDS,
      allowInsecure: env.KUBECONFIG_ALLOW_INSECURE,
    })
    return await cfgGenerator.getKubeCfg(saNamespace, targetNamespace, sessionUser.sub)
  }

  async getDockerConfig(teamId: string): Promise<string> {
    this.getAplTeam(teamId) // will throw if not existing
    const client = this.getApiClient()
    const namespace = `team-${teamId}`
    const secretName = 'harbor-pushsecret'
    const secret = await client.readNamespacedSecret({ name: secretName, namespace })
    return Buffer.from(secret.data!['.dockerconfigjson'], 'base64').toString('ascii')
  }

  getAllAplSealedSecrets(): SealedSecretManifestResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('SealedSecret')
    return Array.from(files.values()).map((secret) => {
      const manifest = secret as SealedSecretManifestResponse
      // Derive teamId from namespace (format: team-{teamId})
      const teamId = manifest.metadata.namespace?.replace(/^team-/, '') || manifest.metadata.labels?.['apl.io/teamId']
      return teamId ? ensureSealedSecretMetadata(manifest, teamId) : manifest
    })
  }

  getAplNamespacesWithSealedSecrets(): string[] {
    return this.fileStore.getNamespacesWithSealedSecrets()
  }

  getAplSealedSecrets(teamId: string): SealedSecretManifestResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('SealedSecret', teamId)
    return Array.from(files.values()).map((secret) =>
      ensureSealedSecretMetadata(secret as SealedSecretManifestResponse, teamId),
    )
  }

  async getSecretsFromK8s(teamId: string): Promise<Array<string>> {
    if (env.isDev && !(await isK8sReachable())) return []
    return await getTeamSecretsFromK8s(`team-${teamId}`)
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

  async transformService(service: AplServiceResponse): Promise<Record<string, any>> {
    const serviceSpec = service.spec
    const serviceMeta = {
      name: service.metadata.name,
      teamId: service.metadata.labels['apl.io/teamId'],
    }
    const publicIngressFields = ['paths', 'type', 'ingressClassName', 'headers', 'useCname', 'cname']
    const inService = omit(serviceSpec, publicIngressFields)

    const { cluster, dns } = await this.getSettings(['cluster', 'dns'])
    const managedByKnative = service.spec.ksvc?.predeployed ? true : false
    const url = getServiceUrl({
      name: service.metadata.name,
      teamId: service.metadata.labels['apl.io/teamId'],
      cluster,
      dns,
      managedByKnative,
    })
    return removeBlankAttributes({
      ...serviceMeta,
      ...inService,
      ingress: {
        ...pick(serviceSpec, publicIngressFields),
        subdomain: url.subdomain,
      },
    })
  }

  convertDbServiceToValues(svc: Service): ServiceSpec {
    const { name } = svc
    const svcCommon = omit(svc, ['name', 'ingress', 'path'])
    if (svc.ingress?.type === 'public') {
      const { ingress } = svc
      return {
        name,
        ...svcCommon,
        ...pick(ingress, ['paths', 'tlsPass', 'ingressClassName', 'headers', 'useCname', 'cname']),
      }
    } else {
      return {
        name,
        ...svcCommon,
      }
    }
  }

  private async getVersions(currentSha: string): Promise<Record<string, string>> {
    const { otomi } = await this.getSettings(['otomi'])
    return {
      core: otomi?.version ?? env.VERSIONS.core,
      api: env.VERSIONS.api ?? process.env.npm_package_version!,
      console: env.VERSIONS.console,
      values: currentSha,
    }
  }

  // Best-effort: a Dex failure here must not block the client's logout flow.
  async getSession(user: SessionUser): Promise<Session> {
    const rootStack = await getSessionStack()
    const valuesSchema = await getValuesSchema()
    const currentSha = rootStack.git.commitSha
    const { obj } = await this.getSettings(['obj'])
    const objStorageRegions = await this.getObjStorageRegions()
    const data: Session = {
      ca: env.CUSTOM_ROOT_CA,
      core: this.getCore() as Record<string, any>,
      corrupt: rootStack.git.corrupt,
      editor: this.editor,
      inactivityTimeout: env.EDITOR_INACTIVITY_TIMEOUT,
      sealedSecretsPEM: await getSealedSecretsPEM(),
      user,
      defaultPlatformAdminEmail: env.DEFAULT_PLATFORM_ADMIN_EMAIL,
      canResetPassword: user.email !== env.DEFAULT_PLATFORM_ADMIN_EMAIL && isLocalDexSubject(user.sub),
      objectStorage: {
        showWizard: obj?.showWizard ?? true,
        objStorageApps: env.OBJ_STORAGE_APPS,
        objStorageRegions,
      },
      versions: await this.getVersions(currentSha),
      valuesSchema,
    }
    return data
  }

  private async getObjStorageRegions() {
    const allRegions: Region[] = []
    try {
      let page = 1
      let totalPages: number
      do {
        const response: ResourcePage<Region> = await getRegions({ page, page_size: 500 })
        allRegions.push(...response.data)
        totalPages = response.pages
        page++
      } while (page <= totalPages)
    } catch (error) {
      debug('Error fetching object storage regions:', error.message)
    }
    const objStorageRegions = allRegions
      .filter(
        (region) =>
          region.capabilities?.includes('Object Storage') && !env.OBJECT_STORAGE_UI_EXCLUSIONS.includes(region.id),
      )
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ id, label }) => ({ id, label }))
    return objStorageRegions
  }
}
