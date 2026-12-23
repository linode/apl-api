import { CoreV1Api, KubeConfig } from '@kubernetes/client-node'
import Debug from 'debug'
import { ForbiddenError, NotExistError, OtomiError, ValidationError } from 'src/error'
import { getKubernetesVersion, isK8sReachable, mergeCanaryServices, toK8sService } from 'src/k8s-operations'
import KubeCfgGenerator from 'src/kubecfg'
import { K8sService, SessionUser } from 'src/otomi-models'
import {
  cleanEnv,
  KUBECONFIG_ALLOW_INSECURE,
  KUBECONFIG_EXPIRATION_SECONDS,
  KUBECONFIG_SERVICEACCOUNT,
} from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'

const debug = Debug('otomi:resources:kubernetes')
const env = cleanEnv({ KUBECONFIG_ALLOW_INSECURE, KUBECONFIG_EXPIRATION_SECONDS, KUBECONFIG_SERVICEACCOUNT })

/** What runs in the cluster: pods and services of teams, and the credentials to reach a team's namespace. */
export class Kubernetes {
  private api?: CoreV1Api

  constructor(private values: ValuesRepository) {}

  async version(): Promise<string | undefined> {
    return getKubernetesVersion()
  }

  async podLabels(workloadName: string, namespace?: string): Promise<Record<string, string>> {
    console.log('Fetching pod labels for workload', workloadName, namespace)
    const api = this.coreApi()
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

  async podNames(labelSelector: string, namespace?: string): Promise<string[]> {
    const api = this.coreApi()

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

  async services(teamId: string): Promise<K8sService[]> {
    if (env.isDev && !(await isK8sReachable())) return []
    const { items } = await this.coreApi().listNamespacedService({ namespace: `team-${teamId}` })
    return mergeCanaryServices(items.flatMap((item) => toK8sService(item) ?? []))
  }

  /** The team's Harbor push secret as a docker config. */
  async dockerConfig(teamId: string): Promise<string> {
    this.assertTeamExists(teamId)
    const secret = await this.coreApi().readNamespacedSecret({ name: 'harbor-pushsecret', namespace: `team-${teamId}` })
    return Buffer.from(secret.data!['.dockerconfigjson'], 'base64').toString('ascii')
  }

  /** A kubeconfig for the team's namespace. Platform admins get it through the team-admin service account. */
  async kubecfg(teamId: string, sessionUser: SessionUser): Promise<Record<string, any>> {
    this.assertTeamExists(teamId)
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
    const cluster = this.values.getSetting('cluster')
    if (!cluster?.apiServer) {
      throw new ValidationError('Cluster API server URL is not defined in settings, cannot generate kubeconfig.')
    }
    const cfgGenerator = new KubeCfgGenerator({
      serviceAccount: env.KUBECONFIG_SERVICEACCOUNT,
      clusterName: cluster.name,
      apiServer: cluster.apiServer,
      expirationSeconds: env.KUBECONFIG_EXPIRATION_SECONDS,
      allowInsecure: env.KUBECONFIG_ALLOW_INSECURE,
    })
    return cfgGenerator.getKubeCfg(saNamespace, targetNamespace, sessionUser.sub)
  }

  private assertTeamExists(teamId: string): void {
    if (!this.values.getTeamResource('AplTeamSettingSet', teamId, 'settings'))
      throw new NotExistError(`Team ${teamId} not found`)
  }

  private coreApi(): CoreV1Api {
    if (!this.api) {
      const kc = new KubeConfig()
      kc.loadFromDefault()
      this.api = kc.makeApiClient(CoreV1Api)
    }
    return this.api
  }
}
