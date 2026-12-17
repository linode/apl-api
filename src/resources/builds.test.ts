import { ForbiddenError } from 'src/error'
import { AplBuildRequest } from 'src/otomi-models'
import { buildRules } from './builds'

const build = (spec: Partial<AplBuildRequest['spec']>) =>
  ({
    kind: 'AplTeamBuild',
    metadata: { name: 'app' },
    spec: { imageName: 'app', tag: 'v1', ...spec },
  }) as AplBuildRequest

describe('buildRules', () => {
  const enabled = buildRules(() => true)

  it.each(['tekton', 'harbor'])('rejects a create when %s is disabled', (disabledApp) => {
    const rules = buildRules((name) => name !== disabledApp)

    expect(() => rules.checkNew!(build({}), 'demo')).toThrow(ForbiddenError)
  })

  it('rejects a short secret name', () => {
    expect(() => enabled.checkNew!(build({ secretName: 'a' }), 'demo')).toThrow(
      'Secret name must be at least 2 characters long',
    )
  })

  it('rejects an image name and tag longer than 128 characters together', () => {
    expect(() => enabled.checkNew!(build({ imageName: 'a'.repeat(125), tag: 'v12' }), 'demo')).toThrow(
      expect.objectContaining({ code: 400, publicMessage: expect.stringContaining('must not exceed 128 characters') }),
    )
    expect(() => enabled.checkNew!(build({ imageName: 'a'.repeat(124), tag: 'v12' }), 'demo')).not.toThrow()
  })
})
