import Debug from 'debug'
import { rmSync } from 'fs'
import { cloneDeep, merge } from 'lodash'
import { AlreadyExists, NotExistError } from 'src/error'
import { getResourceFilePath } from 'src/fileStore/file-map'
import {
  AplCatalogChartResponse,
  AplCatalogRequest,
  AplCatalogResponse,
  DeepPartial,
  toPlatformObject,
} from 'src/otomi-models'
import { fetchWorkloadCatalog } from 'src/utils/workloadUtils'
import { CATALOG_CACHE_PATH, cleanEnv } from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'

const debug = Debug('otomi:resources:catalogs')
const env = cleanEnv({ CATALOG_CACHE_PATH })
const kind = 'AplCatalog'

type CatalogSpec = AplCatalogResponse['spec']

function chartResponse(chartName: string, spec: CatalogSpec, charts: any[]): AplCatalogChartResponse {
  const { chartsPath, branch, repositoryUrl } = spec
  const chartSpecs = charts.map((chart) => ({ ...chart, chartsPath, branch, repositoryUrl }))
  return toPlatformObject('AplCatalogChart', chartName, chartSpecs) as unknown as AplCatalogChartResponse
}

/** Helm chart catalogs from git repositories. Their charts are cached on disk, per catalog and branch. */
export class Catalogs {
  constructor(private values: ValuesRepository) {}

  list(enabled?: boolean): AplCatalogResponse[] {
    const catalogs = this.values.getPlatformResources(kind) as AplCatalogResponse[]
    return enabled === undefined ? catalogs : catalogs.filter((catalog) => catalog.spec.enabled === enabled)
  }

  get(name: string): AplCatalogResponse {
    const catalog = this.values.getPlatformResource(kind, name)
    if (!catalog) throw new NotExistError(`AplCatalog with name: ${name} not found`)
    return catalog as AplCatalogResponse
  }

  async create(editor: string, request: AplCatalogRequest): Promise<AplCatalogResponse> {
    const catalog = await this.values.commitAndPush(editor, async (worktree) => {
      if (this.values.getPlatformResource(kind, request.metadata.name))
        throw new AlreadyExists('AplCatalog name already exists')
      const created = toPlatformObject(kind, request.metadata.name, request.spec) as AplCatalogResponse
      await worktree.write(created)
      return created
    })
    this.warmCache(catalog.spec)
    return catalog
  }

  async replace(editor: string, name: string, request: AplCatalogRequest): Promise<AplCatalogResponse> {
    return this.edit(editor, name, (spec) => ({ ...spec, ...request.spec }))
  }

  async patch(editor: string, name: string, request: DeepPartial<AplCatalogRequest>): Promise<AplCatalogResponse> {
    return this.edit(editor, name, (spec) => merge(cloneDeep(spec), request.spec))
  }

  async delete(editor: string, name: string): Promise<void> {
    await this.values.commitAndPush(editor, (worktree) => worktree.deleteFile(getResourceFilePath(kind, name)))
    rmSync(`${env.CATALOG_CACHE_PATH}/${encodeURIComponent(name)}`, { recursive: true, force: true })
  }

  async charts(name: string): Promise<AplCatalogChartResponse[]> {
    const { spec } = this.get(name)
    const charts = await this.fetchCharts(spec)
    return charts.map((chart) => chartResponse(chart.name, spec, [chart]))
  }

  async chart(name: string, chartName: string): Promise<AplCatalogChartResponse> {
    const { spec } = this.get(name)
    const chart = (await this.fetchCharts(spec)).find((c) => c.name === chartName)
    return chartResponse(chartName, spec, chart ? [chart] : [])
  }

  async refreshCache(name?: string): Promise<void> {
    const catalogs = this.list(true).filter((catalog) => !name || catalog.spec.name === name)
    for (const { spec } of catalogs) await this.fetchCharts(spec, true)
  }

  private async edit(
    editor: string,
    name: string,
    newSpec: (spec: CatalogSpec) => CatalogSpec,
  ): Promise<AplCatalogResponse> {
    const catalog = await this.values.commitAndPush(editor, async (worktree) => {
      const edited = toPlatformObject(kind, name, newSpec(this.get(name).spec)) as AplCatalogResponse
      await worktree.write(edited)
      return edited
    })
    this.warmCache(catalog.spec)
    return catalog
  }

  private warmCache(spec: CatalogSpec): void {
    void this.fetchCharts(spec, true)
  }

  private async fetchCharts(spec: CatalogSpec, forceRefresh = false): Promise<any[]> {
    const { repositoryUrl, branch, name, chartsPath } = spec
    const cacheDir = `${env.CATALOG_CACHE_PATH}/${encodeURIComponent(name)}/${encodeURIComponent(branch)}`
    const gitea = this.values.getPlatformResource('AplApp', 'gitea')?.spec
    const cluster = this.values.getPlatformResources('AplCluster')[0]?.spec
    try {
      const { catalog } = await fetchWorkloadCatalog(
        repositoryUrl,
        cacheDir,
        branch,
        gitea,
        cluster?.domainSuffix,
        undefined,
        chartsPath as string | undefined,
        forceRefresh,
      )
      return catalog
    } catch (e) {
      debug(`Fetching catalog ${name} failed: ${e.message}`)
      return []
    }
  }
}
