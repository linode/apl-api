import { ApiException, CoreV1Api, KubeConfig, V1Secret } from '@kubernetes/client-node'
import Debug from 'debug'
import { CleanOptions } from 'simple-git'

import { getRegions, ObjectStorageKeyRegions, Region, ResourcePage } from '@linode/api-v4'
import { existsSync, rmSync } from 'fs'
import { pathExists, unlink } from 'fs-extra'
import { readFile } from 'fs/promises'
import { generate as generatePassword } from 'generate-password'
import { cloneDeep, isEmpty, isEqual, map, merge, omit, pick, set, unset } from 'lodash'
import { getAppList, getAppSchema } from 'src/app'
import {
  APL_SECRETS_NAMESPACE,
  APL_USERS_NAMESPACE,
  GIT_DEFAULT_CONFIG,
  GIT_LEGACY_CONFIG,
  GITEA_SECRETS_NAME,
  PLATFORM_SECRETS_NAME,
} from 'src/constants'
import {
  AlreadyExists,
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
import { cleanAllSessions, cleanSession, getSessionStack, lockApi } from 'src/middleware'
import {
  AplAgentRequest,
  AplAgentResponse,
  AplAIModelResponse,
  AplBuildRequest,
  AplBuildResponse,
  AplCatalogChartResponse,
  AplCatalogRequest,
  AplCatalogResponse,
  AplCodeRepoRequest,
  AplCodeRepoResponse,
  AplKind,
  AplKnowledgeBaseRequest,
  AplKnowledgeBaseResponse,
  AplNetpolRequest,
  AplNetpolResponse,
  AplObject,
  AplPlatformObject,
  AplPolicyRequest,
  AplPolicyResponse,
  AplRecord,
  AplServiceRequest,
  AplServiceResponse,
  AplTeamObject,
  AplTeamSettingsRequest,
  AplTeamSettingsResponse,
  AplWorkloadRequest,
  AplWorkloadResponse,
  App,
  Build,
  buildPlatformObject,
  buildTeamObject,
  Cloudtty,
  Core,
  DeepPartial,
  GitConfig,
  K8sService,
  Netpol,
  ObjWizard,
  Policies,
  Policy,
  SealedSecretManifestRequest,
  SealedSecretManifestResponse,
  Service,
  ServiceSpec,
  Session,
  KeycloakUserImport,
  KeycloakUserImportResult,
  GiteaUserDeletion,
  GiteaUserDeletionResult,
  HarborUserDeletion,
  HarborUserDeletionResult,
  SessionUser,
  Settings,
  SettingsInfo,
  Team,
  TeamSelfService,
  TestRepoConnect,
  toPlatformObject,
  toTeamObject,
  User,
  Workload,
  WorkloadName,
  WorkloadValues,
} from 'src/otomi-models'
import {
  arrayToObject,
  getSanitizedErrorMessage,
  getServiceUrl,
  getValuesSchema,
  removeBlankAttributes,
} from 'src/utils'
import { assertServiceNameNotReserved } from 'src/utils/serviceUtils'
import { deepQuote } from 'src/utils/yamlUtils'
import {
  API_NAMESPACE,
  AUTH_PROVIDER,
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
  KNOWLEDGE_BASE_KIND,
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
import { v4 as uuidv4 } from 'uuid'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { getAIModels } from './ai/aiModelHandler'
import { DatabaseCR } from './ai/DatabaseCR'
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
  readUserSecretsFromK8s,
  setApiStatusInConfigMap,
  toK8sService,
  UserSecretData,
  watchPodUntilRunning,
} from './k8s-operations'
import CloudTty, { ttyId } from './tty'
import {
  createDexPassword,
  decodeDexUserId,
  deleteDexPassword,
  deleteDexUserIdentity,
  DexProvisionError,
  listDexPasswords,
  listUserIdentitiesByUserId,
  Password,
  terminateSessionsByUser,
  updateDexPassword,
  verifyDexPassword,
  withDexGroupLock,
} from './clients/dexClient'
import {
  extractRepositoryRefs,
  getAuthenticatedGitClient,
  getGiteaRepoUrls,
  normalizeRepoUrl,
} from './utils/codeRepoUtils'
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
import { hashPassword } from './utils/passwordUtils'
import {
  createUserSealedSecret,
  encryptAndMergeSecrets,
  ensureEncryptedData,
  ensureSealedSecretMetadata,
  extractSecretPaths,
  extractSettingsSecrets,
  filterChangedSecrets,
  getSealedSecretsPEM,
  removeSettingsSecrets,
  sealedSecretManifest,
} from './utils/sealedSecretUtils'
import {
  deriveDexGroups,
  dexPasswordToUser,
  getKeycloakUsers,
  getUserSecretData,
  isValidUsername,
  listUserSecretData,
  userSecretDataToUser,
} from './utils/userUtils'
import { defineClusterId, ObjectStorageClient } from './utils/wizardUtils'
import { fetchWorkloadCatalog } from './utils/workloadUtils'
import KubeCfgGenerator from './kubecfg'

interface ExcludedApp extends App {
  managed: boolean
}

const debug = Debug('otomi:otomi-stack')

const env = cleanEnv({
  API_NAMESPACE,
  AUTH_PROVIDER,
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
  KNOWLEDGE_BASE_KIND,
  OBJECT_STORAGE_UI_EXCLUSIONS,
  TTY_IMAGE_REPOSITORY,
  TTY_IMAGE_TAG,
  KUBECONFIG_SERVICEACCOUNT,
  KUBECONFIG_EXPIRATION_SECONDS,
  KUBECONFIG_ALLOW_INSECURE,
})

export const rootPath = '/tmp/otomi/values'
const clusterSettingsFilePath = 'env/settings/cluster.yaml'
const MIN_USER_PASSWORD_LENGTH = 8
const MAX_USER_PASSWORD_BYTES = 72

function getTeamSealedSecretsValuesFilePath(teamId: string, sealedSecretsName: string): string {
  return `env/teams/${teamId}/sealedsecrets/${sealedSecretsName}.yaml`
}

function getNamespaceSealedSecretsValuesFilePath(namespace: string, sealedSecretsName: string): string {
  return `env/manifests/namespaces/${namespace}/sealedsecrets/${sealedSecretsName}.yaml`
}

function getTeamWorkloadValuesManagedFilePath(teamId: string, workloadName: string): string {
  return `env/teams/${teamId}/workloadValues/${workloadName}.managed.yaml`
}

function getTeamWorkloadValuesFilePath(teamId: string, workloadName: string): string {
  return `env/teams/${teamId}/workloadValues/${workloadName}.yaml`
}

function getTeamKnowledgeBaseValuesFilePath(teamId: string, knowledgeBaseName: string): string {
  return `env/teams/${teamId}/knowledgebases/${knowledgeBaseName}`
}

function getTeamDatabaseValuesFilePath(teamId: string, databaseName: string): string {
  return `env/teams/${teamId}/databases/${databaseName}`
}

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
    return `${rootPath}/${this.sessionId}`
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
      this.gitConfig = await this.getGitConfig()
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
      this.gitConfig = await this.getGitConfig()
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
        this.gitConfig = await this.getGitConfig()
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
      'oidc.authenticationLayer',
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

  async createObjWizard(data: ObjWizard): Promise<ObjWizard> {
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
    await this.editSettings(settingsdata as Settings, 'obj')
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
        set(settings, 'otomi.git', await this.getGitSettings())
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

  /**
   * Extracts secrets from settings data, encrypts changed values,
   * merges with existing sealed secret, and saves the result.
   */
  private async extractAndStoreSettingsSecrets(
    settingId: string,
    updatedSettingsData: Record<string, any>,
  ): Promise<AplRecord | undefined> {
    const valuesSchema = await getValuesSchema()
    const subSchema = valuesSchema.properties?.[settingId]
    if (!subSchema) return undefined

    const secretPaths = extractSecretPaths(subSchema)
    const newSecrets = extractSettingsSecrets(secretPaths, updatedSettingsData[settingId])
    if (Object.keys(newSecrets).length === 0) return undefined

    const sealedSecretName = `${settingId}-secrets`
    const sealedSecretPath = getNamespaceSealedSecretsValuesFilePath(APL_SECRETS_NAMESPACE, sealedSecretName)

    const existingManifest = await this.git.readFile(sealedSecretPath)
    const existingEncryptedData: Record<string, string> =
      (existingManifest?.spec?.encryptedData as Record<string, string>) || {}

    const changedSecrets = filterChangedSecrets(newSecrets, existingEncryptedData)
    const mergedEncryptedData = await encryptAndMergeSecrets(
      sealedSecretName,
      APL_SECRETS_NAMESPACE,
      changedSecrets,
      existingEncryptedData,
    )

    return this.saveNamespaceSealedSecret(APL_SECRETS_NAMESPACE, {
      kind: 'SealedSecret',
      metadata: { name: sealedSecretName },
      spec: {
        encryptedData: mergedEncryptedData,
        template: {
          type: 'kubernetes.io/opaque',
          immutable: false,
          metadata: { name: sealedSecretName, namespace: APL_SECRETS_NAMESPACE },
        },
      },
    })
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

  async editSettings(data: Settings, settingId: string): Promise<Settings> {
    const settings = await this.getSettings()
    const updatedSettingsData: any = { ...data }
    if (settingId === 'otomi') {
      // convert otomi.nodeSelector to object
      if (Array.isArray(updatedSettingsData.otomi?.nodeSelector)) {
        const nodeSelectorArray = updatedSettingsData.otomi.nodeSelector
        const nodeSelectorObject = nodeSelectorArray.reduce((acc, { name, value }) => {
          return { ...acc, [name]: value }
        }, {})
        updatedSettingsData.otomi.nodeSelector = nodeSelectorObject
      }
      const updatedGitSettings = updatedSettingsData.otomi?.git as GitConfig
      if (updatedGitSettings?.repoUrl && updatedGitSettings?.password) {
        // For backwards compatibility, update only if provided data is sufficient, but do not raise an error
        await this.storeGitConfig(updatedGitSettings)
      }
      unset(updatedSettingsData, 'otomi.git')
    }

    const sealedSecretRecord = await this.extractAndStoreSettingsSecrets(settingId, updatedSettingsData)

    // Strip secrets from settings before disk storage
    const valuesSchema = await getValuesSchema()
    const subSchema = valuesSchema.properties?.[settingId]
    if (subSchema) {
      const secretPaths = extractSecretPaths(subSchema)
      const diskData = cloneDeep(updatedSettingsData[settingId])
      removeSettingsSecrets(secretPaths, diskData)
      settings[settingId] = removeBlankAttributes(diskData as Record<string, any>)
    } else {
      settings[settingId] = removeBlankAttributes(updatedSettingsData[settingId] as Record<string, any>)
    }

    const settingKindMap = getSettingsFileMaps(this.getRepoPath())
    const kind = settingKindMap.get(settingId)
    if (!kind) {
      throw new Error(`Unknown settingId ${settingId}`)
    }
    const filePath = getResourceFilePath(kind.kind, settingId)
    const spec = settings[settingId]
    const aplObject = toPlatformObject(kind.kind, settingId, spec)

    this.fileStore.set(filePath, aplObject)

    await this.saveSettings()
    const aplRecords: AplRecord[] = [{ filePath, content: aplObject }]
    if (sealedSecretRecord) aplRecords.push(sealedSecretRecord)
    await this.doDeployments(aplRecords)

    // Return settings with secret values from the incoming data
    settings[settingId] = removeBlankAttributes(updatedSettingsData[settingId] as Record<string, any>)
    return settings
  }

  async migrateGitSettings(params: GitConfig, remoteHasContent: boolean): Promise<void> {
    const rootStack = await getSessionStack()
    const { repoUrl, branch } = rootStack.gitConfig
    const isDifferentRepo = repoUrl !== params.repoUrl || branch !== params.branch
    if (isDifferentRepo) {
      // Do not migrate on credential or identity change only
      if (remoteHasContent) {
        throw new BadRequestError(`Branch ${params.branch} in repository is not empty`)
      }
      if (!params.repoUrl.includes('git-server.git-server.svc.cluster.local')) {
        // Deactivate the git-server app before pushing commit to new repo
        const filePath = getResourceFilePath('AplApp', 'git-server')
        const aplApp = this.fileStore.get(filePath)
        if (aplApp && aplApp.spec?.enabled !== false) {
          set(aplApp, 'spec.enabled', false)
          await this.saveAppToggle(aplApp)
        }
      }
      await this.commitAndPushMigration(params)
    }
    await this.storeGitConfig(params)
  }

  private async getClusterGitConfig(): Promise<Partial<GitConfig>> {
    const api = this.getApiClient()
    const decodedData = {}
    const defaults: Partial<GitConfig> = {
      password: '',
    }
    try {
      const { data } = await api.readNamespacedSecret({
        name: env.GIT_CONFIG_SECRET_NAME,
        namespace: env.GIT_CONFIG_SECRET_NAMESPACE,
      })
      Object.entries(data || {}).forEach(([key, value]) => {
        decodedData[key] = Buffer.from(value, 'base64').toString('utf-8')
      })
    } catch (error) {
      if (process.env.NODE_ENV === 'development') {
        debug('Could not read Git config from cluster, continuing with development defaults')
        defaults.repoUrl = ''
      } else if (!(error instanceof ApiException && error.code === 404)) {
        throw error
      }
    }
    return {
      ...defaults,
      ...decodedData,
    }
  }

  /**
   * Retrieves Git configuration from given values or the cluster (if available).
   *
   * Missing data is filled with defaults. Environment variables take precedence if set.
   */
  private async getGitConfig(inputConfig?: Partial<GitConfig>): Promise<GitConfig> {
    let gitConfig
    if (process.env.NODE_ENV === 'test' || env.GIT_REPO_URL?.startsWith('file://')) {
      gitConfig = { password: '', ...GIT_DEFAULT_CONFIG, repoUrl: '' }
    } else {
      gitConfig = {
        ...GIT_DEFAULT_CONFIG,
        ...(inputConfig || (await this.getClusterGitConfig())),
      }
    }
    if ([GIT_DEFAULT_CONFIG.repoUrl, GIT_LEGACY_CONFIG.repoUrl].includes(gitConfig.repoUrl) && !gitConfig.username) {
      // On legacy (Gitea) and default configurations, assume otomi-admin login
      gitConfig.username = 'otomi-admin'
    }

    const envConfig = {
      branch: env.GIT_BRANCH,
      email: env.GIT_EMAIL,
      repoUrl: env.GIT_REPO_URL,
      username: env.GIT_USER,
      password: env.GIT_PASSWORD,
    }
    Object.entries(envConfig).forEach(([key, value]) => {
      if (value) {
        gitConfig[key] = value
      }
    })
    return gitConfig
  }

  async getGitSettings(): Promise<{
    repoUrl?: string
    branch?: string
    username?: string
    email?: string
  }> {
    const gitConfig = await this.getGitConfig()
    return pick(gitConfig, ['repoUrl', 'branch', 'username', 'email'])
  }

  private async storeGitConfig(gitConfig: GitConfig): Promise<void> {
    const api = this.getApiClient()
    const encodedData = {}
    Object.entries(gitConfig).forEach(([key, value]) => {
      if (value) {
        encodedData[key] = Buffer.from(value).toString('base64')
      }
    })
    const name = env.GIT_CONFIG_SECRET_NAME
    const namespace = env.GIT_CONFIG_SECRET_NAMESPACE
    const secret: V1Secret = {
      metadata: {
        name,
        namespace,
      },
      data: encodedData,
      type: 'Opaque',
    }
    try {
      await api.createNamespacedSecret({ namespace, body: secret })
    } catch (error) {
      if (error instanceof ApiException && error.code === 409) {
        await api.replaceNamespacedSecret({ namespace, name, body: secret })
      } else {
        throw error
      }
    }
    this.gitConfig = await this.getGitConfig(gitConfig)

    // validate the root stack instead of this one, which resets all sessions only if necessary
    const rootStack = await getSessionStack()
    rootStack.gitConfig = this.gitConfig
    await rootStack.refreshGitClient()
  }

  private async commitAndPushMigration(newGitConfig: GitConfig): Promise<void> {
    try {
      await this.git.commit(this.editor!)
      await this.git.pushToNewRemote(newGitConfig)
      await cleanSession(this.sessionId!)
    } catch (e) {
      e.message = getSanitizedErrorMessage(e)
      throw e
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

  async editApp(teamId: string, id: string, data: App): Promise<App> {
    let app: App = this.getApp(id)
    // Only merge editable data sections
    const updatedValues = {
      enabled: !!data.values?.enabled,
      values: omit(data.values, ['enabled', '_rawValues']),
      rawValues: (data.values?._rawValues as Record<string, any>) || undefined,
    }
    app = { ...app, ...updatedValues }

    const filePath = getResourceFilePath('AplApp', id)
    const aplApp = toPlatformObject('AplApp', id, { enabled: app.enabled, _rawValues: app.rawValues, ...app.values })
    this.fileStore.set(filePath, aplApp)

    await this.saveAdminApp(app)
    await this.doDeployment({ filePath, content: aplApp })
    return this.getApp(id)
  }

  canToggleApp(id: string): boolean {
    const app = getAppSchema(id)
    return app.properties!.enabled !== undefined
  }

  async toggleApps(teamId: string, ids: string[], enabled: boolean): Promise<void> {
    const aplRecords = (
      await Promise.all(
        ids.map(async (id) => {
          const orig = this.getApp(id)
          if (orig && this.canToggleApp(id)) {
            const filePath = getResourceFilePath('AplApp', id)
            const aplApp = this.fileStore.get(filePath)
            if (!aplApp) {
              throw new NotExistError(`App ${id} not found`)
            }
            set(aplApp, 'spec.enabled', enabled)

            await this.saveAppToggle(aplApp)
            return { filePath, content: aplApp } as AplRecord
          }
          return undefined
        }),
      )
    ).filter((record): record is AplRecord => record !== undefined)

    if (aplRecords.length === 0) {
      throw new Error(`Failed toggling apps ${ids.toString()}`)
    }
    await this.doDeployments(aplRecords)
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

  getAplTeams(): AplTeamSettingsResponse[] {
    const teams: AplTeamSettingsResponse[] = []
    const teamIds = this.fileStore.getTeamIds()

    for (const teamId of teamIds) {
      if (teamId === 'admin') continue
      const settingsFiles = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamSettingSet', teamId)
      for (const [, content] of settingsFiles) {
        if (content) {
          // Return full v2 object with password removed
          const team = { ...content }
          if (team.spec) {
            team.spec = { ...team.spec, password: undefined }
          }
          teams.push(team as AplTeamSettingsResponse)
        }
      }
    }

    return teams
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

  async createAplTeam(data: AplTeamSettingsRequest): Promise<AplTeamSettingsResponse> {
    const teamName = data.metadata.name
    if (teamName.length < 3) throw new ValidationError('Team name must be at least 3 characters long')
    if (teamName.length > 9) throw new ValidationError('Team name must not exceed 9 characters')

    const teamObject = toTeamObject(teamName, data)
    const team = await this.saveTeam(teamObject)
    await this.doDeployment(team)
    return team.content as AplTeamSettingsResponse
  }

  async editAplTeam(
    name: string,
    data: AplTeamSettingsRequest | DeepPartial<AplTeamSettingsRequest>,
    patch = false,
  ): Promise<AplTeamSettingsResponse> {
    const currentTeam = this.getAplTeam(name)

    const updatedSpec = patch ? merge(cloneDeep(currentTeam.spec), data.spec) : { ...currentTeam.spec, ...data.spec }

    const teamObject = buildTeamObject(currentTeam, updatedSpec)
    const team = await this.saveTeam(teamObject)
    await this.doDeployment(team)
    return team.content as AplTeamSettingsResponse
  }

  async deleteAplTeam(id: string): Promise<void> {
    if (env.AUTH_PROVIDER === 'dex') await this.removeTeamFromDexUsers(id)
    const filePaths = await this.deleteTeamObjects(id)
    await this.doDeleteDeployment(filePaths)
  }

  // Runs before the team is deleted so a Dex failure aborts the delete and a retry is safe.
  private async removeTeamFromDexUsers(teamId: string): Promise<void> {
    const teamGroup = `team-${teamId}`
    await withDexGroupLock(async () => {
      const members = (await listDexPasswords()).filter((p) => p.groups.includes(teamGroup))
      for (const member of members) {
        await updateDexPassword({ email: member.email, newGroups: member.groups.filter((g) => g !== teamGroup) })
      }
    })
  }

  async saveTeamConfigItem(aplTeamObject: AplTeamObject): Promise<AplRecord> {
    debug(
      `Saving ${aplTeamObject.kind} ${aplTeamObject.metadata.name} for team ${aplTeamObject.metadata.labels['apl.io/teamId']}`,
    )

    const filePath = this.fileStore.setTeamResource(aplTeamObject)
    await this.git.writeFile(filePath, aplTeamObject)

    return { filePath, content: aplTeamObject }
  }

  async saveTeamWorkload(aplTeamObject: AplTeamObject): Promise<AplRecord> {
    const teamId = aplTeamObject.metadata.labels['apl.io/teamId']
    debug(`Saving AplTeamWorkload ${aplTeamObject.metadata.name} for team ${teamId}`)

    // Create workload object without values for file storage
    const workload = {
      ...aplTeamObject,
      spec: omit(aplTeamObject.spec, 'values'),
    } as AplTeamObject

    const filePath = this.fileStore.setTeamResource(workload)
    await this.git.writeFile(filePath, workload)

    return { filePath, content: workload }
  }

  async saveTeamWorkloadValues(
    teamId: string,
    name: string,
    values: string,
    createManagedFile = false,
  ): Promise<AplRecord> {
    debug(`Saving AplTeamWorkloadValues ${name} for team ${teamId}`)
    //AplTeamWorkloadValues does not adhere the AplObject structure so we set it as any
    const aplRecord = this.fileStore.set(getTeamWorkloadValuesFilePath(teamId, name), values as any)
    await this.git.writeTextFile(aplRecord.filePath, values)
    if (createManagedFile) {
      const filePathValuesManaged = getTeamWorkloadValuesManagedFilePath(teamId, name)
      await this.git.writeTextFile(filePathValuesManaged, '')
    }
    return aplRecord
  }

  async saveCatalog(data: AplPlatformObject): Promise<AplRecord> {
    debug(`Saving catalog: ${data.metadata.name}`)

    const content = toPlatformObject(data.kind, data.metadata.name, data.spec)
    const filePath = this.fileStore.setPlatformResource(content)
    await this.git.writeFile(filePath, content)

    return { filePath, content }
  }

  async saveTeamSealedSecret(teamId: string, inData: SealedSecretManifestRequest): Promise<AplRecord> {
    const data = { ...inData }
    debug(`Saving sealed secrets of team: ${teamId}`)
    const { metadata } = data

    // Server-side encryption fallback: encrypts any plain text values that weren't sealed client-side.
    if (data.spec.encryptedData && Object.keys(data.spec.encryptedData).length > 0) {
      data.spec.encryptedData = await ensureEncryptedData(data.spec.encryptedData, teamId)
    }

    const sealedSecretChartValues = sealedSecretManifest(teamId, data)
    const aplRecord = this.fileStore.set(
      getTeamSealedSecretsValuesFilePath(teamId, metadata.name),
      sealedSecretChartValues,
    )
    await this.git.writeFile(aplRecord.filePath, sealedSecretChartValues as any)

    return aplRecord
  }

  async saveNamespaceSealedSecret(namespace: string, data: SealedSecretManifestRequest): Promise<AplRecord> {
    debug(`Saving sealed secrets for namsapce: ${namespace}`)
    const { metadata } = data
    const sealedSecretChartValues = sealedSecretManifest(undefined, data, namespace)
    const aplRecord = this.fileStore.set(
      getNamespaceSealedSecretsValuesFilePath(namespace, metadata.name),
      sealedSecretChartValues,
    )
    await this.git.writeFile(aplRecord.filePath, sealedSecretChartValues as any)

    return aplRecord
  }

  async deleteTeamConfigItem(kind: AplKind, teamId: string, name: string): Promise<string> {
    debug(`Removing ${kind} ${name} for team ${teamId}`)

    const filePath = this.fileStore.deleteTeamResource(kind, teamId, name)
    await this.git.removeFile(filePath)
    return filePath
  }

  async deleteTeamWorkload(kind: AplKind, teamId: string, name: string): Promise<string[]> {
    debug(`Removing AplWorkload ${name} for team ${teamId}`)

    // Delete workload file
    const workloadFilePath = this.fileStore.deleteTeamResource(kind, teamId, name)
    await this.git.removeFile(workloadFilePath)

    // Delete workload values file
    const valuesFilePath = getTeamWorkloadValuesFilePath(teamId, name)
    await this.git.removeFile(valuesFilePath)

    // Delete managed values file
    const managedFilePath = getTeamWorkloadValuesManagedFilePath(teamId, name)
    await this.git.removeFile(managedFilePath)
    return [workloadFilePath, valuesFilePath, managedFilePath]
  }

  getTeamAplNetpols(teamId: string): AplNetpolResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamNetworkControl', teamId)
    return Array.from(files.values()) as AplNetpolResponse[]
  }

  getAllAplNetpols(): AplNetpolResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamNetworkControl')
    return Array.from(files.values()) as AplNetpolResponse[]
  }

  async createAplNetpol(teamId: string, data: AplNetpolRequest): Promise<AplNetpolResponse> {
    if (data.metadata.name.length < 2)
      throw new ValidationError('Network policy name must be at least 2 characters long')
    if (this.fileStore.getTeamResource('AplTeamNetworkControl', teamId, data.metadata.name)) {
      throw new AlreadyExists('Network policy name already exists')
    }

    const teamObject = toTeamObject(teamId, data)
    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplNetpolResponse
  }

  getAplNetpol(teamId: string, name: string): AplNetpolResponse {
    const netpol = this.fileStore.getTeamResource('AplTeamNetworkControl', teamId, name)
    if (!netpol) {
      throw new NotExistError(`Network policy ${name} not found in team ${teamId}`)
    }
    return netpol as AplNetpolResponse
  }

  async editAplNetpol(
    teamId: string,
    name: string,
    data: AplNetpolRequest | DeepPartial<AplNetpolRequest>,
    patch = false,
  ): Promise<AplNetpolResponse> {
    const existing = this.getAplNetpol(teamId, name)
    const updatedSpec = patch
      ? merge(cloneDeep(existing.spec), data.spec)
      : ({ ...existing.spec, ...data.spec } as Netpol)

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplNetpolResponse
  }

  async deleteAplNetpol(teamId: string, name: string): Promise<void> {
    const filePath = await this.deleteTeamConfigItem('AplTeamNetworkControl', teamId, name)
    await this.doDeleteDeployment([filePath])
  }

  async getAllUsers(sessionUser: SessionUser): Promise<Array<User>> {
    const users = await this.listAllUsers()
    return users.map((user) => this.trimUserForSession(user, sessionUser))
  }

  private async listAllUsers(): Promise<User[]> {
    if (env.AUTH_PROVIDER === 'dex') {
      return (await listDexPasswords()).map(dexPasswordToUser)
    }
    const usersData = await listUserSecretData(this.getAplNamespaceSealedSecrets.bind(this))
    return usersData.map((u) => userSecretDataToUser(u))
  }

  private trimUserForSession(user: User, sessionUser: SessionUser): User {
    if (sessionUser.isPlatformAdmin) {
      return user
    }
    if (sessionUser.isTeamAdmin) {
      const { id, email, isPlatformAdmin, isTeamAdmin, teams } = user
      return { id, email, isPlatformAdmin, isTeamAdmin, teams } as User
    }
    throw new ForbiddenError()
  }

  async createUser(data: User): Promise<User> {
    const { valid, error } = isValidUsername(data.email.split('@')[0])
    if (!valid) {
      throw new HttpError(400, error as string)
    }

    const initialPassword = this.resolveInitialPassword(data.initialPassword)
    const user: User = { ...data, id: uuidv4(), initialPassword }

    this.validateUserTeamsExist(user)
    await this.assertUserEmailAvailable(user.email)

    if (env.AUTH_PROVIDER === 'dex') {
      await this.provisionDexUser(user, initialPassword)
      return user
    }

    const aplRecord = await this.saveUser(user)
    await this.doDeployment(aplRecord)
    return user
  }

  private resolveInitialPassword(suppliedPassword?: string): string {
    if (env.AUTH_PROVIDER !== 'dex' || !suppliedPassword) {
      return this.generateInitialPassword()
    }
    this.assertPasswordLength(suppliedPassword)
    return suppliedPassword
  }

  private assertPasswordLength(password: string): void {
    if (password.length < MIN_USER_PASSWORD_LENGTH) {
      throw new HttpError(400, `Password must be at least ${MIN_USER_PASSWORD_LENGTH} characters.`)
    }
    // bcrypt only reads the first 72 bytes.
    if (Buffer.byteLength(password, 'utf-8') > MAX_USER_PASSWORD_BYTES) {
      throw new HttpError(400, `Password must be at most ${MAX_USER_PASSWORD_BYTES} bytes.`)
    }
  }

  private generateInitialPassword(): string {
    return generatePassword({
      length: 16,
      numbers: true,
      symbols: '!@#$%&*',
      lowercase: true,
      uppercase: true,
      strict: true,
    })
  }

  private async assertUserEmailAvailable(email: string): Promise<void> {
    const existingEmails = await this.listExistingUserEmails()
    if (existingEmails.includes(email)) {
      throw new AlreadyExists('User email already exists')
    }
  }

  private async listExistingUserEmails(): Promise<string[]> {
    if (env.AUTH_PROVIDER === 'dex') {
      return (await listDexPasswords()).map((p) => p.email)
    }

    const existingUsers = await listUserSecretData(this.getAplNamespaceSealedSecrets.bind(this))
    const emails = existingUsers.map((u) => u.email)
    if (!env.isDev) {
      emails.push(...(await this.fetchKeycloakEmailsNotIn(emails)))
    }
    return emails
  }

  private async fetchKeycloakEmailsNotIn(existingEmails: string[]): Promise<string[]> {
    const { cluster } = await this.getSettings(['cluster'])
    const keycloak = this.getApp('keycloak')
    const keycloakBaseUrl = `https://keycloak.${cluster?.domainSuffix}`
    const realm = 'otomi'
    const username = keycloak?.values?.adminUsername as string
    const platformSecrets = await getSecretValues(PLATFORM_SECRETS_NAME, APL_SECRETS_NAMESPACE)
    const adminPassword = platformSecrets?.adminPassword
    if (!adminPassword) {
      throw new HttpError(500, 'Admin password not found in platform secrets')
    }
    const keycloakEmails = await getKeycloakUsers(keycloakBaseUrl, realm, username, adminPassword)
    return keycloakEmails.filter((email) => !existingEmails.includes(email))
  }

  async importKeycloakUsers(): Promise<KeycloakUserImport> {
    this.assertKeycloakUserImportAllowed()
    const userSecrets = await readUserSecretsFromK8s()
    const dexEmails = new Set((await listDexPasswords()).map((password) => password.email))
    const results: KeycloakUserImportResult[] = []
    for (const userSecret of userSecrets) {
      results.push(await this.importKeycloakUser(userSecret, dexEmails))
    }
    return { results }
  }

  private assertKeycloakUserImportAllowed(): void {
    if (env.AUTH_PROVIDER !== 'dex' || !this.isKeycloakEnabled()) {
      throw new BadRequestError('Importing Keycloak users requires Dex as authentication layer and Keycloak enabled.')
    }
  }

  private isKeycloakEnabled(): boolean {
    try {
      return this.getApp('keycloak').values?.enabled !== false
    } catch {
      return false
    }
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

  private async importKeycloakUser(
    userSecret: UserSecretData,
    dexEmails: Set<string>,
  ): Promise<KeycloakUserImportResult> {
    const { email } = userSecret
    if (email === env.DEFAULT_PLATFORM_ADMIN_EMAIL) {
      return { email, status: 'skipped', reason: 'Platform admin is a Dex static password.' }
    }
    if (dexEmails.has(email)) return { email, status: 'exists' }
    return this.createDexUserFromSecret(userSecret)
  }

  private async createDexUserFromSecret(userSecret: UserSecretData): Promise<KeycloakUserImportResult> {
    const { email } = userSecret
    const teams = this.keepExistingTeams(userSecret.teams)
    const initialPassword = this.generateInitialPassword()
    try {
      await this.provisionDexUser({ ...userSecretDataToUser(userSecret), teams }, initialPassword)
      return { email, status: 'created', initialPassword, teams }
    } catch (err) {
      if (err instanceof AlreadyExists) return { email, status: 'exists' }
      return { email, status: 'failed', reason: err instanceof Error ? err.message : String(err) }
    }
  }

  private keepExistingTeams(teamIds: string[]): string[] {
    const existingTeamIds = new Set(this.getTeamIds())
    return teamIds.filter((teamId) => existingTeamIds.has(teamId))
  }

  private async provisionDexUser(user: User, plaintextPassword: string): Promise<void> {
    const passwordHash = await hashPassword(plaintextPassword)
    await createDexPassword({
      id: user.id as string,
      email: user.email,
      passwordHash,
      username: user.email.split('@')[0],
      groups: deriveDexGroups(user),
    })
  }

  async getUser(id: string, sessionUser: SessionUser): Promise<User> {
    const user =
      env.AUTH_PROVIDER === 'dex'
        ? (await this.lookupDexUser(id)).user
        : userSecretDataToUser(await this.requireUserSecretData(id))
    return this.trimUserForSession(user, sessionUser)
  }

  private async requireUserSecretData(id: string): Promise<UserSecretData> {
    const userData = await getUserSecretData(id, this.fileStore)
    if (!userData) {
      throw new NotExistError(`User ${id} not found`)
    }
    return userData
  }

  private async lookupDexUser(id: string): Promise<{ match: Password; user: User }> {
    const match = (await listDexPasswords()).find((p) => p.userId === id)
    if (!match) {
      throw new NotExistError(`User ${id} not found`)
    }
    return { match, user: dexPasswordToUser(match) }
  }

  async editUser(id: string, data: User, sessionUser: SessionUser): Promise<User> {
    if (!sessionUser.isPlatformAdmin) {
      throw new ForbiddenError('Only platform admins can modify user details.')
    }

    return env.AUTH_PROVIDER === 'dex' ? this.editDexUser(id, data) : this.editGitUser(id, data)
  }

  private async editDexUser(id: string, data: User): Promise<User> {
    return withDexGroupLock(() => this.editDexUserLocked(id, data))
  }

  private async editDexUserLocked(id: string, data: User): Promise<User> {
    const { match, user: existingUser } = await this.lookupDexUser(id)
    // email is immutable in Dex
    if (data.email !== undefined && data.email !== existingUser.email) {
      throw new BadRequestError('User email cannot be changed when AUTH_PROVIDER is dex.')
    }
    // groups are merged individually so an omitted field is kept, not wiped.
    const user: User = {
      ...existingUser,
      ...data,
      id,
      email: existingUser.email,
      isPlatformAdmin: data.isPlatformAdmin ?? existingUser.isPlatformAdmin,
      isTeamAdmin: data.isTeamAdmin ?? existingUser.isTeamAdmin,
      teams: data.teams ?? existingUser.teams,
    }
    this.validateUserTeamsExist(user)

    // Dex already holds a real hash from creation — there's nothing to back-fill, and a hash
    // is only ever recomputed here when the caller actually supplied a new plaintext password.
    if (data.initialPassword) {
      this.assertPasswordLength(data.initialPassword)
    }
    const newHash = data.initialPassword ? await hashPassword(data.initialPassword) : undefined
    await updateDexPassword({
      email: match.email,
      newHash,
      newGroups: deriveDexGroups(user),
    })
    return user
  }

  private async editGitUser(id: string, data: User): Promise<User> {
    const existingData = await this.requireUserSecretData(id)
    const existingUser = userSecretDataToUser(existingData)
    const user: User = { ...existingUser, ...data, id, initialPassword: existingUser.initialPassword }
    this.validateUserTeamsExist(user)

    const aplRecord = await this.saveUser(user)
    await this.doDeployment(aplRecord)
    return user
  }

  private validateUserTeamsExist(user: User): void {
    const existingTeamIds = new Set(this.getTeamIds())
    const userTeamIds = user.teams ?? []

    const missingTeamIds = userTeamIds.filter((teamId) => !existingTeamIds.has(teamId))

    if (missingTeamIds.length > 0) {
      throw new NotExistError(`Team(s) not found: ${missingTeamIds.join(', ')}`)
    }
  }

  async deleteUser(id: string): Promise<void> {
    if (env.AUTH_PROVIDER === 'dex') {
      await this.deleteDexUser(id)
      return
    }
    await this.deleteGitUser(id)
  }

  private async deleteDexUser(id: string): Promise<void> {
    // Deleting an identity cascades to its password record, so on retry the password may
    // already be gone. Look up both instead of gating on the password alone.
    const [passwords, identities] = await Promise.all([listDexPasswords(), listUserIdentitiesByUserId(id)])
    const email = passwords.find((p) => p.userId === id)?.email ?? identities[0]?.email
    if (!email) throw new NotExistError(`User ${id} not found`)

    if (email === env.DEFAULT_PLATFORM_ADMIN_EMAIL) {
      throw new ForbiddenError('Cannot delete the default platform admin user')
    }
    for (const identity of identities) {
      await deleteDexUserIdentity(identity.userId, identity.connectorId)
    }
    await deleteDexPassword(email)
  }

  private async deleteGitUser(id: string): Promise<void> {
    const existingData = await this.requireUserSecretData(id)
    if (existingData.email === env.DEFAULT_PLATFORM_ADMIN_EMAIL) {
      throw new ForbiddenError('Cannot delete the default platform admin user')
    }

    const sealedSecretPath = getNamespaceSealedSecretsValuesFilePath(APL_USERS_NAMESPACE, id)
    await this.git.removeFile(sealedSecretPath)

    await this.doDeleteDeployment([sealedSecretPath])
  }

  private canTeamAdminUpdateUserTeams(sessionUser: SessionUser, existingUser: User, updatedUserTeams: string[]) {
    if (!sessionUser.isTeamAdmin) return false

    const sessionUserTeams = new Set(sessionUser.teams)
    const oldTeams = new Set(existingUser.teams)
    const newTeams = new Set(updatedUserTeams)

    const addedTeams = [...newTeams].filter((team) => !oldTeams.has(team))
    const removedTeams = [...oldTeams].filter((team) => !newTeams.has(team))

    // Team admin can only add or remove users from their own teams
    const allChangedTeams = [...addedTeams, ...removedTeams]
    let isValid = allChangedTeams.every((team) => sessionUserTeams.has(team))

    // Prevent team admin from removing themselves or other team admins from teams they manage
    if (isValid && removedTeams.length > 0) {
      // If the user being updated is themselves or another team admin
      if (existingUser.email === sessionUser.email || existingUser.isTeamAdmin) {
        // Check if any of the removed teams are managed by the session user
        if (removedTeams.some((team) => sessionUserTeams.has(team))) {
          isValid = false
        }
      }
    }

    return isValid
  }

  private assertCanUpdateUserTeams(sessionUser: SessionUser, existingUser: User, newTeams: string[]): void {
    if (!sessionUser.isPlatformAdmin && !this.canTeamAdminUpdateUserTeams(sessionUser, existingUser, newTeams)) {
      throw new ForbiddenError(
        'Team admins are permitted to add or remove users only within the teams they manage. However, they cannot remove themselves or other team admins from those teams.',
      )
    }
  }

  async editTeamUsers(
    data: Pick<User, 'id' | 'teams'>[],
    sessionUser: SessionUser,
  ): Promise<Pick<User, 'id' | 'teams'>[]> {
    if (!sessionUser.isPlatformAdmin && !sessionUser.isTeamAdmin) {
      throw new ForbiddenError("Only platform admins or team admins can modify a user's team memberships.")
    }

    return env.AUTH_PROVIDER === 'dex'
      ? this.editDexTeamUsers(data, sessionUser)
      : this.editGitTeamUsers(data, sessionUser)
  }

  private async editDexTeamUsers(
    data: Pick<User, 'id' | 'teams'>[],
    sessionUser: SessionUser,
  ): Promise<Pick<User, 'id' | 'teams'>[]> {
    return withDexGroupLock(async () => {
      const dexPasswords = await listDexPasswords()
      const updatedUsers: Pick<User, 'id' | 'teams'>[] = []

      for (const userData of data) {
        updatedUsers.push(await this.applyDexTeamUpdate(userData, sessionUser, dexPasswords))
      }
      return updatedUsers
    })
  }

  private async applyDexTeamUpdate(
    userData: Pick<User, 'id' | 'teams'>,
    sessionUser: SessionUser,
    dexPasswords: Password[],
  ): Promise<Pick<User, 'id' | 'teams'>> {
    if (!userData.id) {
      throw new NotExistError(`User id is required`)
    }
    if (!userData.teams) {
      throw new BadRequestError(`User teams is required`)
    }
    const match = dexPasswords.find((p) => p.userId === userData.id)
    if (!match) {
      throw new NotExistError(`User not found`)
    }
    const existingUser = dexPasswordToUser(match)
    this.assertCanUpdateUserTeams(sessionUser, existingUser, userData.teams as string[])

    const updatedUser: User = { ...existingUser, teams: userData.teams }
    this.validateUserTeamsExist(updatedUser)
    // Unchanged records may include the read-only static bootstrap admin.
    if (!isEqual(new Set(existingUser.teams), new Set(updatedUser.teams))) {
      const newGroups = deriveDexGroups(updatedUser)
      await updateDexPassword({ email: match.email, newGroups })
      match.groups = newGroups
    }
    return { id: updatedUser.id!, teams: updatedUser.teams || [] }
  }

  private async editGitTeamUsers(
    data: Pick<User, 'id' | 'teams'>[],
    sessionUser: SessionUser,
  ): Promise<Pick<User, 'id' | 'teams'>[]> {
    const aplRecords: AplRecord[] = []
    const updatedUsers: Pick<User, 'id' | 'teams'>[] = []

    for (const userData of data) {
      if (!userData.id) {
        throw new NotExistError(`User id is required`)
      }
      if (!userData.teams) {
        throw new BadRequestError(`User teams is required`)
      }
      const existingData = await this.requireUserSecretData(userData.id)
      const existingUser = userSecretDataToUser(existingData)
      this.assertCanUpdateUserTeams(sessionUser, existingUser, userData.teams as string[])

      const updatedUser: User = { ...existingUser, teams: userData.teams }
      const aplRecord = await this.saveUser(updatedUser)
      aplRecords.push(aplRecord)
      updatedUsers.push({ id: updatedUser.id!, teams: updatedUser.teams || [] })
    }

    await this.doDeployments(aplRecords)
    return updatedUsers
  }

  getTeamAplCodeRepos(teamId: string): AplCodeRepoResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamCodeRepo', teamId)
    return Array.from(files.values()) as AplCodeRepoResponse[]
  }

  getAllAplCodeRepos(): AplCodeRepoResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamCodeRepo')
    return Array.from(files.values()) as AplCodeRepoResponse[]
  }

  async createAplCodeRepo(teamId: string, data: AplCodeRepoRequest): Promise<AplCodeRepoResponse> {
    const existingRepos = this.getTeamAplCodeRepos(teamId)

    const isExternalRepo = data.spec.gitService !== 'gitea'

    const repositoryUrl = isExternalRepo
      ? normalizeRepoUrl(
          data.spec.repositoryUrl,
          data.spec.private ?? false,
          false, // SSH is not allowed
        )
      : data.spec.repositoryUrl.trim().replace(/\/$/, '')

    if (!repositoryUrl) {
      throw new Error('Invalid repository URL')
    }

    const normalizeForComparison = (repo: AplCodeRepoResponse) => {
      if (repo.spec.gitService === 'gitea') {
        return repo.spec.repositoryUrl.trim().replace(/\/$/, '')
      }

      return normalizeRepoUrl(repo.spec.repositoryUrl, repo.spec.private ?? false, false)
    }

    const allRepoUrls = existingRepos
      .map(normalizeForComparison)
      .filter((repoUrl): repoUrl is string => Boolean(repoUrl))

    if (allRepoUrls.includes(repositoryUrl)) {
      throw new AlreadyExists('Code repository URL already exists')
    }

    const allNames = existingRepos.map((repo) => repo.metadata.name)

    if (allNames.includes(data.metadata.name)) {
      throw new AlreadyExists('Code repo name already exists')
    }

    const sanitizedData: AplCodeRepoRequest = {
      ...data,
      spec: {
        ...data.spec,
        repositoryUrl,
      },
    }

    if (!sanitizedData.spec.private) {
      unset(sanitizedData.spec, 'secret')
    }

    if (sanitizedData.spec.gitService === 'gitea') {
      unset(sanitizedData.spec, 'private')
    }

    const teamObject = toTeamObject(teamId, sanitizedData)
    const aplRecord = await this.saveTeamConfigItem(teamObject)

    await this.doDeployment(aplRecord)

    return aplRecord.content as AplCodeRepoResponse
  }

  getAplCodeRepo(teamId: string, name: string): AplCodeRepoResponse {
    const codeRepo = this.fileStore.getTeamResource('AplTeamCodeRepo', teamId, name)
    if (!codeRepo) {
      throw new NotExistError(`Code repo ${name} not found in team ${teamId}`)
    }
    return codeRepo as AplCodeRepoResponse
  }

  async editAplCodeRepo(
    teamId: string,
    name: string,
    data: DeepPartial<AplCodeRepoRequest>,
    patch = false,
  ): Promise<AplCodeRepoResponse> {
    if (!data.spec?.private) unset(data.spec, 'secret')
    if (data.spec?.gitService === 'gitea') unset(data.spec, 'private')

    const existing = this.getAplCodeRepo(teamId, name)
    const updatedSpec = patch ? merge(cloneDeep(existing.spec), data.spec) : { ...existing.spec, ...data.spec }

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplCodeRepoResponse
  }

  async deleteAplCodeRepo(teamId: string, name: string): Promise<void> {
    const filePath = await this.deleteTeamConfigItem('AplTeamCodeRepo', teamId, name)
    await this.doDeleteDeployment([filePath])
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

  async createAplBuild(teamId: string, data: AplBuildRequest): Promise<AplBuildResponse> {
    const tekton = this.getApp('tekton')
    const harbor = this.getApp('harbor')
    if (!tekton?.values?.enabled || !harbor?.values?.enabled)
      throw new ForbiddenError('Tekton and Harbor need to be enabled, cannot create container image')
    const buildName = `${data?.spec?.imageName}-${data?.spec?.tag}`
    if (data.spec.secretName && data.spec.secretName.length < 2)
      throw new ValidationError('Secret name must be at least 2 characters long')
    if (buildName.length > 128) {
      throw new HttpError(
        400,
        'Invalid container image name, the combined image name and tag must not exceed 128 characters.',
      )
    }
    if (this.fileStore.getTeamResource('AplTeamBuild', teamId, data.metadata.name)) {
      throw new AlreadyExists('Container image name already exists')
    }

    const teamObject = toTeamObject(teamId, data)
    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplBuildResponse
  }

  getAplBuild(teamId: string, name: string): AplBuildResponse {
    const build = this.fileStore.getTeamResource('AplTeamBuild', teamId, name)
    if (!build) {
      throw new NotExistError(`Build ${name} not found in team ${teamId}`)
    }
    return build as AplBuildResponse
  }

  async editAplBuild(
    teamId: string,
    name: string,
    data: AplBuildRequest | DeepPartial<AplBuildRequest>,
    patch = false,
  ): Promise<AplBuildResponse> {
    const existing = this.getAplBuild(teamId, name)

    const updatedSpec = patch
      ? merge(cloneDeep(existing.spec), data.spec)
      : ({ ...existing.spec, ...data.spec } as Build)

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplBuildResponse
  }

  async deleteAplBuild(teamId: string, name: string): Promise<void> {
    const filePath = await this.deleteTeamConfigItem('AplTeamBuild', teamId, name)
    await this.doDeleteDeployment([filePath])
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

  getAllAplPolicies(): AplPolicyResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamPolicy')
    return Array.from(files.values()) as AplPolicyResponse[]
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

  async editPolicy(teamId: string, policyId: string, data: Policy): Promise<Policy> {
    const mergeObj = {
      metadata: { name: policyId },
      spec: data,
    } as DeepPartial<AplPolicyRequest>
    const mergedPolicy = await this.editAplPolicy(teamId, policyId, mergeObj)
    return mergedPolicy.spec
  }

  async editAplPolicy(
    teamId: string,
    policyId: string,
    data: AplPolicyRequest | DeepPartial<AplPolicyRequest>,
    patch = false,
  ): Promise<AplPolicyResponse> {
    const existing = this.getAplPolicy(teamId, policyId)
    const updatedSpec = patch
      ? merge(cloneDeep(existing.spec), data.spec)
      : ({ ...existing.spec, ...data.spec } as Policy)

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplPolicyResponse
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

  private async fetchCatalog(
    url: string,
    helmChartsDir: string,
    branch: string,
    teamId?: string,
    chartsPath?: string,
    keepLocalClone: boolean = false,
    forceRefresh: boolean = false,
  ): Promise<{ url: string; helmCharts: any; catalog: any; chartsPath?: string }> {
    const giteaValues = this.getApp('gitea').values
    const { cluster } = await this.getSettings(['cluster'])
    try {
      const { helmCharts, catalog } = await fetchWorkloadCatalog(
        url,
        helmChartsDir,
        branch,
        giteaValues,
        cluster?.domainSuffix,
        teamId,
        chartsPath,
        forceRefresh,
      )
      return { url, helmCharts, catalog, chartsPath }
    } catch (error) {
      debug('Error fetching workload catalog')
      return { url, helmCharts: [], catalog: [], chartsPath }
    } finally {
      if (!keepLocalClone && existsSync(helmChartsDir)) rmSync(helmChartsDir, { recursive: true, force: true })
    }
  }

  getAllAplCatalogs(catalogFilter: { enabled?: boolean }): AplCatalogResponse[] {
    const files = this.fileStore.getPlatformResourcesByKind('AplCatalog')
    let catalogs = Array.from(files.values()) as AplCatalogResponse[]
    if (catalogFilter.enabled !== undefined) {
      catalogs = catalogs.filter((catalog) => catalog.spec.enabled === catalogFilter.enabled)
    }
    return catalogs
  }

  async createAplCatalog(data: AplCatalogRequest): Promise<AplCatalogResponse> {
    if (this.fileStore.getPlatformResource('AplCatalog', data.metadata.name)) {
      throw new AlreadyExists('AplCatalog name already exists')
    }

    const aplRecord = await this.saveCatalog(data)

    await this.doDeployments([aplRecord])
    const { repositoryUrl, branch, name, chartsPath } = data.spec
    void this.getBYOWorkloadCatalog(repositoryUrl, branch, name, chartsPath as string | undefined, true).catch((e) =>
      debug(`Unable to warm cache for catalog ${data.spec.name}`, e),
    )
    return aplRecord.content as AplCatalogResponse
  }

  getAplCatalog(name: string): AplCatalogResponse {
    const catalog = this.fileStore.getPlatformResource('AplCatalog', name)
    if (!catalog) {
      throw new NotExistError(`AplCatalog with name: ${name} not found`)
    }
    return catalog as AplCatalogResponse
  }

  async editAplCatalog(
    name: string,
    data: AplCatalogRequest | DeepPartial<AplCatalogRequest>,
    patch = false,
  ): Promise<AplCatalogResponse> {
    const existing = this.getAplCatalog(name)
    const updatedSpec = patch ? merge(cloneDeep(existing.spec), data.spec) : { ...existing.spec, ...data.spec }
    const platformObject = buildPlatformObject(existing.kind, existing.metadata.name, updatedSpec)

    const aplRecord = await this.saveCatalog(platformObject)
    const catalogResponse = aplRecord.content as AplCatalogResponse
    await this.doDeployment(aplRecord)
    try {
      const { repositoryUrl, branch, name: catalogName, chartsPath } = catalogResponse.spec
      void this.getBYOWorkloadCatalog(repositoryUrl, branch, catalogName, chartsPath as string | undefined, true)
    } catch {
      debug(`Unable to warm cache for catalog ${catalogResponse.spec.name}`)
    }
    return catalogResponse
  }

  async deleteAplCatalog(name: string): Promise<void> {
    const filePath = this.fileStore.deletePlatformResource('AplCatalog', name)

    await this.git.removeFile(filePath)
    await this.doDeleteDeployment([filePath])
    // delete the cached charts for this catalog
    const cacheDir = `${env.CATALOG_CACHE_PATH}/${encodeURIComponent(name)}`
    if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true })
  }

  async getBYOWorkloadCatalog(
    url: string,
    branch: string,
    catalogName: string,
    chartsPath?: string,
    forceRefresh: boolean = false,
  ): Promise<{ url: string; helmCharts: any; catalog: any; chartsPath?: string }> {
    const encodedCatalogName = encodeURIComponent(catalogName)
    const encodedBranch = encodeURIComponent(branch)
    const helmChartsDir = `${env.CATALOG_CACHE_PATH}/${encodedCatalogName}/${encodedBranch}`

    return this.fetchCatalog(url, helmChartsDir, branch, undefined, chartsPath, true, forceRefresh)
  }

  async refreshBYOCatalogCache(catalogName?: string): Promise<void> {
    const catalogs = this.getAllAplCatalogs({ enabled: true })
    const selectedCatalogs = catalogName ? catalogs.filter((catalog) => catalog.spec.name === catalogName) : catalogs

    for (const catalog of selectedCatalogs) {
      const { repositoryUrl, branch, name, chartsPath } = catalog.spec
      await this.getBYOWorkloadCatalog(repositoryUrl, branch, name, chartsPath as string | undefined, true)
    }
  }

  async getAplCatalogCharts(name: string): Promise<AplCatalogChartResponse[]> {
    const catalog = this.getAplCatalog(name)
    const { repositoryUrl, branch, name: catalogName, chartsPath } = catalog.spec
    const { catalog: chartCatalog } = await this.getBYOWorkloadCatalog(
      repositoryUrl,
      branch,
      catalogName,
      chartsPath as string | undefined,
    )
    return (chartCatalog || []).map(
      (chart: any) =>
        toPlatformObject('AplCatalogChart', chart.name, [
          { ...chart, chartsPath, branch, repositoryUrl },
        ]) as unknown as AplCatalogChartResponse,
    )
  }

  async getAplCatalogChart(name: string, chartName: string): Promise<AplCatalogChartResponse> {
    const catalog = this.getAplCatalog(name)
    const { repositoryUrl, branch, chartsPath } = catalog.spec
    const giteaValues = this.getApp('gitea').values
    const { cluster } = await this.getSettings(['cluster'])
    const encodedCatalogName = encodeURIComponent(catalog.spec.name)
    const encodedBranch = encodeURIComponent(branch)
    const helmChartsDir = `${env.CATALOG_CACHE_PATH}/${encodedCatalogName}/${encodedBranch}`

    try {
      const singleChart =
        (
          await fetchWorkloadCatalog(
            repositoryUrl,
            helmChartsDir,
            branch,
            giteaValues,
            cluster?.domainSuffix,
            undefined,
            chartsPath,
          )
        ).catalog.find((c) => c.name === chartName) || null

      return toPlatformObject(
        'AplCatalogChart',
        chartName,
        singleChart ? [{ ...singleChart, chartsPath, branch, repositoryUrl }] : [],
      ) as unknown as AplCatalogChartResponse
    } catch (error) {
      debug(`Error fetching workload chart '${chartName}': ${error.message}`)
      return toPlatformObject('AplCatalogChart', chartName, []) as unknown as AplCatalogChartResponse
    }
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

  async createAplWorkload(teamId: string, data: AplWorkloadRequest): Promise<AplWorkloadResponse> {
    if (this.fileStore.getTeamResource('AplTeamWorkload', teamId, data.metadata.name)) {
      throw new AlreadyExists('Workload name already exists')
    }

    const teamObject = toTeamObject(teamId, data)
    const aplRecord = await this.saveTeamWorkload(teamObject)

    const valuesAplRecord = await this.saveTeamWorkloadValues(
      teamId,
      data.metadata.name,
      data.spec.values || '{}',
      true,
    )
    await this.doDeployments([aplRecord, valuesAplRecord])
    return aplRecord.content as AplWorkloadResponse
  }

  getAplWorkload(teamId: string, name: string): AplWorkloadResponse {
    const workload = this.fileStore.getTeamResource('AplTeamWorkload', teamId, name)
    const workloadValues = this.fileStore.getTeamResource('AplTeamWorkloadValues', teamId, name)
    if (!workload) {
      throw new NotExistError(`Workload ${name} not found in team ${teamId}`)
    }
    set(workload, 'spec.values', workloadValues || '')
    return workload as AplWorkloadResponse
  }

  async editAplWorkload(
    teamId: string,
    name: string,
    data: AplWorkloadRequest | DeepPartial<AplWorkloadRequest>,
    patch = false,
  ): Promise<AplWorkloadResponse> {
    const existing = this.getAplWorkload(teamId, name)
    const updatedSpec = patch
      ? merge(cloneDeep(existing.spec), data.spec)
      : ({ ...existing.spec, ...data.spec } as Workload)

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamWorkload(teamObject)
    const workloadResponse = aplRecord.content as AplWorkloadResponse
    if (data.spec && 'values' in data.spec) {
      const valuesAplRecord = await this.saveTeamWorkloadValues(teamId, name, data.spec.values!)
      await this.doDeployments([aplRecord, valuesAplRecord])
    } else {
      await this.doDeployment(aplRecord)
    }
    return workloadResponse
  }

  async deleteAplWorkload(teamId: string, name: string): Promise<void> {
    const filePaths = await this.deleteTeamWorkload('AplTeamWorkload', teamId, name)
    await this.doDeleteDeployment(filePaths)
  }

  async editWorkloadValues(teamId: string, name: string, data: WorkloadValues): Promise<WorkloadValues> {
    const existing = this.getAplWorkload(teamId, name)
    const updatedSpec = {
      ...existing.spec,
      values: stringifyYaml(deepQuote(data.values)),
    }

    const workload: AplWorkloadResponse = {
      ...existing,
      spec: updatedSpec as AplWorkloadResponse['spec'],
    }
    const aplRecord = await this.saveTeamWorkloadValues(teamId, name, updatedSpec.values)
    await this.doDeployment(aplRecord)
    return merge(pick(getV1ObjectFromApl(workload), ['id', 'teamId', 'name']), {
      values: data.values || undefined,
    }) as WorkloadValues
  }

  getAllAplServices(): AplServiceResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AplTeamService')
    return Array.from(files.values()) as AplServiceResponse[]
  }

  getTeamAplServices(teamId: string): AplServiceResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AplTeamService', teamId)
    return Array.from(files.values()) as AplServiceResponse[]
  }

  async createAplService(teamId: string, data: AplServiceRequest): Promise<AplServiceResponse> {
    assertServiceNameNotReserved(data.metadata.name)
    if (data.metadata.name.length < 2) throw new ValidationError('Service name must be at least 2 characters long')
    if (data.spec.cname?.tlsSecretName && data.spec.cname?.tlsSecretName.length < 2)
      throw new ValidationError('Secret name must be at least 2 characters long')
    if (this.fileStore.getTeamResource('AplTeamService', teamId, data.metadata.name)) {
      throw new AlreadyExists('Service name already exists')
    }
    const teamObject = toTeamObject(teamId, data)
    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplServiceResponse
  }

  getAplService(teamId: string, name: string): AplServiceResponse {
    const service = this.fileStore.getTeamResource('AplTeamService', teamId, name)
    if (!service) {
      throw new NotExistError(`Service ${name} not found in team ${teamId}`)
    }
    return service as AplServiceResponse
  }

  async editAplService(
    teamId: string,
    name: string,
    data: DeepPartial<AplServiceRequest>,
    patch = false,
  ): Promise<AplServiceResponse> {
    assertServiceNameNotReserved(name)
    const existing = this.getAplService(teamId, name)
    const updatedSpec = patch ? merge(cloneDeep(existing.spec), data.spec) : { ...existing.spec, ...data.spec }

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplServiceResponse
  }

  async deleteAplService(teamId: string, name: string): Promise<void> {
    const filePath = await this.deleteTeamConfigItem('AplTeamService', teamId, name)
    await this.doDeleteDeployment([filePath])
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

    // 2. RabbitMQ fallback: workloadName-rabbitmq-cluster
    if (pods.length === 0) {
      selector = `${istioKey}=${workloadName}-rabbitmq-cluster`
      res = await listPods(selector)
      pods = res.items
    }

    // 3. Otomi app label
    if (pods.length === 0) {
      selector = `${otomiKey}=${workloadName}`
      res = await listPods(selector)
      pods = res.items
    }

    // 4. app.kubernetes.io/instance
    if (pods.length === 0) {
      selector = `${instanceKey}=${workloadName}`
      res = await listPods(selector)
      pods = res.items
    }

    // 5. app.kubernetes.io/name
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

  async getAllAIModels(): Promise<AplAIModelResponse[]> {
    return getAIModels()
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

  async createAplSealedSecret(
    teamId: string,
    data: SealedSecretManifestRequest,
  ): Promise<SealedSecretManifestResponse> {
    if (data.metadata.name.length < 2) throw new ValidationError('Secret name must be at least 2 characters long')
    if (this.fileStore.getTeamResource('SealedSecret', teamId, data.metadata.name)) {
      throw new AlreadyExists('SealedSecret name already exists')
    }
    const aplRecord = await this.saveTeamSealedSecret(teamId, data)
    await this.doDeployment(aplRecord)
    return aplRecord.content as unknown as SealedSecretManifestResponse
  }

  async createAplNamespaceSealedSecret(
    namespace: string,
    data: SealedSecretManifestRequest,
  ): Promise<SealedSecretManifestResponse> {
    if (data.metadata.name.length < 2) throw new ValidationError('Secret name must be at least 2 characters long')
    if (this.fileStore.getNamespaceResource('AplNamespaceSealedSecret', data.metadata.name, namespace)) {
      throw new AlreadyExists('SealedSecret name already exists')
    }
    const aplRecord = await this.saveNamespaceSealedSecret(namespace, data)
    await this.doDeployment(aplRecord)
    return aplRecord.content as unknown as SealedSecretManifestResponse
  }

  async editAplSealedSecret(
    teamId: string,
    name: string,
    data: DeepPartial<SealedSecretManifestRequest>,
    patch = false,
  ): Promise<SealedSecretManifestResponse> {
    const existing = await this.getAplSealedSecret(teamId, name)

    let updatedRequest: SealedSecretManifestRequest
    if (patch) {
      // Merge mode: merge encryptedData
      updatedRequest = {
        kind: 'SealedSecret',
        metadata: { name },
        spec: {
          encryptedData: merge(
            cloneDeep(existing.spec.encryptedData || {}),
            (data.spec?.encryptedData || {}) as Record<string, string>,
          ),
          template: (data.spec?.template ?? existing.spec.template) as SealedSecretManifestRequest['spec']['template'],
        },
      }
    } else {
      // Replace mode: use provided encryptedData or existing
      updatedRequest = {
        kind: 'SealedSecret',
        metadata: { name },
        spec: {
          encryptedData: ((data.spec?.encryptedData ?? existing.spec.encryptedData) || {}) as Record<string, string>,
          template: {
            type: data.spec?.template?.type ?? existing.spec.template?.type,
            immutable: data.spec?.template?.immutable ?? existing.spec.template?.immutable,
            metadata: (data.spec?.template?.metadata ?? existing.spec.template?.metadata) as
              | { annotations?: Record<string, string>; labels?: Record<string, string>; finalizers?: string[] }
              | undefined,
          },
        },
      }
    }

    const aplRecord = await this.saveTeamSealedSecret(teamId, updatedRequest)
    await this.doDeployment(aplRecord)
    return aplRecord.content as unknown as SealedSecretManifestResponse
  }

  async editAplNamespaceSealedSecret(
    namespace: string,
    name: string,
    data: DeepPartial<SealedSecretManifestRequest>,
    patch = false,
  ): Promise<SealedSecretManifestResponse> {
    const existing = await this.getAplNamespaceSealedSecret(namespace, name)

    let updatedRequest: SealedSecretManifestRequest
    if (patch) {
      // Merge mode: merge encryptedData
      updatedRequest = {
        kind: 'SealedSecret',
        metadata: { name },
        spec: {
          encryptedData: merge(
            cloneDeep(existing.spec.encryptedData || {}),
            (data.spec?.encryptedData || {}) as Record<string, string>,
          ),
          template: (data.spec?.template ?? existing.spec.template) as SealedSecretManifestRequest['spec']['template'],
        },
      }
    } else {
      // Replace mode: use provided encryptedData or existing
      updatedRequest = {
        kind: 'SealedSecret',
        metadata: { name },
        spec: {
          encryptedData: ((data.spec?.encryptedData ?? existing.spec.encryptedData) || {}) as Record<string, string>,
          template: {
            type: data.spec?.template?.type ?? existing.spec.template?.type,
            immutable: data.spec?.template?.immutable ?? existing.spec.template?.immutable,
            metadata: (data.spec?.template?.metadata ?? existing.spec.template?.metadata) as
              | { annotations?: Record<string, string>; labels?: Record<string, string>; finalizers?: string[] }
              | undefined,
          },
        },
      }
    }

    const aplRecord = await this.saveNamespaceSealedSecret(namespace, updatedRequest)
    await this.doDeployment(aplRecord)
    return aplRecord.content as unknown as SealedSecretManifestResponse
  }

  async deleteAplSealedSecret(teamId: string, name: string): Promise<void> {
    const filePath = this.fileStore.deleteTeamResource('SealedSecret', teamId, name)
    await this.git.removeFile(filePath)
    await this.doDeleteDeployment([filePath])
  }

  async deleteAplNamespaceSealedSecret(namespace: string, name: string): Promise<void> {
    const filePath = this.fileStore.deleteNamespaceResource('AplNamespaceSealedSecret', namespace, name)
    await this.git.removeFile(filePath)
    await this.doDeleteDeployment([filePath])
  }

  async getAplSealedSecret(teamId: string, name: string): Promise<SealedSecretManifestResponse> {
    const sealedSecret = this.fileStore.getTeamResource('SealedSecret', teamId, name)
    if (!sealedSecret) {
      throw new NotExistError(`SealedSecret ${name} not found in team ${teamId}`)
    }
    return ensureSealedSecretMetadata(sealedSecret as SealedSecretManifestResponse, teamId)
  }

  async getAplNamespaceSealedSecret(namespace: string, name: string): Promise<SealedSecretManifestResponse> {
    const sealedSecret = this.fileStore.getNamespaceResource('AplNamespaceSealedSecret', name, namespace)
    if (!sealedSecret) {
      throw new NotExistError(`SealedSecret ${name} not found in namespace ${namespace}`)
    }
    return ensureSealedSecretMetadata(sealedSecret as SealedSecretManifestResponse)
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

  getAllAplNamespaceSealedSecrets(): SealedSecretManifestResponse[] {
    const files = this.fileStore.getAllNamespaceResourcesByKind('AplNamespaceSealedSecret')

    return Array.from(files.entries()).map(([filePath, secret]) => {
      const manifest = secret as SealedSecretManifestResponse

      // strict match: env/manifests/namespaces/{namespace}/...
      const match = filePath.match(/^env\/manifests\/namespaces\/([^/]+)\//)
      const namespace = match?.[1]

      if (namespace) set(manifest, 'spec.template.metadata.namespace', namespace)
      return manifest
    })
  }

  getAplNamespaceSealedSecrets(namespace: string): SealedSecretManifestResponse[] {
    const files = this.fileStore.getNamespaceResourcesByKind('AplNamespaceSealedSecret', namespace)

    return Array.from(files.values()).map((secret) => {
      const manifest = secret as SealedSecretManifestResponse
      set(manifest, 'spec.template.metadata.namespace', namespace)
      return manifest
    })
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

  async createAplKnowledgeBase(teamId: string, data: AplKnowledgeBaseRequest): Promise<AplKnowledgeBaseResponse> {
    if (data.metadata.name.length < 2)
      throw new ValidationError('Knowledge base name must be at least 2 characters long')
    if (this.fileStore.getTeamResource('AkamaiKnowledgeBase', teamId, data.metadata.name)) {
      throw new AlreadyExists('Knowledge base name already exists')
    }

    const teamObject = toTeamObject(teamId, data)
    const aplRecord = await this.saveTeamKnowledgeBase(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplKnowledgeBaseResponse
  }

  async editAplKnowledgeBase(
    teamId: string,
    name: string,
    data: DeepPartial<AplKnowledgeBaseRequest>,
    patch = false,
  ): Promise<AplKnowledgeBaseResponse> {
    const existing = await this.getAplKnowledgeBase(teamId, name)

    const updatedSpec = patch
      ? merge(cloneDeep(existing.spec), data.spec)
      : {
          modelName: data.spec?.modelName ?? existing.spec.modelName,
          sourceUrl: data.spec?.sourceUrl ?? existing.spec.sourceUrl,
        }

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamKnowledgeBase(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplKnowledgeBaseResponse
  }

  async deleteAplKnowledgeBase(teamId: string, name: string): Promise<void> {
    const filePath = this.fileStore.deleteTeamResource('AkamaiKnowledgeBase', teamId, name)
    const relativePath = getTeamKnowledgeBaseValuesFilePath(teamId, `${name}.yaml`)
    const databasePath = getTeamDatabaseValuesFilePath(teamId, `${name}.yaml`)
    await this.git.removeFile(relativePath)
    await this.git.removeFile(databasePath)
    await this.doDeleteDeployment([filePath])
  }

  async getAplKnowledgeBase(teamId: string, name: string): Promise<AplKnowledgeBaseResponse> {
    const knowledgeBase = this.fileStore.getTeamResource('AkamaiKnowledgeBase', teamId, name)
    if (!knowledgeBase) {
      throw new NotExistError(`Knowledge base ${name} not found in team ${teamId}`)
    }
    return knowledgeBase as AplKnowledgeBaseResponse
  }

  getAplKnowledgeBases(teamId: string): AplKnowledgeBaseResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AkamaiKnowledgeBase', teamId)
    return Array.from(files.values()) as AplKnowledgeBaseResponse[]
  }

  private async saveTeamKnowledgeBase(aplTeamObject: AplTeamObject): Promise<AplRecord> {
    const { metadata } = aplTeamObject
    const teamId = metadata.labels['apl.io/teamId']
    const databaseCR = await DatabaseCR.create(teamId, metadata.name)

    const filePath = this.fileStore.setTeamResource(aplTeamObject)
    await this.git.writeFile(filePath, aplTeamObject)
    await this.saveDatabaseCR(teamId, databaseCR)

    return { filePath, content: aplTeamObject }
  }

  async createAplAgent(teamId: string, data: AplAgentRequest): Promise<AplAgentResponse> {
    if (data.metadata.name.length < 2) throw new ValidationError('Agent name must be at least 2 characters long')
    if (this.fileStore.getTeamResource('AkamaiAgent', teamId, data.metadata.name)) {
      throw new AlreadyExists('Agent name already exists')
    }
    const teamObject = toTeamObject(teamId, data)
    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplAgentResponse
  }

  async editAplAgent(
    teamId: string,
    name: string,
    data: DeepPartial<AplAgentRequest>,
    patch = false,
  ): Promise<AplAgentResponse> {
    const existing = this.getAplAgent(teamId, name)
    const updatedSpec = patch
      ? merge(cloneDeep(existing.spec), data.spec)
      : {
          foundationModel: data.spec?.foundationModel ?? existing.spec.foundationModel,
          agentInstructions: data.spec?.agentInstructions ?? existing.spec.agentInstructions,
          tools: (data.spec?.tools ?? existing.spec.tools) as typeof existing.spec.tools,
        }

    const teamObject = buildTeamObject(existing, updatedSpec)

    const aplRecord = await this.saveTeamConfigItem(teamObject)
    await this.doDeployment(aplRecord)
    return aplRecord.content as AplAgentResponse
  }

  async deleteAplAgent(teamId: string, name: string): Promise<void> {
    const filePath = this.fileStore.deleteTeamResource('AkamaiAgent', teamId, name)

    await this.git.removeFile(filePath)
    await this.doDeleteDeployment([filePath])
  }

  getAplAgent(teamId: string, name: string): AplAgentResponse {
    const agent = this.fileStore.getTeamResource('AkamaiAgent', teamId, name)
    if (!agent) {
      throw new NotExistError(`Agent ${name} not found in team ${teamId}`)
    }
    return agent as AplAgentResponse
  }

  getAplAgents(teamId: string): AplAgentResponse[] {
    const files = this.fileStore.getTeamResourcesByKindAndTeamId('AkamaiAgent', teamId)
    return Array.from(files.values()) as AplAgentResponse[]
  }

  getAllAplAgents(): AplAgentResponse[] {
    const files = this.fileStore.getAllTeamResourcesByKind('AkamaiAgent')
    return Array.from(files.values()) as AplAgentResponse[]
  }

  private async saveDatabaseCR(teamId: string, databaseCR: DatabaseCR) {
    const dbPath = getTeamDatabaseValuesFilePath(teamId, `${databaseCR.metadata.name}.yaml`)
    await this.git.writeFile(dbPath, databaseCR.toRecord())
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

  async saveAppToggle(app: AplObject): Promise<void> {
    const platformObject = buildPlatformObject('AplApp', app.metadata.name, app.spec)
    const filePath = this.fileStore.setPlatformResource(platformObject)
    await this.git.writeFile(filePath, platformObject)
  }

  async saveAdminApp(app: App): Promise<void> {
    const { id, enabled, values, rawValues } = app
    const spec: Record<string, any> = {
      ...(values || {}),
    }

    if (!isEmpty(rawValues)) {
      spec._rawValues = rawValues
    }

    if (this.canToggleApp(id)) {
      spec.enabled = !!enabled
    }

    const aplPlatformObject = buildPlatformObject('AplApp', id, spec)
    const filePath = this.fileStore.setPlatformResource(aplPlatformObject)
    await this.git.writeFile(filePath, aplPlatformObject)
  }

  async saveSettings(): Promise<void> {
    // Read raw settings from fileStore (without sealed secret merging)
    // to avoid writing encrypted ciphertext into settings YAML files
    const settings: Record<string, Record<string, any>> = {}
    const settingsFileMaps = getSettingsFileMaps(this.getRepoPath())

    for (const [name, fileMap] of settingsFileMaps.entries()) {
      const files = this.fileStore.getPlatformResourcesByKind(fileMap.kind)
      for (const [, content] of files) {
        settings[name] = cloneDeep(content?.spec || content)
      }
    }

    // Transform otomi nodeSelector from array back to object for disk storage
    if (settings.otomi?.nodeSelector && Array.isArray(settings.otomi.nodeSelector)) {
      settings.otomi.nodeSelector = arrayToObject(settings.otomi.nodeSelector as [])
    }

    // Save each setting as a separate AplPlatformObject
    for (const [settingName, fileMap] of settingsFileMaps.entries()) {
      const settingValue = settings[settingName]
      if (settingValue) {
        const aplPlatformObject = buildPlatformObject(fileMap.kind, settingName, settingValue)
        const filePath = this.fileStore.setPlatformResource(aplPlatformObject)
        await this.git.writeFile(filePath, aplPlatformObject)
      }
    }
  }

  async saveUser(user: User): Promise<AplRecord> {
    debug(`Saving user ${user.email}`)

    if (!user.id) {
      throw new Error('User id not set')
    }

    // Write SealedSecret manifest with all user fields encrypted
    const sealedSecretYaml = await createUserSealedSecret(user)
    const sealedSecretPath = getNamespaceSealedSecretsValuesFilePath(APL_USERS_NAMESPACE, user.id)
    await this.git.writeTextFile(sealedSecretPath, sealedSecretYaml)

    // Store the actual SealedSecret manifest in the fileStore so it stays in sync with disk
    const content = parseYaml(sealedSecretYaml) as unknown as AplObject

    return { filePath: sealedSecretPath, content }
  }

  async saveTeam(aplTeamObject: AplTeamObject): Promise<AplRecord> {
    const teamId = aplTeamObject.metadata.labels['apl.io/teamId']
    debug(`Saving team ${teamId}`)

    const filePath = this.fileStore.setTeamResource(aplTeamObject)
    await this.git.writeFile(filePath, aplTeamObject)

    return { filePath, content: aplTeamObject }
  }

  async deleteTeamObjects(name: string): Promise<string[]> {
    // Delete all files for this team from file store
    const teamPrefix = `env/teams/${name}/`
    const filePaths: string[] = []
    for (const key of this.fileStore.keys()) {
      if (key.startsWith(teamPrefix)) {
        this.fileStore.delete(key)
        filePaths.push(key)
      }
    }
    const teamDir = `env/teams/${name}`
    await this.git.removeDir(teamDir)
    return filePaths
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
  async logout(user: SessionUser): Promise<void> {
    if (env.AUTH_PROVIDER !== 'dex' || !user.sub) return
    try {
      await terminateSessionsByUser(decodeDexUserId(user.sub))
    } catch (err) {
      const cause = err instanceof DexProvisionError ? err.cause : err
      debug(`Dex TerminateSessionsByUser failed for ${user.sub}: ${cause}`)
    }
  }

  async resetOwnPassword(user: SessionUser, currentPassword: string, newPassword: string): Promise<void> {
    if (env.AUTH_PROVIDER !== 'dex') {
      throw new ForbiddenError('Self-service password reset is only available when AUTH_PROVIDER is dex.')
    }
    if (user.email === env.DEFAULT_PLATFORM_ADMIN_EMAIL) {
      throw new ForbiddenError(
        "The default platform admin's password is managed via cluster configuration and cannot be reset here.",
      )
    }
    if (!user.sub) throw new DexProvisionError('Session has no Dex subject; cannot revoke existing sessions.')
    if (newPassword === currentPassword) throw new BadRequestError('New password must differ from the current one.')
    this.assertPasswordLength(newPassword)
    if (!(await verifyDexPassword(user.email, currentPassword))) {
      throw new BadRequestError('Current password is incorrect.')
    }
    // Revoke before writing the new hash: if this fails, the old password is still valid and the
    // caller can safely retry. Reversing the order would let a failed write-after-revoke leave the
    // password changed with sessions still alive, with no safe way for the caller to retry.
    await terminateSessionsByUser(decodeDexUserId(user.sub))
    await updateDexPassword({ email: user.email, newHash: await hashPassword(newPassword) })
  }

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
