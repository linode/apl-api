import { isEmpty, omit } from 'lodash'
import { getAppList, getAppSchema } from 'src/app'
import { BadRequestError, NotExistError } from 'src/error'
import { getKubernetesVersion } from 'src/k8s-operations'
import { AplObject, App, buildPlatformObject } from 'src/otomi-models'
import { isKnativeSupported } from 'src/utils/k8sUtils'
import { cleanEnv, HIDDEN_APPS, PREINSTALLED_EXCLUDED_APPS } from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'

const env = cleanEnv({ HIDDEN_APPS, PREINSTALLED_EXCLUDED_APPS })
const kind = 'AplApp'

const canToggle = (id: string): boolean => getAppSchema(id).properties!.enabled !== undefined

interface ManagedApp extends App {
  managed?: boolean
}

/** Platform apps. Each app's values are stored in its own file; `_rawValues` overrides chart values. */
export class Apps {
  constructor(private values: ValuesRepository) {}

  /** The apps this cluster offers: knative needs a supported Kubernetes version, and a pre-installed platform hides the apps it manages. */
  async list(): Promise<App[]> {
    const knativeSupported = await this.knativeSupported()
    const excluded = this.excludedApps()
    return getAppList()
      .map((id) => this.app(id))
      .filter((app) => (knativeSupported || app.id !== 'knative') && !excluded.includes(app.id))
      .map((app) => ({ id: app.id, enabled: Boolean(app.values?.enabled ?? true) }))
  }

  /** Teams see the apps that run per team and the shared admin apps. */
  async listForTeam(teamId: string): Promise<App[]> {
    const apps = await this.list()
    if (teamId === 'admin') return apps
    const { adminApps, teamApps } = this.values.getCore()
    return apps.filter(
      (app) => adminApps.find((a) => a.name === app.id)?.isShared || teamApps.some((a) => a.name === app.id),
    )
  }

  async get(teamId: string, id: string): Promise<ManagedApp> {
    const app: ManagedApp = this.app(id)
    if ((id === 'knative' && !(await this.knativeSupported())) || this.excludedApps().includes(id)) app.managed = true
    if (teamId === 'admin') return app
    return { id: app.id, enabled: app.enabled }
  }

  async edit(editor: string, id: string, data: App): Promise<App> {
    const spec: Record<string, any> = omit(data.values, ['enabled', '_rawValues'])
    if (!isEmpty(data.values?._rawValues)) spec._rawValues = data.values!._rawValues
    if (canToggle(id)) spec.enabled = !!data.values?.enabled

    await this.values.commitAndPush(editor, async (worktree) => {
      this.stored(id)
      await worktree.write(buildPlatformObject(kind, id, spec))
    })
    return { id, values: spec }
  }

  async toggle(editor: string, ids: string[], enabled: boolean): Promise<void> {
    await this.values.commitAndPush(editor, async (worktree) => {
      const toggled = ids.map((id) => this.stored(id)).filter((app) => canToggle(app.metadata.name))
      if (toggled.length === 0) throw new BadRequestError(`Failed toggling apps ${ids.toString()}`)
      for (const app of toggled) {
        await worktree.write(buildPlatformObject(kind, app.metadata.name, { ...app.spec, enabled }))
      }
    })
  }

  private app(id: string): App {
    return { id, values: this.stored(id).spec }
  }

  private async knativeSupported(): Promise<boolean> {
    const k8sVersion = await getKubernetesVersion()
    return !k8sVersion || isKnativeSupported(k8sVersion)
  }

  private excludedApps(): string[] {
    if (!this.values.getSetting('otomi')?.isPreInstalled) return []
    return env.PREINSTALLED_EXCLUDED_APPS.apps.concat(env.HIDDEN_APPS.apps)
  }

  private stored(id: string): AplObject {
    const app = this.values.getPlatformResource(kind, id)
    if (!app) throw new NotExistError(`App ${id} not found`)
    return app
  }
}
