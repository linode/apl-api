import { cloneDeep } from 'lodash'
import { APL_SECRETS_NAMESPACE } from 'src/constants'
import { BadRequestError, NotExistError } from 'src/error'
import { getSettingsFileMaps } from 'src/fileStore/file-map'
import {
  buildPlatformObject,
  GitConfig,
  SealedSecretManifestResponse,
  Settings as SettingsData,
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
import { readGitSettings, storeGitConfig } from 'src/values/git-config'
import { ValuesRepository } from 'src/values/values-repository'

const secretsKind = 'AplNamespaceSealedSecret'
const INTERNAL_GIT_SERVER = 'git-server.git-server.svc.cluster.local'

function settingKind(settingId: string) {
  const fileMap = getSettingsFileMaps('').get(settingId)
  if (!fileMap) throw new NotExistError(`Unknown settingId ${settingId}`)
  return fileMap.kind
}

/** The console edits otomi.nodeSelector as a list of name/value pairs; it is stored as an object. Git config is changed through /v2/git. */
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

  private encryptedData(secretsName: string): Record<string, string> {
    const manifest = this.values.getNamespaceResource(secretsKind, APL_SECRETS_NAMESPACE, secretsName)
    return (manifest as SealedSecretManifestResponse | undefined)?.spec?.encryptedData ?? {}
  }
}
