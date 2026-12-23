import { Git } from 'src/git'
import { Root } from './root'

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
})

describe('Work with values', () => {
  let root: Root
  beforeEach(async () => {
    root = new Root()

    await root.init()
    root.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
  })

  test('can load from configuration to database and back', async () => {
    await expect(root.loadValues()).resolves.not.toThrow()
  })
})

describe('Root locked state', () => {
  it('starts unlocked', () => {
    expect(new Root().locked).toBe(false)
  })
})

describe('reloadAfterPublish', () => {
  let root: Root
  beforeEach(() => {
    root = new Root()
    root.fileStore.commitSha = 'loaded'
  })

  test('makes the next sync reload, because the in-memory update can differ from git', () => {
    root.reloadAfterPublish()
    expect(root.fileStore.commitSha).toBeUndefined()
    expect((root as any).syncAgain).toBe(false)
  })

  test('makes a running sync run once more, because loadValues() can drop the published write', () => {
    ;(root as any).syncing = true
    root.reloadAfterPublish()
    expect((root as any).syncAgain).toBe(true)
  })
})

describe('requestSync', () => {
  test('reloads the FileStore when an earlier load failed after the checkout was already updated', async () => {
    const root = new Root()
    root.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
    root.git.commitSha = 'remote'
    jest.spyOn(root.git, 'isRootClone').mockReturnValue(true)
    root.fileStore.commitSha = 'old'
    jest.spyOn(require('src/git/connect'), 'default').mockResolvedValue('remote')
    const pull = jest.spyOn(root.git, 'pull')
    const loadValues = jest.spyOn(root, 'loadValues').mockResolvedValue(undefined)

    await root.requestSync()

    expect(pull).not.toHaveBeenCalled()
    expect(loadValues).toHaveBeenCalled()
  })

  describe('one sync at a time', () => {
    let root: Root
    let syncWithGit: jest.SpyInstance
    beforeEach(() => {
      root = new Root()
      root.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
      jest.spyOn(root.git, 'isRootClone').mockReturnValue(true)
      syncWithGit = jest.spyOn(root as any, 'syncWithGit')
    })

    test('runs one more pass for all requests during a sync', async () => {
      let finishFirst!: () => void
      syncWithGit.mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)))
      syncWithGit.mockResolvedValue(undefined)
      const first = root.requestSync()
      await root.requestSync()
      await root.requestSync()
      expect(syncWithGit).toHaveBeenCalledTimes(1)
      finishFirst()
      await first
      expect(syncWithGit).toHaveBeenCalledTimes(2)
    })

    test('runs again after a failed sync', async () => {
      syncWithGit.mockRejectedValueOnce(new Error('fetch failed'))
      syncWithGit.mockResolvedValue(undefined)
      await expect(root.requestSync()).rejects.toThrow('fetch failed')
      await root.requestSync()
      expect(syncWithGit).toHaveBeenCalledTimes(2)
    })

    test('only runs on Root', async () => {
      jest.spyOn(root.git, 'isRootClone').mockReturnValue(false)
      await expect(root.requestSync()).rejects.toThrow('Only Root syncs')
    })
  })
})
