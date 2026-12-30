import { AlreadyExists, ValidationError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { AplCodeRepoRequest } from 'src/otomi-models'
import { CodeRepos } from './coderepos'
import { fakeValues } from './fake-values'

const user = 'editor@test'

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
