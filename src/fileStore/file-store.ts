// The in-memory key-value store: file path -> parsed content
import Debug from 'debug'
import { ensureDir } from 'fs-extra'
import { writeFile } from 'fs/promises'
import { globSync } from 'glob'
import { merge } from 'lodash'
import path from 'path'
import { stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'
import { APL_KINDS, AplKind, AplObject, AplPlatformObject, AplRecord, AplTeamObject } from '../otomi-models'
import { loadRawYaml, loadYaml } from '../utils'
import { getFileMapForKind, getFileMaps, getNamespaceResourceFilePath, getResourceFilePath } from './file-map'

const debug = Debug('otomi:file-store')

// Zod schema for validating APL objects (team resources)
const AplObjectSchema = z.object({
  kind: z.enum(APL_KINDS),
  metadata: z.looseObject({
    name: z.string(),
    labels: z.record(z.string(), z.string()).optional(),
  }),
  spec: z.record(z.string(), z.any()),
  status: z.record(z.string(), z.any()).default({}),
})

export function getTeamIdFromPath(filePath: string): string | undefined {
  const match = filePath.match(/\/teams\/([^/]+)/)
  return match ? match[1] : undefined
}

export async function writeFileToDisk(repoPath: string, relativePath: string, content: AplObject): Promise<void> {
  const fullPath = path.join(repoPath, relativePath)
  await ensureDir(path.dirname(fullPath))
  const yamlContent = stringifyYaml(content)
  await writeFile(fullPath, yamlContent, 'utf8')
}

function shouldSkipValidation(filePath: string): boolean {
  return filePath.includes('/sealedsecrets/') || filePath.includes('/workloadValues/')
}

function isRawContent(filePath: string): boolean {
  return filePath.includes('/workloadValues/')
}

export class FileStore {
  private store: Map<string, AplObject> = new Map()
  /** The commit this content belongs to. Root's checkout can be ahead of it. */
  commitSha?: string

  // Static factory method to load FileStore from disk
  static async load(envDir: string): Promise<FileStore> {
    const store = new FileStore()
    const fileMaps = getFileMaps(envDir)

    // PASS 1: Load all files into temporary storage
    const allFiles = new Map<string, AplObject>()

    const fileMapResults = await Promise.all(
      Array.from(fileMaps.values()).map(async (fileMap) => {
        const files = globSync(fileMap.pathGlob, { nodir: true, dot: false })
        return files.sort()
      }),
    )

    const filesToLoad = fileMapResults.flat()

    await Promise.all(
      filesToLoad.map(async (filePath) => {
        try {
          const rawContent = isRawContent(filePath) ? await loadRawYaml(filePath) : await loadYaml(filePath)
          const relativePath = path.relative(envDir, filePath)

          // Skip validation for specific file paths
          if (shouldSkipValidation(filePath)) {
            allFiles.set(relativePath, rawContent as AplObject)
            return
          }

          // Validate all other kinds
          const result = AplObjectSchema.safeParse(rawContent)

          if (!result.success) {
            debug(`Validation failed for ${relativePath}:`, result.error.message)
            return
          }

          if (!result.data) {
            debug(`No content found for ${relativePath}`)
            return
          }

          allFiles.set(relativePath, result.data as AplObject)
        } catch (error) {
          debug(`Failed to load file ${filePath}:`, error)
        }
      }),
    )

    // PASS 2: Merge legacy secret files (secrets.*.yaml) into main files
    // This provides backward compatibility for installations migrating from SOPS encryption
    const hasSecretFiles = Array.from(allFiles.keys()).some((fp) => fp.includes('/secrets.'))
    if (hasSecretFiles) {
      for (const [filePath, content] of allFiles.entries()) {
        if (filePath.includes('/secrets.')) {
          // This is a secret file - find its main file
          const mainFilePath = filePath.replace('/secrets.', '/')
          const mainContent = allFiles.get(mainFilePath)

          if (mainContent) {
            // Normal case: merge secret spec into main spec using DEEP merge
            mainContent.spec = merge({}, mainContent.spec, content.spec)
          } else {
            // Special case (users): no main file exists, secret IS the main
            // Store at main path (without secrets. prefix)
            allFiles.set(mainFilePath, content)
          }
          // Remove secret file from map (don't store separately)
          allFiles.delete(filePath)
        }
      }
    }

    // Store final merged files
    for (const [filePath, content] of allFiles.entries()) {
      store.set(filePath, content)
    }

    return store
  }

  get(filePath: string): AplObject | undefined {
    return this.store.get(filePath)
  }

  //Set types that do not adhere to AplObject e.g. SealedSecrets and WorkloadValues
  set(filePath: string, content: any): AplRecord {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    this.store.set(filePath, content)
    return { filePath, content }
  }

  delete(filePath: string): string {
    this.store.delete(filePath)
    return filePath
  }

  keys(): IterableIterator<string> {
    return this.store.keys()
  }

  // Typed methods for team resources
  getTeamResource(kind: AplKind, teamId: string, name: string): AplObject | undefined {
    const filePath = getResourceFilePath(kind, name, teamId)
    return this.store.get(filePath)
  }

  setTeamResource(aplTeamObject: AplTeamObject): string {
    const filePath = getResourceFilePath(
      aplTeamObject.kind,
      aplTeamObject.metadata.name,
      aplTeamObject.metadata.labels['apl.io/teamId'],
    )
    this.store.set(filePath, aplTeamObject)
    return filePath
  }

  deleteTeamResource(kind: AplKind, teamId: string, name: string): string {
    const filePath = getResourceFilePath(kind, name, teamId)
    this.store.delete(filePath)
    return filePath
  }

  deleteNamespaceResource(kind: AplKind, namespace: string, name: string): string {
    const filePath = getNamespaceResourceFilePath(kind, name, namespace)
    this.store.delete(filePath)
    return filePath
  }

  getPlatformResource(kind: AplKind, name: string): AplObject | undefined {
    const filePath = getResourceFilePath(kind, name)
    return this.store.get(filePath)
  }

  getNamespaceResource(kind: AplKind, name: string, namespace: string): AplObject | undefined {
    const filePath = getNamespaceResourceFilePath(kind, name, namespace)
    return this.store.get(filePath)
  }

  setPlatformResource(aplPlatformObject: AplPlatformObject): string {
    const filePath = getResourceFilePath(aplPlatformObject.kind, aplPlatformObject.metadata.name)
    this.store.set(filePath, aplPlatformObject)
    return filePath
  }

  deletePlatformResource(kind: AplKind, name: string): string {
    const filePath = getResourceFilePath(kind, name)
    this.store.delete(filePath)
    return filePath
  }

  // Get platform resources (no team scope - e.g. settings)
  getPlatformResourcesByKind(kind: AplKind): Map<string, AplObject> {
    const fileMap = getFileMapForKind(kind)
    if (!fileMap) {
      throw new Error(`Unknown kind: ${kind}`)
    }

    // Platform resources don't have {teamId} in their path
    // e.g., 'env/settings/{name}.yaml' → 'env/settings/'
    const prefix = fileMap.pathTemplate.replace('{name}.yaml', '')
    const result = new Map<string, AplObject>()

    for (const filePath of this.store.keys()) {
      if (filePath.startsWith(prefix) && filePath.endsWith('.yaml')) {
        const content = this.store.get(filePath)
        if (content) result.set(filePath, content)
      }
    }

    return result
  }

  // Get ALL team resources across all teams (e.g., all workloads, all services)
  getAllTeamResourcesByKind(kind: AplKind): Map<string, AplObject> {
    const fileMap = getFileMapForKind(kind)
    if (!fileMap) {
      throw new Error(`Unknown kind: ${kind}`)
    }

    // Extract resource path segment from template
    // e.g., 'env/teams/{teamId}/workloads/{name}.yaml' → '/workloads'
    const parts = fileMap.pathTemplate.split('{teamId}')
    const resourcePath = parts[1].replace('/{name}.yaml', '')
    const result = new Map<string, AplObject>()

    // Match any path containing this resource segment
    // e.g., matches 'env/teams/*/workloads/*.yaml'
    for (const filePath of this.store.keys()) {
      if (filePath.includes(resourcePath) && filePath.endsWith('.yaml')) {
        const content = this.store.get(filePath)
        if (content) result.set(filePath, content)
      }
    }

    return result
  }

  getAllNamespaceResourcesByKind(kind: AplKind): Map<string, AplObject> {
    const fileMap = getFileMapForKind(kind)
    if (!fileMap) throw new Error(`Unknown kind: ${kind}`)

    const parts = fileMap.pathTemplate.split('{namespace}')
    if (parts.length < 2) {
      throw new Error(`Kind ${kind} is not namespace-scoped (missing {namespace} in pathTemplate)`)
    }

    // parts[0] => 'env/manifests/namespaces/'
    const namespacePrefix = parts[0]

    // parts[1] => '/sealedsecrets/{name}.yaml'  -> '/sealedsecrets/'
    const resourceDir = parts[1].replace('{name}.yaml', '') // keeps trailing slash

    const result = new Map<string, AplObject>()

    for (const filePath of this.store.keys()) {
      if (!filePath.startsWith(namespacePrefix)) continue
      if (!filePath.includes(resourceDir)) continue
      if (!filePath.endsWith('.yaml')) continue

      const content = this.store.get(filePath)
      if (content) result.set(filePath, content)
    }

    return result
  }

  getNamespaceResourcesByKind(kind: AplKind, namespace: string): Map<string, AplObject> {
    const fileMap = getFileMapForKind(kind)
    if (!fileMap) throw new Error(`Unknown kind: ${kind}`)

    const parts = fileMap.pathTemplate.split('{namespace}')
    if (parts.length < 2) {
      throw new Error(`Kind ${kind} is not namespace-scoped (missing {namespace} in pathTemplate)`)
    }

    const namespacePrefix = parts[0] // 'env/manifests/namespaces/'
    const resourceDir = parts[1].replace('{name}.yaml', '') // '/sealedsecrets/'

    const result = new Map<string, AplObject>()

    // Only match this namespace:
    // env/manifests/namespaces/{namespace}/sealedsecrets/*.yaml
    const requiredPrefix = `${namespacePrefix}${namespace}${resourceDir}`

    for (const filePath of this.store.keys()) {
      if (!filePath.startsWith(requiredPrefix)) continue
      if (!filePath.endsWith('.yaml')) continue

      const content = this.store.get(filePath)
      if (content) result.set(filePath, content)
    }

    return result
  }

  // Return namespaces that contain at least one sealedsecret
  getNamespacesWithSealedSecrets(): string[] {
    // Requires a unique AplNamespaceSealedSecret kind because SealedSecret is used for teams, see file-map.ts
    const sealedSecretKind: AplKind = 'AplNamespaceSealedSecret'

    const fileMap = getFileMapForKind(sealedSecretKind)
    if (!fileMap) throw new Error(`Unknown kind: ${sealedSecretKind}`)

    const parts = fileMap.pathTemplate.split('{namespace}')
    if (parts.length < 2) {
      throw new Error(`Kind ${sealedSecretKind} is not namespace-scoped (missing {namespace} in pathTemplate)`)
    }

    const namespacePrefix = parts[0]
    const resourceDir = parts[1].replace('{name}.yaml', '') // keeps trailing slash

    const namespaces = new Set<string>()

    for (const filePath of this.store.keys()) {
      if (!filePath.startsWith(namespacePrefix)) continue
      if (!filePath.includes(resourceDir)) continue
      if (!filePath.endsWith('.yaml')) continue

      const rest = filePath.slice(namespacePrefix.length)
      const namespace = rest.split('/')[0]
      if (namespace) namespaces.add(namespace)
    }

    // apl-users secrets are managed separately via user endpoints, not platform secrets
    namespaces.delete('apl-users')

    return Array.from(namespaces)
  }

  getTeamResourcesByKindAndTeamId(kind: AplKind, teamId: string): Map<string, AplObject> {
    const fileMap = getFileMapForKind(kind)
    if (!fileMap) {
      throw new Error(`Unknown kind: ${kind}`)
    }

    // Generate exact prefix for this team
    // e.g., 'env/teams/team1/workloads/'
    const prefix = fileMap.pathTemplate.replace('{teamId}', teamId).replace('{name}.yaml', '')
    const result = new Map<string, AplObject>()

    // Exact prefix match
    for (const filePath of this.store.keys()) {
      if (filePath.startsWith(prefix) && filePath.endsWith('.yaml')) {
        const content = this.store.get(filePath)
        if (content) result.set(filePath, content)
      }
    }

    return result
  }

  getTeamIds(): string[] {
    const teamIds = new Set<string>()
    for (const filePath of this.store.keys()) {
      const teamId = getTeamIdFromPath(filePath)
      if (teamId) teamIds.add(teamId)
    }
    return Array.from(teamIds).sort()
  }

  // Copy from another FileStore
  copyFrom(other: FileStore): void {
    for (const filePath of other.keys()) {
      this.store.set(filePath, other.get(filePath)!)
    }
  }
}
