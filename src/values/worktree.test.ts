import { getWorktreeRepo } from 'src/git'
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
    jest.mocked(getWorktreeRepo).mockResolvedValue({ writeFile, removeFile } as any)
    worktree = await Worktree.create({} as any)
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
