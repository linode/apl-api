import { mkdir, mkdtemp, rm, writeFile as writeFileOnDisk } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getWorktreeRepo, Git } from 'src/git'
import type { AplTeamObject } from 'src/otomi-models'
import { Worktree } from './worktree'

jest.mock('src/git', () => ({ getWorktreeRepo: jest.fn() }))

const netpolPath = 'env/teams/demo/netpols/web.yaml'
const netpol: AplTeamObject = {
  kind: 'AplTeamNetworkControl',
  metadata: { name: 'web', labels: { 'apl.io/teamId': 'demo' } },
  spec: { ruleType: { type: 'ingress' } },
  status: {},
}

describe('Worktree', () => {
  let writeFile: jest.Mock
  let removeFile: jest.Mock
  let worktree: Worktree

  beforeEach(async () => {
    writeFile = jest.fn().mockResolvedValue(undefined)
    removeFile = jest.fn().mockResolvedValue(undefined)
    jest.mocked(getWorktreeRepo).mockResolvedValue({ writeFile, removeFile } as unknown as Git)
    worktree = await Worktree.create({} as Git)
  })

  it('writes the resource to the path Root uses and records the change', async () => {
    await worktree.write(netpol)

    expect(writeFile).toHaveBeenCalledWith(netpolPath, netpol)
    expect(worktree.changes).toEqual(new Map([[netpolPath, netpol]]))
  })

  it('removes the file and records the deletion', async () => {
    await worktree.delete('AplTeamNetworkControl', 'demo', 'web')

    expect(removeFile).toHaveBeenCalledWith(netpolPath)
    expect(worktree.changes).toEqual(new Map([[netpolPath, undefined]]))
  })

  it('records nothing when the write fails', async () => {
    writeFile.mockRejectedValue(new Error('disk full'))

    await expect(worktree.write(netpol)).rejects.toThrow('disk full')
    expect(worktree.changes.size).toBe(0)
  })

  it('records nothing when the delete fails', async () => {
    removeFile.mockRejectedValue(new Error('disk full'))

    await expect(worktree.delete('AplTeamNetworkControl', 'demo', 'web')).rejects.toThrow('disk full')
    expect(worktree.changes.size).toBe(0)
  })
})

describe('Worktree.deleteDir', () => {
  let path: string

  beforeEach(async () => {
    path = await mkdtemp(join(tmpdir(), 'worktree-'))
    await mkdir(join(path, 'env/teams/blue/netpols'), { recursive: true })
    await writeFileOnDisk(join(path, 'env/teams/blue/settings.yaml'), '')
    await writeFileOnDisk(join(path, 'env/teams/blue/netpols/web.yaml'), '')
    const removeDir = (dir: string) => rm(join(path, dir), { recursive: true })
    jest.mocked(getWorktreeRepo).mockResolvedValue({ path, removeDir } as unknown as Git)
  })

  afterEach(() => rm(path, { recursive: true, force: true }))

  it('records every file in the folder as deleted', async () => {
    const worktree = await Worktree.create({} as Git)

    await worktree.deleteDir('env/teams/blue')

    expect(new Map(worktree.changes)).toEqual(
      new Map([
        ['env/teams/blue/settings.yaml', undefined],
        ['env/teams/blue/netpols/web.yaml', undefined],
      ]),
    )
  })
})
