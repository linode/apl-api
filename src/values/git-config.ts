import { ApiException, CoreV1Api, KubeConfig, V1Secret } from '@kubernetes/client-node'
import Debug from 'debug'
import { pick } from 'lodash'
import { GIT_DEFAULT_CONFIG, GIT_LEGACY_CONFIG } from 'src/constants'
import { GitConfig } from 'src/otomi-models'
import {
  cleanEnv,
  GIT_BRANCH,
  GIT_CONFIG_SECRET_NAME,
  GIT_CONFIG_SECRET_NAMESPACE,
  GIT_EMAIL,
  GIT_PASSWORD,
  GIT_REPO_URL,
  GIT_USER,
} from 'src/validators'

const debug = Debug('otomi:values:git-config')
const env = cleanEnv({
  GIT_BRANCH,
  GIT_CONFIG_SECRET_NAME,
  GIT_CONFIG_SECRET_NAMESPACE,
  GIT_EMAIL,
  GIT_PASSWORD,
  GIT_REPO_URL,
  GIT_USER,
})

let apiClient: CoreV1Api | undefined
function k8s(): CoreV1Api {
  if (!apiClient) {
    const kc = new KubeConfig()
    kc.loadFromDefault()
    apiClient = kc.makeApiClient(CoreV1Api)
  }
  return apiClient
}

async function readClusterGitConfig(): Promise<Partial<GitConfig>> {
  const decodedData = {}
  const defaults: Partial<GitConfig> = {
    password: '',
  }
  try {
    const { data } = await k8s().readNamespacedSecret({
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
export async function readGitConfig(inputConfig?: Partial<GitConfig>): Promise<GitConfig> {
  let gitConfig
  if (process.env.NODE_ENV === 'test' || env.GIT_REPO_URL?.startsWith('file://')) {
    gitConfig = { password: '', ...GIT_DEFAULT_CONFIG, repoUrl: '' }
  } else {
    gitConfig = {
      ...GIT_DEFAULT_CONFIG,
      ...(inputConfig || (await readClusterGitConfig())),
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

/** The config without the password. */
export async function readGitSettings(): Promise<Partial<GitConfig>> {
  return pick(await readGitConfig(), ['repoUrl', 'branch', 'username', 'email'])
}

/** Stores the config in the cluster secret and returns it as readGitConfig completes it. */
export async function storeGitConfig(gitConfig: GitConfig): Promise<GitConfig> {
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
    await k8s().createNamespacedSecret({ namespace, body: secret })
  } catch (error) {
    if (error instanceof ApiException && error.code === 409) {
      await k8s().replaceNamespacedSecret({ namespace, name, body: secret })
    } else {
      throw error
    }
  }
  return readGitConfig(gitConfig)
}
