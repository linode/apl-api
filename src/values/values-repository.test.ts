import { ApiLockedError, GitConflictError } from 'src/error'
import { FileStore } from 'src/fileStore/file-store'
import { Git } from 'src/git'
import type { AplTeamObject, GitConfig } from 'src/otomi-models'
import type { Root } from './root'
import { ValuesRepository } from './values-repository'
import { Worktree } from './worktree'

const netpolPath = 'env/teams/demo/netpols/web.yaml'
const netpol: AplTeamObject = {
  kind: 'AplTeamNetworkControl',
  metadata: { name: 'web', labels: { 'apl.io/teamId': 'demo' } },
  spec: { ruleType: { type: 'ingress' } },
  status: {},
}

/** Records writes like Worktree does; git behaviour itself is covered by git.test.ts and the stress test. */
function fakeWorktree(save: jest.Mock) {
  const changes = new Map<string, AplTeamObject | string | undefined>()
  return {
    git: { path: '/tmp/otomi/values/worktree', save, getCommitSha: async () => 'base' },
    changes,
    write: async (resource: AplTeamObject) => void changes.set(netpolPath, resource),
    delete: async () => void changes.set(netpolPath, undefined),
    writeText: async (filePath: string, text: string) => void changes.set(filePath, text),
  }
}

describe('ValuesRepository.commitAndPush', () => {
  let root: Root
  let removeWorktree: jest.Mock
  let save: jest.Mock
  let values: ValuesRepository

  beforeEach(() => {
    removeWorktree = jest.fn().mockResolvedValue(undefined)
    save = jest.fn().mockResolvedValue(true)
    root = {
      git: { removeWorktree, commitSha: 'base' } as unknown as Git,
      fileStore: new FileStore(),
      locked: false,
      requestSync: jest.fn().mockResolvedValue(undefined),
      reloadAfterPublish: jest.fn(),
      gitConfig: {} as GitConfig,
      refreshGitClient: jest.fn(),
      getCore: jest.fn(),
    }
    jest.spyOn(Worktree, 'create').mockResolvedValue(fakeWorktree(save) as unknown as Worktree)
    values = new ValuesRepository(root)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    Git.latestSha = undefined
  })

  it('saves as the editor, updates Root and removes the worktree', async () => {
    const result = await values.commitAndPush('editor@test', async (worktree) => {
      await worktree.write(netpol)
      return netpol
    })

    expect(result).toBe(netpol)
    expect(save).toHaveBeenCalledWith('editor@test')
    expect(root.fileStore.get(netpolPath)).toEqual(netpol)
    expect(root.reloadAfterPublish).toHaveBeenCalled()
    expect(removeWorktree).toHaveBeenCalledWith('/tmp/otomi/values/worktree')
  })

  it('removes a deleted file from Root', async () => {
    root.fileStore.set(netpolPath, netpol)

    await values.commitAndPush('editor@test', (worktree) => worktree.delete('AplTeamNetworkControl', 'demo', 'web'))

    expect(root.fileStore.get(netpolPath)).toBeUndefined()
  })

  it('puts a written text file in Root', async () => {
    const valuesPath = 'env/teams/demo/workloadValues/web.yaml'

    await values.commitAndPush('editor@test', async (worktree) => worktree.writeText(valuesPath, 'replicas: 2'))

    expect(root.fileStore.get(valuesPath)).toBe('replicas: 2')
  })

  it('keeps an empty text file in Root', async () => {
    const valuesPath = 'env/teams/demo/workloadValues/web.yaml'
    root.fileStore.set(valuesPath, 'replicas: 2' as never)

    await values.commitAndPush('editor@test', async (worktree) => worktree.writeText(valuesPath, ''))

    expect(root.fileStore.get(valuesPath)).toBe('')
  })

  it('leaves Root alone when there was nothing to commit', async () => {
    save.mockResolvedValue(false)

    await values.commitAndPush('editor@test', (worktree) => worktree.write(netpol))

    expect(root.fileStore.get(netpolPath)).toBeUndefined()
    expect(root.reloadAfterPublish).not.toHaveBeenCalled()
  })

  it('saves nothing and leaves Root alone when the callback throws', async () => {
    await expect(
      values.commitAndPush('editor@test', async () => {
        throw new Error('invalid')
      }),
    ).rejects.toThrow('invalid')

    expect(save).not.toHaveBeenCalled()
    expect(root.reloadAfterPublish).not.toHaveBeenCalled()
    expect(removeWorktree).toHaveBeenCalled()
  })

  it('syncs Root on a conflict and leaves Root alone', async () => {
    save.mockRejectedValue(new GitConflictError('conflict'))

    await expect(values.commitAndPush('editor@test', (worktree) => worktree.write(netpol))).rejects.toThrow(
      GitConflictError,
    )

    expect(root.requestSync).toHaveBeenCalled()
    expect(root.fileStore.get(netpolPath)).toBeUndefined()
    expect(removeWorktree).toHaveBeenCalled()
  })

  it('rejects when nothing was committed but Root saw a newer commit than the worktree', async () => {
    save.mockResolvedValue(false)
    Git.latestSha = 'newer'

    await expect(values.commitAndPush('editor@test', (worktree) => worktree.write(netpol))).rejects.toThrow(
      GitConflictError,
    )
    expect(removeWorktree).toHaveBeenCalled()
  })

  it('rejects without saving when the API is locked', async () => {
    root = { ...root, locked: true }
    values = new ValuesRepository(root)

    await expect(values.commitAndPush('editor@test', (worktree) => worktree.write(netpol))).rejects.toThrow(
      ApiLockedError,
    )
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps the result when removing the worktree fails', async () => {
    removeWorktree.mockRejectedValue(new Error('rm failed'))

    await expect(values.commitAndPush('editor@test', async () => 'done')).resolves.toBe('done')
  })
})
