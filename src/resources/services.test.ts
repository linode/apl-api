import { AplServiceRequest } from 'src/otomi-models'
import { serviceRules } from './services'

const service = (name: string, tlsSecretName?: string) =>
  ({ kind: 'AplTeamService', metadata: { name }, spec: { cname: { tlsSecretName } } }) as AplServiceRequest

describe('serviceRules', () => {
  it.each(['grafana', ' Grafana '])('rejects the reserved name %p on create', (name) => {
    expect(() => serviceRules.checkNew!(service(name), 'demo')).toThrow('Service name is reserved')
  })

  it('rejects a short service name or secret name on create', () => {
    expect(() => serviceRules.checkNew!(service('a'), 'demo')).toThrow(
      'Service name must be at least 2 characters long',
    )
    expect(() => serviceRules.checkNew!(service('web', 'a'), 'demo')).toThrow(
      'Secret name must be at least 2 characters long',
    )
  })

  it('accepts a valid service on create', () => {
    expect(() => serviceRules.checkNew!(service('web', 'web-tls'), 'demo')).not.toThrow()
  })

  it('rejects editing a service with a reserved name', () => {
    expect(() => serviceRules.checkChange!('alertmanager')).toThrow('Service name is reserved')
    expect(() => serviceRules.checkChange!('web')).not.toThrow()
  })
})
