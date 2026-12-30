import { AplServiceRequest } from 'src/otomi-models'
import { assertServiceNameNotReserved } from 'src/utils/serviceUtils'
import { assertMinLength } from './assert'
import { TeamResourceRules } from './team-resources'

export const serviceRules: TeamResourceRules<AplServiceRequest> = {
  checkNew(service) {
    assertServiceNameNotReserved(service.metadata.name)
    assertMinLength('Service name', service.metadata.name, 2)
    assertMinLength('Secret name', service.spec.cname?.tlsSecretName, 2)
  },
  checkChange(name) {
    assertServiceNameNotReserved(name)
  },
}
