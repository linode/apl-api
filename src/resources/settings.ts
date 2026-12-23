import { ObjectStorageKeyRegions } from '@linode/api-v4'
import Debug from 'debug'
import { cloneDeep, map, pick, set } from 'lodash'
import { APL_SECRETS_NAMESPACE } from 'src/constants'
import { BadRequestError, NotExistError, OtomiError } from 'src/error'
import { getSettingsFileMaps } from 'src/fileStore/file-map'
import {
  buildPlatformObject,
  GitConfig,
  ObjWizard,
  SealedSecretManifestResponse,
  Settings as SettingsData,
  SettingsInfo,
} from 'src/otomi-models'
import { arrayToObject, getValuesSchema, removeBlankAttributes } from 'src/utils'
import {
  encryptAndMergeSecrets,
  extractSecretPaths,
  extractSettingsSecrets,
  filterChangedSecrets,
  removeSettingsSecrets,
  sealedSecretManifest,
} from 'src/utils/sealedSecretUtils'
import { defineClusterId, ObjectStorageClient } from 'src/utils/wizardUtils'
import { readGitSettings, storeGitConfig } from 'src/values/git-config'
import { ValuesRepository } from 'src/values/values-repository'

const debug = Debug('otomi:resources:settings')
const secretsKind = 'AplNamespaceSealedSecret'
const INTERNAL_GIT_SERVER = 'git-server.git-server.svc.cluster.local'

function settingKind(settingId: string) {
  const fileMap = getSettingsFileMaps('').get(settingId)
  if (!fileMap) throw new NotExistError(`Unknown settingId ${settingId}`)
  return fileMap.kind
}

/** The console edits otomi.nodeSelector as a list of name/value pairs; it is stored as an object. */
function nodeSelectorAsList(settings: SettingsData): void {
  const nodeSelector = settings.otomi?.nodeSelector
  if (Array.isArray(nodeSelector)) return
  set(
    settings,
    'otomi.nodeSelector',
    Object.entries(nodeSelector || {}).map(([name, value]) => ({ name, value })),
  )
}

/** Git config is changed through /v2/git, so it is not stored with the otomi setting. */
function storedOtomi({ git: _git, nodeSelector, ...otomi }: Record<string, any>): Record<string, any> {
  return nodeSelector === undefined ? otomi : { ...otomi, nodeSelector: arrayToObject(nodeSelector as []) }
}

async function secretPathsOf(settingId: string): Promise<string[]> {
  const subSchema = (await getValuesSchema()).properties?.[settingId]
  return subSchema ? extractSecretPaths(subSchema) : []
}

/**
 * Platform settings, one file per setting. Secret fields are stored apart, in a SealedSecret
 * named `{settingId}-secrets`, so the settings file never holds them.
 */
export class Settings {
  constructor(private values: ValuesRepository) {}

  /**
   * The settings with their secrets as sealed ciphertext. All settings when no ids are given;
   * otomi.git is only added when otomi is asked for.
   */
  async get(settingIds?: string[]): Promise<SettingsData> {
    const knownIds = [...getSettingsFileMaps('').keys()]
    const ids = settingIds?.length ? knownIds.filter((id) => settingIds.includes(id)) : knownIds
    const settings: SettingsData = {}
    for (const id of ids) {
      const setting = this.values.getSetting(id)
      if (setting) settings[id] = cloneDeep(setting)
    }
    if (!settingIds?.length || settingIds.includes('otomi')) nodeSelectorAsList(settings)
    if (settingIds?.includes('otomi')) set(settings, 'otomi.git', await readGitSettings())
    for (const id of Object.keys(settings)) await this.mergeSecrets(id, settings[id] as Record<string, any>)
    return settings
  }

  async info(): Promise<SettingsInfo> {
    const settings = await this.get(['cluster', 'dns', 'otomi', 'smtp', 'ingress'])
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

  /** Creates the Linode object storage buckets and keys for the platform apps, and stores them in the obj setting. */
  async createObjWizard(editor: string, data: ObjWizard): Promise<ObjWizard> {
    const { obj } = await this.get(['obj'])
    const settingsdata = { obj: { ...obj, showWizard: data.showWizard } }
    const createdBuckets = [] as Array<string>
    if (data?.apiToken && data?.regionId) {
      const lkeClusterId: undefined | string = defineClusterId(this.values.getSetting('cluster')?.name)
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
        }
        createdBuckets.push(bucketLabel)
        debug(`${bucketLabel} bucket is created.`)
      }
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
    await this.edit(editor, 'obj', settingsdata as SettingsData)
    debug('Object storage settings have been configured.')
    return {
      status: 'success',
      regionId: data.regionId,
      objBuckets: createdBuckets,
    } as ObjWizard
  }

  async edit(editor: string, settingId: string, data: SettingsData): Promise<SettingsData> {
    const kind = settingKind(settingId)
    const given = cloneDeep(data[settingId] ?? {}) as Record<string, any>
    const setting = settingId === 'otomi' ? storedOtomi(given) : given
    const secretPaths = await secretPathsOf(settingId)
    const secretsName = `${settingId}-secrets`
    const sealedSecrets = await this.sealChanged(secretsName, extractSettingsSecrets(secretPaths, setting))
    const stored = removeBlankAttributes(removeSettingsSecrets(secretPaths, cloneDeep(setting)))

    await this.values.commitAndPush(editor, async (worktree) => {
      await worktree.write(buildPlatformObject(kind, settingId, stored))
      if (Object.keys(sealedSecrets).length === 0) return
      const encryptedData = { ...this.encryptedData(secretsName), ...sealedSecrets }
      const manifest = sealedSecretManifest(
        undefined,
        { kind: 'SealedSecret', metadata: { name: secretsName }, spec: { encryptedData } },
        APL_SECRETS_NAMESPACE,
      )
      await worktree.writeInNamespace(secretsKind, APL_SECRETS_NAMESPACE, manifest as never)
    })
    return { [settingId]: removeBlankAttributes(setting) }
  }

  async gitSettings(): Promise<Partial<GitConfig>> {
    return readGitSettings()
  }

  /** Throws when the remote can't be reached; true when its branch already exists. */
  async testGitRemote(gitConfig: GitConfig): Promise<boolean> {
    return this.values.testRemote(gitConfig)
  }

  /**
   * Moves the Values Repository to another repository or branch, which must be empty: the current
   * history is pushed there and Root clones it again. Credentials or identity alone are only stored.
   */
  async migrateGit(editor: string, gitConfig: GitConfig, remoteHasContent: boolean): Promise<void> {
    const { repoUrl, branch } = this.values.gitConfig
    if (repoUrl !== gitConfig.repoUrl || branch !== gitConfig.branch) {
      if (remoteHasContent) throw new BadRequestError(`Branch ${gitConfig.branch} in repository is not empty`)
      await this.values.commitToNewRemote(editor, gitConfig, async (worktree) => {
        // An external repository replaces the internal git-server
        if (gitConfig.repoUrl.includes(INTERNAL_GIT_SERVER)) return
        const gitServer = this.values.getPlatformResource('AplApp', 'git-server')
        if (gitServer && gitServer.spec?.enabled !== false)
          await worktree.write(buildPlatformObject('AplApp', 'git-server', { ...gitServer.spec, enabled: false }))
      })
    }
    await this.values.useGitConfig(await storeGitConfig(gitConfig))
  }

  /** Sealing reads the cluster's key, so it happens before the commit. Values that are still the stored ciphertext are left out. */
  private async sealChanged(secretsName: string, secrets: Record<string, string>): Promise<Record<string, string>> {
    const changed = filterChangedSecrets(secrets, this.encryptedData(secretsName))
    return encryptAndMergeSecrets(secretsName, APL_SECRETS_NAMESPACE, changed, {})
  }

  private async mergeSecrets(settingId: string, setting: Record<string, any>): Promise<void> {
    const encryptedData = this.encryptedData(`${settingId}-secrets`)
    for (const dotPath of await secretPathsOf(settingId)) {
      const key = dotPath.replace(/\./g, '_')
      if (key in encryptedData) set(setting, dotPath, encryptedData[key])
    }
  }

  private encryptedData(secretsName: string): Record<string, string> {
    const manifest = this.values.getNamespaceResource(secretsKind, APL_SECRETS_NAMESPACE, secretsName)
    return (manifest as SealedSecretManifestResponse | undefined)?.spec?.encryptedData ?? {}
  }
}
