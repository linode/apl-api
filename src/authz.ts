import { createMongoAbility, MongoAbility, Subject, subject } from '@casl/ability'
import Debug from 'debug'
import { each, forIn, get, isEmpty } from 'lodash'
import { Acl, AclAction, OpenAPIDoc, Schema, SessionUser, TeamAuthz, UserAuthz } from 'src/otomi-models'
import { Teams } from 'src/resources/teams'
import { extract, flattenObject } from 'src/utils'

const debug = Debug('otomi:authz')

const allowedResourceActions = [
  'create',
  'create-any',
  'delete',
  'delete-any',
  'read',
  'read-any',
  'update',
  'update-any',
]
const allowedResourceCollectionActions = ['read-any']
const allowedAttributeActions = ['read', 'read-any', 'update', 'update-any']
const allowedAttributeCrudActions = ['read', 'update']
const httpMethods = ['post', 'delete', 'get', 'patch', 'update']

function validatePermissions(acl: Acl, allowedPermissions: string[], path: string): string[] {
  const err: string[] = []
  Object.keys(acl).forEach((role) => {
    acl[role].forEach((permission) => {
      if (!allowedPermissions.includes(permission))
        err.push(`the resource permission supports only [${allowedPermissions}], found at ${path}`)
    })
  })

  return err
}

export const getAclProps = (schema: Schema) =>
  Object.keys(
    flattenObject(
      extract(schema, (_: any, i: string, p: string) => {
        return p !== '' && i === 'x-acl' ? true : undefined
      }),
    ),
  )

export function isValidAuthzSpec(apiDoc: OpenAPIDoc): boolean {
  const err: string[] = []

  if (isEmpty(apiDoc.security)) err.push(`Missing global security definition at 'security'`)

  forIn(apiDoc, (pathObj: Record<string, any>, pathName: string) => {
    Object.keys(pathObj).forEach((methodName) => {
      if (!httpMethods.includes(methodName)) return
      const methodObj = pathObj[methodName]

      // check if security is disabled for a given http method
      if (methodObj.security && methodObj.security.length === 0) return

      if (!methodObj['x-aclSchema']) err.push(`Missing x-aclSchema at 'paths.${pathName}.${methodName}'`)
    })
  })
  const { schemas } = apiDoc.components
  forIn(schemas, (schema: Schema, schemaName: string) => {
    debug(`loading rules for ${schemaName} schema`)
    if (schema.type === 'array') {
      if (schema['x-acl']) {
        err.concat(
          validatePermissions(
            schema['x-acl'],
            allowedResourceCollectionActions,
            `components.schemas.${schemaName}.x-acl`,
          ),
        )
      }
      return
    }

    if (schema.type === 'object') {
      if (schema['x-acl']) {
        err.concat(
          validatePermissions(schema['x-acl'], allowedResourceActions, `components.schemas.${schemaName}.x-acl`),
        )
      }
      const props = schema.properties
      if (schema.nullable && !props) return
      forIn(props, (prop, attributeName) => {
        if (prop['x-acl']) {
          err.concat(
            validatePermissions(
              schema['x-acl'] || {},
              allowedAttributeActions,
              `${schemaName}.properties${attributeName}.x-acl`,
            ),
          )
        }
      })
    }
  })
  if (err.length !== 0) {
    debug('config validation errors:')
    err.forEach((error) => debug(error))
    return false
  }
  debug('config validation succeeded')
  return true
}

export const getAclHolder = (schema: Schema): Schema | undefined => {
  if (schema['x-acl']) return schema
  // we support composition of schemas througout, so we may also expect the following
  return schema.allOf && schema.allOf.find((o) => !!o['x-acl'])
}

export const loadSpecRules = (apiDoc: OpenAPIDoc): any => {
  const { schemas } = apiDoc.components

  Object.keys(schemas).forEach((schemaName: string) => {
    const schema: Schema = schemas[schemaName]

    if (schema.type === 'array') return

    const schemaAcl = {}
    Object.keys(schema['x-acl'] || {}).forEach((role) => {
      schemaAcl[role] = schema['x-acl']![role].map((action: AclAction) => {
        if (action.endsWith('-any')) return action.slice(0, -4)
        return action
      })
    })
  })
  return schemas
}

export default class Authz {
  user: SessionUser
  specRules: Record<string, Schema>
  // TODO: replace Ability as it's deprecated
  rbac: MongoAbility

  constructor(apiDoc: OpenAPIDoc) {
    this.specRules = loadSpecRules(apiDoc)
  }

  init(user: SessionUser) {
    this.user = user
    const canRules: any[] = []
    const createRule =
      (schemaName, prop = '', inverted = false) =>
      (action) => {
        const sub = `${schemaName}${prop ? `.${prop}` : ''}`
        debug(`creating rules for subject ${sub}, inverted: ${inverted}`)
        if (action.endsWith('-any')) canRules.push({ action: action.slice(0, -4), inverted, subject: sub })
        else {
          user.teams.forEach((teamId) => {
            canRules.push({
              action,
              inverted,
              subject: sub,
              conditions: { teamId },
            })
          })
        }
      }
    const createRules = (schemaName, schema: Schema) => {
      user.roles.forEach((role) => {
        const aclHolder = getAclHolder(schema)
        const actions: string[] = get(aclHolder, `x-acl.${role}`, [])
        actions.forEach(createRule(schemaName))
        each(schema.properties, (obj, prop) => {
          const _aclHolder = getAclHolder(obj as Schema)
          if (!_aclHolder) return
          const _actions: string[] = get(_aclHolder, `x-acl.${role}`, [])
          _actions.forEach(createRule(schemaName, prop))
          // create explicit deny rules as well for all crud actions NOT given on props
          // actions like *-any imply that * is also allowed, so exclude those from inversion
          const normalized = _actions.map((a) => (a.includes('-any') ? a.slice(0, -4) : a))
          allowedAttributeCrudActions
            .filter((a) => !(normalized.includes(a) || _actions.includes(`${a}-any`)))
            .forEach(createRule(schemaName, prop, true))
          if (obj.properties) createRules(`${schemaName}.${prop}`, obj)
        })
      })
    }
    Object.keys(this.specRules).forEach((schemaName: string) => {
      const schema: Schema = this.specRules[schemaName]
      createRules(schemaName, schema)
    })

    this.rbac = createMongoAbility(canRules)
    return this
  }

  validateWithCasl = (action: string, schemaName: string, teamId: string): boolean => {
    const sub: Subject = subject(schemaName, { teamId })
    debug(`validateWithCasl: `, sub)
    const iCan = this.rbac.can(action, sub)
    if (!iCan) debug(`Authz: not authorized (RBAC): ${action} ${schemaName}${teamId ? `/${teamId}` : ''}`)
    return iCan
  }

  validatePropertyWithCasl = (action: string, schemaName: string, prop: string, teamId: string): boolean => {
    const propSubject = `${schemaName}.${prop}`
    // Only enforce property-level ACL if rules were actually generated for this property.
    // Properties without x-acl annotations have no rules and inherit the resource-level permission.
    const hasPropertyRules = this.rbac.rules.some((r) => r.subject === propSubject)
    if (!hasPropertyRules) return true
    return this.rbac.can(action, subject(propSubject, { teamId }))
  }

  hasSelfService = (teamId: string, attribute: string): boolean => {
    const deniedAttributes = get(this.user.authz, `${teamId}.deniedAttributes.teamMembers`, []) as Array<string>
    return !deniedAttributes.includes(attribute)
  }
}

export const getTeamSelfServiceAuthz = (teams: Array<string>, teamResources: Teams): UserAuthz => {
  const permissionMap: UserAuthz = {}

  teams.forEach((teamId) => {
    // Initialize the team authorization object.
    const authz: TeamAuthz = { deniedAttributes: {} }

    // Retrieve the selfService flags for the team.
    // Expected shape: { teamMembers: { createServices: boolean, editSecurityPolicies: boolean, ... } }
    const selfServiceFlags = teamResources.selfServiceFlags(teamId)?.teamMembers

    // Initialize deniedAttributes for teamMembers as an empty array.
    authz.deniedAttributes.teamMembers = []

    if (selfServiceFlags) {
      // For each permission, if its flag is false then add it to the denied list.
      Object.entries(selfServiceFlags).forEach(([permissionName, allowed]) => {
        if (!allowed) {
          authz.deniedAttributes.teamMembers.push(permissionName)
        }
      })
    } else {
      // Fallback: if no selfService data is found, deny all permissions.
      authz.deniedAttributes.teamMembers = [
        'createServices',
        'editSecurityPolicies',
        'useCloudShell',
        'downloadKubeconfig',
        'downloadDockerLogin',
      ]
    }

    permissionMap[teamId] = authz
  })

  return permissionMap
}
