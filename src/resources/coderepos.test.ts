import { AlreadyExists, ValidationError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { pathExists, unlink } from 'fs-extra'
import { AplCodeRepoRequest, buildPlatformObject } from 'src/otomi-models'
import { extractRepositoryRefs, getAuthenticatedGitClient } from 'src/utils/codeRepoUtils'
import { CodeRepos } from './coderepos'
import { fakeValues } from './fake-values'

jest.mock('src/utils/codeRepoUtils', () => ({
  ...jest.requireActual('src/utils/codeRepoUtils'),
  getAuthenticatedGitClient: jest.fn(),
  extractRepositoryRefs: jest.fn(),
}))
jest.mock('fs-extra', () => ({
  ...jest.requireActual('fs-extra'),
  pathExists: jest.fn().mockResolvedValue(false),
  unlink: jest.fn().mockResolvedValue(undefined),
}))

const user = 'editor@test'

/** CodeRepos over a FileStore with the gitea app and the cluster domain that git access needs. */
function gitAccess(fileStore: FileStore): CodeRepos {
  fileStore.setPlatformResource(buildPlatformObject('AplApp', 'gitea', { enabled: true }))
  fileStore.setPlatformResource(buildPlatformObject('AplCluster', 'cluster', { domainSuffix: 'test.example.com' }))
  const { values } = fakeValues(fileStore)
  return new CodeRepos(values)
}

const repo = (name: string, spec: Partial<AplCodeRepoRequest['spec']>) =>
  ({ kind: 'AplTeamCodeRepo', metadata: { name }, spec }) as AplCodeRepoRequest

describe('CodeRepos', () => {
  let fileStore: FileStore
  let commits: ReturnType<typeof fakeValues>['commits']
  let codeRepos: CodeRepos

  beforeEach(async () => {
    fileStore = new FileStore()
    const fake = fakeValues(fileStore)
    commits = fake.commits
    codeRepos = new CodeRepos(fake.values)
    fileStore.setTeamResource(
      await codeRepos.create(
        user,
        'demo',
        repo('internal', { gitService: 'gitea', repositoryUrl: 'https://gitea.test/a/' }),
      ),
    )
    commits.length = 0
  })

  it.each([
    'https://github.com/github-samples/pets-workshop',
    'https://github.com/github-samples/pets-workshop/',
    'https://github.com/github-samples/pets-workshop.git/',
  ])('normalizes the external url %s', async (repositoryUrl) => {
    const created = await codeRepos.create(user, 'demo', repo('ext', { gitService: 'github', repositoryUrl }))

    expect(created.spec.repositoryUrl).toBe('https://github.com/github-samples/pets-workshop.git')
  })

  it('stores a gitea url without trailing slash and without private or secret', async () => {
    const created = fileStore.getTeamResource('AplTeamCodeRepo', 'demo', 'internal')!

    expect(created.spec).toEqual({ gitService: 'gitea', repositoryUrl: 'https://gitea.test/a' })
  })

  it('keeps the secret of a private repository and drops it of a public one', async () => {
    const spec = { gitService: 'github' as const, repositoryUrl: 'https://github.com/a/b', secret: 'token' }

    const priv = await codeRepos.create(user, 'demo', repo('priv', { ...spec, private: true }))
    const pub = await codeRepos.replace(user, 'demo', 'internal', repo('internal', { ...spec, private: false }))

    expect(priv.spec.secret).toBe('token')
    expect(pub.spec.secret).toBeUndefined()
  })

  it('rejects an ssh url without committing', async () => {
    await expect(
      codeRepos.create(
        user,
        'demo',
        repo('ssh', { gitService: 'github', repositoryUrl: 'ssh://git@github.com/a/b.git' }),
      ),
    ).rejects.toThrow(ValidationError)
    expect(commits).toHaveLength(0)
  })

  it('rejects a url that is already used in the team, in any notation', async () => {
    await expect(
      codeRepos.create(user, 'demo', repo('again', { gitService: 'gitea', repositoryUrl: ' https://gitea.test/a ' })),
    ).rejects.toThrow(new AlreadyExists('Code repository URL already exists'))
    expect(commits).toHaveLength(0)
  })

  it('rejects a taken name', async () => {
    await expect(
      codeRepos.create(user, 'demo', repo('internal', { gitService: 'gitea', repositoryUrl: 'https://gitea.test/b' })),
    ).rejects.toThrow('Code repo name already exists')
  })
})

describe('CodeRepos.branches', () => {
  let fileStore: FileStore
  let codeRepos: CodeRepos

  beforeEach(() => {
    fileStore = new FileStore()
    codeRepos = gitAccess(fileStore)
    fileStore.setTeamResource({
      kind: 'AplTeamCodeRepo',
      metadata: { name: 'code-1', labels: { 'apl.io/teamId': 'demo' } },
      spec: { gitService: 'gitea', repositoryUrl: 'https://gitea.test.com' },
    } as never)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('should return ["HEAD"] when no codeRepoName is provided', async () => {
    const result = await codeRepos.branches('demo', '')
    expect(result).toEqual(['HEAD'])
  })

  it('should return ["HEAD"] when repo has no repositoryUrl', async () => {
    fileStore.setTeamResource({
      kind: 'AplTeamCodeRepo',
      metadata: { name: 'no-url-repo', labels: { 'apl.io/teamId': 'demo' } },
      spec: { gitService: 'gitea' },
    } as never)

    const result = await codeRepos.branches('demo', 'no-url-repo')
    expect(result).toEqual(['HEAD'])
  })

  it('should return branches from extractRepositoryRefs', async () => {
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({ git: mockGitInstance, url: 'https://gitea.test.com' })
    ;(extractRepositoryRefs as jest.Mock).mockResolvedValue(['main', 'develop'])

    const result = await codeRepos.branches('demo', 'code-1')

    expect(getAuthenticatedGitClient).toHaveBeenCalledWith(
      'https://gitea.test.com',
      'demo',
      'test.example.com',
      expect.anything(),
      undefined,
    )
    expect(extractRepositoryRefs).toHaveBeenCalledWith('https://gitea.test.com', mockGitInstance)
    expect(result).toEqual(['main', 'develop'])
  })

  it('should return [] when extractRepositoryRefs throws', async () => {
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({ git: mockGitInstance, url: 'https://gitea.test.com' })
    ;(extractRepositoryRefs as jest.Mock).mockRejectedValue(new Error('Network error'))

    const result = await codeRepos.branches('demo', 'code-1')
    expect(result).toEqual([])
  })

  it('should return [] when getAuthenticatedGitClient throws', async () => {
    ;(getAuthenticatedGitClient as jest.Mock).mockRejectedValue(new Error('Auth failed'))

    const result = await codeRepos.branches('demo', 'code-1')
    expect(result).toEqual([])
  })

  it('should clean up the SSH key file after fetching branches', async () => {
    const keyPath = '/tmp/otomi/sshKey-test'
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
      keyPath,
    })
    ;(extractRepositoryRefs as jest.Mock).mockResolvedValue(['main'])
    ;(pathExists as jest.Mock).mockResolvedValue(true)

    await codeRepos.branches('demo', 'code-1')

    expect(pathExists).toHaveBeenCalledWith(keyPath)
    expect(unlink).toHaveBeenCalledWith(keyPath)
  })

  it('should clean up the SSH key file if an error is thrown while fetching branches', async () => {
    const keyPath = '/tmp/otomi/sshKey-test'
    const mockGitInstance = { listRemote: jest.fn() }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
      keyPath,
    })
    ;(extractRepositoryRefs as jest.Mock).mockRejectedValue(new Error('test error'))
    ;(pathExists as jest.Mock).mockResolvedValue(true)

    await codeRepos.branches('demo', 'code-1')

    expect(pathExists).toHaveBeenCalledWith(keyPath)
    expect(unlink).toHaveBeenCalledWith(keyPath)
  })
})

describe('CodeRepos.testConnection', () => {
  let codeRepos: CodeRepos

  beforeEach(() => {
    codeRepos = gitAccess(new FileStore())
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('should return { status: "success" } when git.listRemote succeeds', async () => {
    const mockGitInstance = { listRemote: jest.fn().mockResolvedValue('') }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
    })

    const result = await codeRepos.testConnection('demo', 'https://gitea.test.com', 'my-secret')

    expect(result).toEqual({ status: 'success' })
    expect(mockGitInstance.listRemote).toHaveBeenCalledWith(['https://gitea.test.com'])
  })

  it('should return { status: "failed" } when git.listRemote throws', async () => {
    const mockGitInstance = { listRemote: jest.fn().mockRejectedValue(new Error('Connection refused')) }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
    })

    const result = await codeRepos.testConnection('demo', 'https://gitea.test.com', 'my-secret')

    expect(result).toEqual({
      status: 'failed',
      message:
        'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.',
    })
  })

  it('should return { status: "failed" } when getAuthenticatedGitClient throws', async () => {
    ;(getAuthenticatedGitClient as jest.Mock).mockRejectedValue(new Error('Invalid credentials'))

    const result = await codeRepos.testConnection('demo', 'https://gitea.test.com', 'my-secret')

    expect(result).toEqual({
      status: 'failed',
      message:
        'Unable to connect to the repository. Check the URL and credentials; redirects are not followed, so use the final repository URL.',
    })
  })

  it('should clean up the SSH key file after testing connection', async () => {
    const keyPath = '/tmp/otomi/sshKey-test'
    const mockGitInstance = { listRemote: jest.fn().mockResolvedValue('') }
    ;(getAuthenticatedGitClient as jest.Mock).mockResolvedValue({
      git: mockGitInstance,
      url: 'https://gitea.test.com',
      keyPath,
    })
    ;(pathExists as jest.Mock).mockResolvedValue(true)

    await codeRepos.testConnection('demo', 'https://gitea.test.com', 'my-secret')

    expect(pathExists).toHaveBeenCalledWith(keyPath)
    expect(unlink).toHaveBeenCalledWith(keyPath)
  })
})
