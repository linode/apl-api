import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { getSanitizedErrorMessage, safeReadTextFile, sanitizeGitPassword } from 'src/utils'

describe('Utils', () => {
  describe('sanitizeGitPassword should remove git credentials', () => {
    const authUrl1 = 'http://.my-password%20n@example.com/'
    const authUrl2 = 'https://admin-user:.my-password%20n@example.com/'
    test('from strings', () => {
      expect(sanitizeGitPassword('test string')).toEqual('test string')
      expect(sanitizeGitPassword(`test string ${authUrl1} here`)).toBe('test string http://***@example.com/ here')
      expect(sanitizeGitPassword(`test string ${authUrl2} here`)).toBe('test string https://***@example.com/ here')
    })
    test('from objects', () => {
      expect(sanitizeGitPassword(JSON.stringify({ test: 'some string' }))).toEqual('{"test":"some string"}')
      expect(sanitizeGitPassword(JSON.stringify({ test: `some string ${authUrl1}` }))).toEqual(
        '{"test":"some string http://***@example.com/"}',
      )
      expect(sanitizeGitPassword(JSON.stringify({ test: `some string ${authUrl2}` }))).toEqual(
        '{"test":"some string https://***@example.com/"}',
      )
    })
    test('return empty string on empty or undefined input', () => {
      expect(sanitizeGitPassword('')).toEqual('')
      expect(sanitizeGitPassword(undefined)).toEqual('')
    })
    test('extract message from exception', () => {
      expect(getSanitizedErrorMessage(new Error('test error'))).toEqual('test error')
      expect(getSanitizedErrorMessage(new Error(`test error ${authUrl1}`))).toEqual(
        'test error http://***@example.com/',
      )
      expect(getSanitizedErrorMessage(new Error(`test error ${authUrl2}`))).toEqual(
        'test error https://***@example.com/',
      )
    })
  })

  describe('safeReadTextFile', () => {
    let tmpRoot: string
    let baseDir: string
    let outsideDir: string

    beforeEach(() => {
      tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'safe-read-'))
      baseDir = path.join(tmpRoot, 'repo')
      outsideDir = path.join(tmpRoot, 'outside')

      mkdirSync(baseDir, { recursive: true })
      mkdirSync(outsideDir, { recursive: true })
    })

    afterEach(() => {
      rmSync(tmpRoot, { recursive: true, force: true })
    })

    test('reads a regular file inside baseDir', async () => {
      const filePath = path.join(baseDir, 'README.md')
      writeFileSync(filePath, 'hello', 'utf-8')

      await expect(safeReadTextFile(baseDir, filePath)).resolves.toBe('hello')
    })

    test('rejects symlink explicitly', async () => {
      const outsideTarget = path.join(outsideDir, 'secret.txt')
      writeFileSync(outsideTarget, 'nope', 'utf-8')

      const linkPath = path.join(baseDir, 'README.md')
      symlinkSync(outsideTarget, linkPath)

      await expect(safeReadTextFile(baseDir, linkPath)).rejects.toThrow(`Refusing to read symlink: ${linkPath}`)
    })

    test('rejects paths that resolve outside baseDir', async () => {
      const outsideFile = path.join(outsideDir, 'config.yaml')
      writeFileSync(outsideFile, 'topsecret', 'utf-8')

      await expect(safeReadTextFile(baseDir, outsideFile)).rejects.toThrow(/Refusing to read outside repo:/)
    })

    test('rejects symlink even if it points inside baseDir', async () => {
      const realFile = path.join(baseDir, 'real.txt')
      writeFileSync(realFile, 'inside', 'utf-8')

      const linkPath = path.join(baseDir, 'link.txt')
      symlinkSync(realFile, linkPath)

      await expect(safeReadTextFile(baseDir, linkPath)).rejects.toThrow(`Refusing to read symlink: ${linkPath}`)
    })
  })
})
