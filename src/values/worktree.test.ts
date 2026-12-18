import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getWorktreeRepo, Git } from 'src/git'
import { Worktree } from './worktree'

jest.mock('src/git', () => ({ getWorktreeRepo: jest.fn() }))

describe('Worktree.deleteDir', () => {
  let path: string

  beforeEach(async () => {
    path = await mkdtemp(join(tmpdir(), 'worktree-'))
    await mkdir(join(path, 'env/teams/blue/netpols'), { recursive: true })
    await writeFile(join(path, 'env/teams/blue/settings.yaml'), '')
    await writeFile(join(path, 'env/teams/blue/netpols/web.yaml'), '')
    const removeDir = (dir: string) => rm(join(path, dir), { recursive: true })
    ;(getWorktreeRepo as jest.Mock).mockResolvedValue({ path, removeDir } as unknown as Git)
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
