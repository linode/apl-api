import { Request } from 'express'
import { JSONSchema4 } from 'json-schema'
import { components, operations, paths } from 'src/generated-schema'
import OtomiStack from 'src/otomi-stack'

export type App = components['schemas']['App']
export type AppEnabled = components['schemas']['AppEnabled']
export type AppList = components['schemas']['AppList']
export type AplKnowledgeBaseRequest = components['schemas']['AplKnowledgeBaseRequest']
export type AplKnowledgeBaseResponse = components['schemas']['AplKnowledgeBaseResponse']
export type AplAgentRequest = components['schemas']['AplAgentRequest']
export type AplAgentResponse = components['schemas']['AplAgentResponse']
export type AplAIModelResponse = components['schemas']['AplAIModelResponse']
export type Kubecfg = components['schemas']['Kubecfg']
export type K8sService = components['schemas']['K8sService']
export type Netpol = components['schemas']['Netpol']
export type AplNetpolRequest = components['schemas']['AplNetpolRequest']
export type AplNetpolResponse = components['schemas']['AplNetpolResponse']
export type SealedSecret = components['schemas']['SealedSecret']
export type SealedSecretManifest = components['schemas']['SealedSecretManifest']
export type SealedSecretManifestSpec = components['schemas']['SealedSecretManifestSpec']
export type SealedSecretManifestRequest = components['schemas']['SealedSecretManifestRequest']
export type SealedSecretManifestResponse = components['schemas']['SealedSecretManifestResponse']
export type SealedSecretsKeys = components['schemas']['SealedSecretsKeys']
export type Service = components['schemas']['Service']
export type ServiceSpec = components['schemas']['AplService']['spec'] & {
  id?: string
  teamId?: string
  name: string
}
export type AplServiceRequest = components['schemas']['AplServiceRequest']
export type AplServiceResponse = components['schemas']['AplServiceResponse']
export type Session = components['schemas']['Session']
export type ObjWizard = components['schemas']['ObjWizard']
export type Settings = components['schemas']['Settings']
export type SettingsInfo = components['schemas']['SettingsInfo']
export type RepoBranches = components['schemas']['RepoBranches']
export type TestRepoConnect = components['schemas']['TestRepoConnect']
export type InternalRepoUrls = components['schemas']['InternalRepoUrls']
export type Team = components['schemas']['Team']
export type AplTeamSettingsRequest = components['schemas']['AplTeamSettingsRequest']
export type AplTeamSettingsResponse = components['schemas']['AplTeamSettingsResponse']
export type TeamSelfService = components['schemas']['Team']['selfService']
export type SessionUser = components['schemas']['SessionUser']
export type UserAuthz = components['schemas']['SessionUser']['authz']
export type ResetPasswordRequest = components['schemas']['ResetPasswordRequest']
export type Workload = components['schemas']['Workload']
export type WorkloadName = components['schemas']['WorkloadName']
export type WorkloadValues = components['schemas']['WorkloadValues']
export type AplWorkloadRequest = components['schemas']['AplWorkloadRequest']
export type AplWorkloadResponse = components['schemas']['AplWorkloadResponse']
export type User = components['schemas']['User']
export type KeycloakUserImport = components['schemas']['KeycloakUserImport']
export type KeycloakUserImportResult = KeycloakUserImport['results'][number]
export type GiteaUserDeletion = components['schemas']['GiteaUserDeletion']
export type GiteaUserDeletionResult = GiteaUserDeletion['results'][number]
export type HarborUserDeletion = components['schemas']['HarborUserDeletion']
export type HarborUserDeletionResult = HarborUserDeletion['results'][number]
export type CodeRepo = components['schemas']['CodeRepo']
export type AplCodeRepoRequest = components['schemas']['AplCodeRepoRequest']
export type AplCodeRepoResponse = components['schemas']['AplCodeRepoResponse']
export type Build = components['schemas']['Build']
export type AplBuildRequest = components['schemas']['AplBuildRequest']
export type AplBuildResponse = components['schemas']['AplBuildResponse']
export type Policy = components['schemas']['Policy']
export type Policies = components['schemas']['Policies']
export type AplPolicyRequest = components['schemas']['AplPolicyRequest']
export type AplPolicyResponse = components['schemas']['AplPolicyResponse']
export type Cloudtty = components['schemas']['Cloudtty']
export type TeamAuthz = components['schemas']['TeamAuthz']
export type AplCatalog = components['schemas']['AplCatalog']
export type AplCatalogRequest = components['schemas']['AplCatalogRequest']
export type AplCatalogResponse = components['schemas']['AplCatalogResponse']
export type AplCatalogChartResponse = components['schemas']['AplCatalogChartResponse']
// Derived setting models
export type Alerts = Settings['alerts']
export type Cluster = Settings['cluster']
export type Dns = Settings['dns']
export type Ingress = Settings['ingress']
export type Oidc = Settings['oidc']
export type Otomi = Settings['otomi']

export type AplRequestObject =
  | AplBuildRequest
  | AplCodeRepoRequest
  | AplKnowledgeBaseRequest
  | AplAgentRequest
  | AplNetpolRequest
  | AplPolicyRequest
  | SealedSecretManifestRequest
  | AplServiceRequest
  | AplWorkloadRequest
  | AplTeamSettingsRequest
export type AplResponseObject =
  | AplBuildResponse
  | AplCodeRepoResponse
  | AplKnowledgeBaseResponse
  | AplAgentResponse
  | AplNetpolResponse
  | AplPolicyResponse
  | SealedSecretManifestResponse
  | AplServiceResponse
  | AplWorkloadResponse
  | AplTeamSettingsResponse
export const APL_KINDS = [
  'AplApp',
  'AplAlertSet',
  'AplCluster',
  'AplCatalog',
  'AplCatalogChart',
  'AplDatabase',
  'AplDns',
  'AplIngress',
  'AplObjectStorage',
  'AplIdentityProvider',
  'AplCapabilitySet',
  'AplBackupCollection',
  'AplPlatformSettingSet',
  'AkamaiKnowledgeBase',
  'AkamaiAgent',
  'AplNamespaceSealedSecret',
  'AplTeamCodeRepo',
  'AplTeamBuild',
  'AplTeamPolicy',
  'AplTeamSettingSet',
  'AplTeamNetworkControl',
  'SealedSecret',
  'AplTeamService',
  'AplTeamWorkload',
  'AplTeamWorkloadValues',
  'AplTeamTool',
  'AplVersion',
] as const
export type AplKind = (typeof APL_KINDS)[number]
export type V1ApiObject = Build | CodeRepo | Netpol | SealedSecret | Service | Workload

// AplObject: The disk storage format with optional labels and status
export type AplObject = {
  kind: AplKind
  metadata: {
    name: string
    labels?: Record<string, string>
  }
  spec: Record<string, any>
  status?: Record<string, any>
}

export type AplTeamObject = {
  kind: AplKind
  metadata: {
    name: string
    labels: {
      'apl.io/teamId': string
    }
  }
  spec: Record<string, any>
  status?: Record<string, any>
}

export type AplPlatformObject = {
  kind: AplKind
  metadata: {
    name: string
  }
  spec: Record<string, any>
}

export type AplRecord = {
  filePath: string
  content: AplObject
}

export type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

export interface OpenApiRequest extends Request {
  // Support both express-openapi and express-openapi-validator
  operationDoc?: {
    responses: { '200'?: { content: { 'application/json': { schema: { $ref: string } } } } }
    security: any[]
    operationId: string
    'x-aclSchema'?: string
  }
  apiDoc?: OpenAPIDoc
  // express-openapi-validator uses req.openapi
  openapi?: {
    schema: {
      responses?: { '200'?: { content: { 'application/json': { schema: { $ref: string } } } } }
      security?: any[]
      operationId?: string
      'x-aclSchema'?: string
      // Resolved OpenAPI parameter definitions for this operation (path/query/etc.)
      parameters?: Array<{ name: string; in: string }>
      // Resolved OpenAPI requestBody schema for this operation, if any
      requestBody?: { content?: { 'application/json'?: { schema?: { properties?: Record<string, unknown> } } } }
    }
    // Path parameters parsed from the URL (e.g., {teamId} -> pathParams.teamId)
    pathParams?: Record<string, any>
    // The Express route pattern (e.g., /v1/teams/:teamId/coderepos)
    expressRoute?: string
    // The OpenAPI route pattern (e.g., /v1/teams/{teamId}/coderepos)
    openApiRoute?: string
  }
  session: Session
  user?: SessionUser
}

type HttpMethodType = 'delete' | 'read' | 'create' | 'update'

export interface OpenAPIDoc {
  components: {
    schemas: {
      [schemaName: string]: Schema
    }
  }
  paths?: {
    [path: string]: {
      [key in HttpMethodType]: {
        'x-aclSchema'?: [string]
        security?: [string]
      }
    }
  }
  security?: string[]
}

export interface OtomiSpec {
  components: components
  paths: paths
  operations: operations
}

export type SchemaType = 'object' | 'array'

export interface PermissionSchema {
  properties: {
    [propertyName: string]: {
      items: {
        enum: Array<string>
      }
    }
  }
}

export interface Schema extends JSONSchema4 {
  'x-acl'?: Acl
  nullable?: boolean
}

export interface Acl {
  [roleName: string]: AclAction[]
}

export type AclAction =
  'create' | 'create-any' | 'delete' | 'delete-any' | 'read' | 'read-any' | 'update' | 'update-any'

export enum SessionRole {
  PlatformAdmin = 'platformAdmin',
  TeamAdmin = 'teamAdmin',
  TeamMember = 'teamMember',
}

export interface JWT {
  email: string
  groups: string[]
  roles?: string[]
  sub: string
  authTime?: number
}

export interface OpenApiRequestExt extends OpenApiRequest, Session {
  user: SessionUser
  // Flag that indicates if experess-openapi middleware take up further authorization action
  isSecurityHandler?: boolean
  otomi: OtomiStack
}

export interface Core {
  k8s: Record<string, Record<string, any>[]>
  adminApps: Record<string, any>[]
  alerts: Alerts
  apps: Record<string, any>[]
  appsInfo: Record<string, any>[]
  cluster: Cluster
  dns: Dns
  oidc: Oidc
  otomi: Otomi
  teamApps: Record<string, any>[]
  teamConfig: Record<string, any>
  version: number
}

export interface GitConfig {
  repoUrl: string
  branch: string
  email: string
  username?: string
  password: string
}

export function toTeamObject(teamId: string, request: AplRequestObject): AplTeamObject {
  return {
    kind: request.kind,
    metadata: {
      name: request.metadata.name,
      labels: {
        'apl.io/teamId': teamId,
      },
    },
    spec: request.spec,
    status: {},
  }
}

export function buildTeamObject(existing: AplResponseObject, updatedSpec: Record<string, any>): AplTeamObject {
  return {
    kind: existing.kind,
    metadata: {
      name: existing.metadata.name,
      labels: existing.metadata.labels as { 'apl.io/teamId': string },
    },
    spec: updatedSpec,
    status: existing.status || {},
  }
}

export function buildPlatformObject(kind: AplKind, name: string, spec: Record<string, any>): AplPlatformObject {
  return {
    kind,
    metadata: { name },
    spec,
  }
}

export function toPlatformObject(kind: AplKind, name: string, spec: Record<string, any>): AplObject {
  return {
    kind,
    metadata: { name },
    spec,
    status: {},
  }
}
