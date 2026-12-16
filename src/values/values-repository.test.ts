import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { simpleGit } from 'simple-git'
import type { Git } from 'src/git'
import type { AplTeamObject } from 'src/otomi-models'
import type { Root } from './root'
import type { ValuesRepository } from './values-repository'

const base = join(tmpdir(), `apl-values-repository-${process.pid}`)
const remotePath = join(base, 'remote.git')
const rootPath = join(base, 'root')
const branch = 'main'
// Git.isRootClone() compares against GIT_LOCAL_PATH, read when src/git is first loaded
process.env.GIT_LOCAL_PATH = rootPath
// The uuid stub repeats ids across test files, and worktrees share GIT_WORKTREES_PATH with them
jest.mock('uuid', () => ({ v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID() }))

const netpolPath = 'env/teams/demo/netpols/web.yaml'
const netpol: AplTeamObject = {
  kind: 'AplTeamNetworkControl',
  metadata: { name: 'web', labels: { 'apl.io/teamId': 'demo' } },
  spec: { ruleType: { type: 'egress' } },
}

async function remoteFile(file: string): Promise<string | undefined> {
  return simpleGit(remotePath)
    .show([`${branch}:${file}`])
    .catch(() => undefined)
}

describe('ValuesRepository.commitAndPush', () => {
  let root: Git
  let rootStack: Root
  let values: ValuesRepository
  let GitConflictError: typeof import('src/error').GitConflictError

  beforeAll(async () => {
    rmSync(base, { recursive: true, force: true })
    mkdirSync(base, { recursive: true })
    await simpleGit().raw(['init', '--bare', '-b', branch, remotePath])
    const seedPath = join(base, 'seed')
    await simpleGit().clone(remotePath, seedPath)
    const seed = simpleGit(seedPath)
    await seed.addConfig('user.name', 'seed').addConfig('user.email', 'seed@test')
    mkdirSync(join(seedPath, 'env/settings'), { recursive: true })
    writeFileSync(join(seedPath, 'env/settings/cluster.yaml'), 'name: test\n')
    await seed.checkoutLocalBranch(branch)
    await seed.add('.').commit('seed').push('origin', branch)

    const { default: getRepo } = await import('src/git')
    root = await getRepo(rootPath, { repoUrl: `file://${remotePath}`, branch, email: 'api@test' } as any)
    ;({ GitConflictError } = await import('src/error'))
    const { FileStore } = await import('src/fileStore/file-store')
    rootStack = {
      git: root,
      fileStore: new FileStore(),
      requestSync: jest.fn().mockResolvedValue(undefined),
      reloadAfterPublish: jest.fn(),
    }
    const { ValuesRepository: Repository } = await import('./values-repository')
    values = new Repository(rootStack)
  })

  afterAll(() => rmSync(base, { recursive: true, force: true }))

  /** Worktrees git still has registered, apart from Root itself. */
  const worktreesLeft = async () =>
    (await simpleGit(rootPath).raw(['worktree', 'list', '--porcelain']))
      .split('\n')
      .filter((line) => line.startsWith('worktree ') && line !== `worktree ${realpathSync(rootPath)}`)

  it('pushes what the callback wrote, updates Root and removes the worktree', async () => {
    await values.commitAndPush('editor@test', (worktree) => worktree.write(netpol))

    expect(await remoteFile(netpolPath)).toContain('egress')
    expect(rootStack.fileStore.get(netpolPath)).toEqual(netpol)
    expect(await worktreesLeft()).toEqual([])
  })

  it('pushes nothing and leaves Root alone when the callback throws', async () => {
    const other = { ...netpol, metadata: { ...netpol.metadata, name: 'other' } }

    await expect(
      values.commitAndPush('editor@test', async (worktree) => {
        await worktree.write(other)
        throw new Error('validation failed')
      }),
    ).rejects.toThrow('validation failed')

    expect(await remoteFile('env/teams/demo/netpols/other.yaml')).toBeUndefined()
    expect(rootStack.fileStore.get('env/teams/demo/netpols/other.yaml')).toBeUndefined()
    expect(await worktreesLeft()).toEqual([])
  })

  it('syncs Root on a conflict and leaves Root alone', async () => {
    const externalPath = join(base, 'external')
    rmSync(externalPath, { recursive: true, force: true })
    await simpleGit().clone(remotePath, externalPath)
    const external = simpleGit(externalPath)
    await external.addConfig('user.name', 'operator').addConfig('user.email', 'operator@test')
    writeFileSync(
      join(externalPath, netpolPath),
      'kind: AplTeamNetworkControl\nspec: { ruleType: { type: ingress } }\n',
    )
    await external.add('.').commit('operator').push('origin', branch)
    const changed = { ...netpol, spec: { ruleType: { type: 'ingress', ingress: { mode: 'AllowAll' } } } }

    await expect(values.commitAndPush('editor@test', (worktree) => worktree.write(changed))).rejects.toBeInstanceOf(
      GitConflictError,
    )

    expect(rootStack.requestSync).toHaveBeenCalled()
    expect(rootStack.fileStore.get(netpolPath)).toEqual(netpol)
    expect(await worktreesLeft()).toEqual([])
  })
})
