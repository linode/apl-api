import { FileStore } from 'src/fileStore/file-store'
import { buildPlatformObject, SessionUser } from 'src/otomi-models'
import { fakeValues } from './fake-values'
import { Session } from './session'

jest.mock('@linode/api-v4', () => ({ getRegions: jest.fn().mockResolvedValue({ data: [], pages: 1 }) }))
jest.mock('src/utils/sealedSecretUtils', () => ({ getSealedSecretsPEM: jest.fn().mockResolvedValue('') }))
jest.mock('src/utils', () => ({ ...jest.requireActual('src/utils'), getValuesSchema: jest.fn().mockResolvedValue({}) }))

// Dex's `sub` claim is base64(protobuf) of { user_id, conn_id }.
const localSub = 'CgxzZXNzaW9uLXVzZXISBWxvY2Fs'
const externalSub = 'CgxzZXNzaW9uLXVzZXISDGV4dGVybmFsLWlkcA'
const user = { email: 'user@example.com', sub: localSub } as SessionUser

describe('Session', () => {
  let fileStore: FileStore
  let session: Session

  beforeEach(() => {
    fileStore = new FileStore()
    const { values } = fakeValues(fileStore, { commitSha: 'abc123' })
    session = new Session(values)
  })

  it.each([
    ['a local user', { email: 'user@example.com', sub: localSub }, true],
    ['a user from an external IdP', { email: 'user@example.com', sub: externalSub }, false],
    ['the default platform admin', { email: 'platform-admin@dev.linode-apl.net', sub: localSub }, false],
  ])('sets canResetPassword for %s', async (_case, sessionUser, expected) => {
    expect((await session.get(sessionUser as SessionUser)).canResetPassword).toBe(expected)
  })

  it('reports the core version from the otomi setting and the commit Root serves', async () => {
    fileStore.setPlatformResource(buildPlatformObject('AplCapabilitySet', 'otomi', { version: '1.2.3' }))

    const { versions } = await session.get(user)

    expect(versions).toMatchObject({ core: '1.2.3', values: 'abc123' })
    expect(Object.keys(versions!).sort()).toEqual(['api', 'console', 'core', 'values'])
  })

  it('falls back to the configured core version when the otomi setting has none', async () => {
    const { versions } = await session.get(user)

    expect(versions?.core).toBeDefined()
  })

  it('shows the object storage wizard until it is dismissed', async () => {
    expect((await session.get(user)).objectStorage?.showWizard).toBe(true)

    fileStore.setPlatformResource(buildPlatformObject('AplObjectStorage', 'obj', { showWizard: false }))
    expect((await session.get(user)).objectStorage?.showWizard).toBe(false)
  })
})
