import { AplNetpolRequest } from 'src/otomi-models'
import { assertMinLength } from './assert'
import { TeamResourceRules } from './team-resources'

export const netpolRules: TeamResourceRules<AplNetpolRequest> = {
  checkNew(netpol) {
    assertMinLength('Network policy name', netpol.metadata.name, 2)
  },
}
