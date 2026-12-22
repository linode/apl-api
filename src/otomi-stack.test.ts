import OtomiStack from 'src/otomi-stack'
import { loadSpec } from './app'
import { Git } from './git'

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})

  await loadSpec()
})

describe('Work with values', () => {
  let otomiStack: OtomiStack
  beforeEach(async () => {
    otomiStack = new OtomiStack()

    await otomiStack.init()
    otomiStack.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
  })

  test('can load from configuration to database and back', async () => {
    await expect(otomiStack.loadValues()).resolves.not.toThrow()
  })
})

describe('OtomiStack locked state', () => {
  let stack: OtomiStack

  beforeEach(() => {
    stack = new OtomiStack()
  })

  it('starts with locked = false', () => {
    expect(stack.locked).toBe(false)
  })

  it('getApiStatus returns { locked: false } initially', () => {
    expect(stack.getApiStatus()).toEqual({ locked: false })
  })

  it('setLocked(true) makes getApiStatus return { locked: true }', () => {
    stack.setLocked(true)
    expect(stack.getApiStatus()).toEqual({ locked: true })
  })

  it('setLocked(false) resets locked', () => {
    stack.setLocked(true)
    stack.setLocked(false)
    expect(stack.getApiStatus()).toEqual({ locked: false })
  })
})

describe('reloadAfterPublish', () => {
  let root: OtomiStack
  beforeEach(() => {
    root = new OtomiStack()
    const { FileStore } = require('./fileStore/file-store')
    root.fileStore = new FileStore()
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
    const root = new OtomiStack()
    root.git = new Git('./test', undefined, 'someuser', 'some@ema.il', '', 'main')
    root.git.commitSha = 'remote'
    jest.spyOn(root.git, 'isRootClone').mockReturnValue(true)
    const { FileStore } = require('./fileStore/file-store')
    root.fileStore = new FileStore()
    root.fileStore.commitSha = 'old'
    jest.spyOn(require('src/git/connect'), 'default').mockResolvedValue('remote')
    const pull = jest.spyOn(root.git, 'pull')
    const loadValues = jest.spyOn(root, 'loadValues').mockResolvedValue(undefined)

    await root.requestSync()

    expect(pull).not.toHaveBeenCalled()
    expect(loadValues).toHaveBeenCalled()
  })

  describe('one sync at a time', () => {
    let root: OtomiStack
    let syncWithGit: jest.SpyInstance
    beforeEach(() => {
      root = new OtomiStack()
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
