import { getRegions, Region, ResourcePage } from '@linode/api-v4'
import Debug from 'debug'
import { isLocalDexSubject } from 'src/clients/dexClient'
import { Session as SessionData, SessionUser } from 'src/otomi-models'
import { getValuesSchema } from 'src/utils'
import { getSealedSecretsPEM } from 'src/utils/sealedSecretUtils'
import {
  cleanEnv,
  CUSTOM_ROOT_CA,
  DEFAULT_PLATFORM_ADMIN_EMAIL,
  EDITOR_INACTIVITY_TIMEOUT,
  OBJ_STORAGE_APPS,
  OBJECT_STORAGE_UI_EXCLUSIONS,
  VERSIONS,
} from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'

const debug = Debug('otomi:resources:session')
const env = cleanEnv({
  CUSTOM_ROOT_CA,
  DEFAULT_PLATFORM_ADMIN_EMAIL,
  EDITOR_INACTIVITY_TIMEOUT,
  OBJ_STORAGE_APPS,
  OBJECT_STORAGE_UI_EXCLUSIONS,
  VERSIONS,
})

async function objStorageRegions(): Promise<{ id: string; label: string }[]> {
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
  return allRegions
    .filter(
      (region) =>
        region.capabilities?.includes('Object Storage') && !env.OBJECT_STORAGE_UI_EXCLUSIONS.includes(region.id),
    )
    .sort((a, b) => a.label.localeCompare(b.label))
    .map(({ id, label }) => ({ id, label }))
}

/** What the console loads at start: the user, the platform's core config, versions and the sealing key. */
export class Session {
  constructor(private values: ValuesRepository) {}

  /** Whether the API serves requests: Root has its values, and isn't locked by a git migration. */
  apiStatus(): { loaded: boolean; locked: boolean } {
    return this.values.status
  }

  async get(user: SessionUser): Promise<SessionData> {
    const { commitSha, corrupt } = this.values.head
    return {
      ca: env.CUSTOM_ROOT_CA,
      core: this.values.getCore() as Record<string, any>,
      corrupt,
      inactivityTimeout: env.EDITOR_INACTIVITY_TIMEOUT,
      sealedSecretsPEM: await getSealedSecretsPEM(),
      user,
      defaultPlatformAdminEmail: env.DEFAULT_PLATFORM_ADMIN_EMAIL,
      canResetPassword: user.email !== env.DEFAULT_PLATFORM_ADMIN_EMAIL && isLocalDexSubject(user.sub),
      objectStorage: {
        showWizard: this.values.getSetting('obj')?.showWizard ?? true,
        objStorageApps: env.OBJ_STORAGE_APPS,
        objStorageRegions: await objStorageRegions(),
      },
      versions: {
        core: this.values.getSetting('otomi')?.version ?? env.VERSIONS.core,
        api: env.VERSIONS.api ?? process.env.npm_package_version!,
        console: env.VERSIONS.console,
        values: commitSha,
      },
      valuesSchema: await getValuesSchema(),
    }
  }
}
