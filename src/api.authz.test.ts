import { Express } from 'express'
import { mockDeep } from 'jest-mock-extended'
import * as appModule from 'src/app'
import { initApp, loadSpec } from 'src/app'
import getToken from 'src/fixtures/jwt'
import OtomiStack from 'src/otomi-stack'
import request from 'supertest'
import TestAgent from 'supertest/lib/agent'
import { FileStore } from './fileStore/file-store'
import { Git } from './git'
import { getSessionStack } from './middleware'
import { App } from './otomi-models'
import * as getValuesSchemaModule from './utils'

const platformAdminToken = getToken(['platform-admin'])
const teamAdminToken = getToken(['team-admin', 'team-team1'])
const teamMemberToken = getToken(['team-team1'])
const team2MemberToken = getToken(['team-team2'])
const teamId = 'team1'
const otherTeamId = 'team2'
const mockKubecfg = {
  apiVersion: 'v1',
  kind: 'Config',
  clusters: [],
  users: [],
  contexts: [],
  'current-context': '',
}

const mockUser = {
  id: 'user1',
  email: 'user@one.com',
  firstName: 'user',
  lastName: 'one',
  isPlatformAdmin: false,
  isTeamAdmin: false,
  teams: ['team1'],
}

jest.mock('./k8s-operations', () => {
  const original = jest.requireActual('./k8s-operations')
  return {
    ...original,
    apply: jest.fn(),
    checkPodExists: jest.fn(),
    getCloudttyActiveTime: jest.fn(),
    getKubernetesVersion: jest.fn().mockResolvedValue('x.x.x'),
    getSecretValues: jest.fn().mockResolvedValue({ adminPassword: 'test-admin-password' }),
    getTeamSecretsFromK8s: jest.fn().mockResolvedValue([]),
    getUserSecretFromK8s: jest.fn().mockResolvedValue(undefined),
    listUserSecretsFromK8s: jest.fn().mockResolvedValue([]),
    k8sdelete: jest.fn(),
    watchPodUntilRunning: jest.fn(),
    getSealedSecretsCertificate: jest.fn().mockResolvedValue(''),
    getSealedSecretSyncedStatus: jest.fn().mockResolvedValue('NotFound'),
    getSealedSecretStatus: jest.fn().mockResolvedValue('NotFound'),
    getSealedSecretsKeys: jest.fn().mockResolvedValue({}),
    getWorkloadStatus: jest.fn().mockResolvedValue('NotFound'),
    getBuildStatus: jest.fn().mockResolvedValue('NotFound'),
    getServiceStatus: jest.fn().mockResolvedValue('NotFound'),
  }
})
jest.mock('./utils/sealedSecretUtils')
beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})

  jest.spyOn(getValuesSchemaModule, 'getValuesSchema').mockResolvedValue({})

  await loadSpec()
})

describe('API authz tests', () => {
  let app: Express
  let otomiStack: OtomiStack
  let agent: TestAgent

  beforeAll(async () => {
    const _otomiStack = await getSessionStack()
    _otomiStack.git = mockDeep<Git>()
    _otomiStack.fileStore = new FileStore()
    otomiStack = _otomiStack as jest.Mocked<OtomiStack>

    otomiStack.saveTeam = jest.fn().mockResolvedValue(undefined)
    otomiStack.doDeleteDeployment = jest.fn().mockImplementation(() => Promise.resolve())
    otomiStack.doDeployment = jest.fn().mockImplementation(() => Promise.resolve())
    otomiStack.fileStore.set('env/teams/team1/settings.yaml', {
      kind: 'AplTeamSettingSet',
      metadata: {
        name: 'team1',
        labels: {
          'apl.io/teamId': 'team1',
        },
      },
      spec: {
        selfService: {
          teamMembers: {
            downloadKubeconfig: true,
            downloadDockerLogin: true,
            createServices: true,
            editSecurityPolicies: true,
            useCloudShell: true,
          },
        },
      },
    })
    otomiStack.fileStore.set('env/teams/team2/settings.yaml', {
      kind: 'AplTeamSettingSet',
      metadata: {
        name: 'team2',
        labels: {
          'apl.io/teamId': 'team2',
        },
      },
      spec: {
        selfService: {
          teamMembers: {
            downloadKubeconfig: true,
            downloadDockerLogin: true,
            createServices: false,
            editSecurityPolicies: false,
            useCloudShell: false,
          },
        },
      },
    })
    otomiStack.isLoaded = true
    app = await initApp(otomiStack)
    agent = request.agent(app)
    agent.set('Accept', 'application/json')
  })

  beforeEach(() => {
    jest.spyOn(getValuesSchemaModule, 'getValuesSchema').mockResolvedValue({})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('Platform Admin /settings endpoint tests', () => {
    test('platform admin can get /settings/alerts', async () => {
      jest.spyOn(otomiStack, 'getSettings').mockResolvedValue({ otomi: { version: 'latest' } } as any)

      await agent
        .get('/v1/settings')
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
        .expect('Content-Type', /json/)
    })

    test('platform admin cannot put /settings/alerts with extra properties', async () => {
      await agent
        .put('/v1/settings/alerts')
        .send({
          alerts: {
            groupInterval: '5m',
            msteams: { highPrio: 'bla', lowPrio: 'bla' },
            receivers: ['slack'],
            repeatInterval: '3h',
            randomProp: 'randomValue',
          },
        })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(400)
    })
  })

  test('platform admin can see values from an app', async () => {
    const values = { shown: true } as App['values']
    jest.spyOn(otomiStack, 'getApp').mockImplementation(() => ({ id: 'adminapp', values }))
    const response = await agent
      .get('/v1/apps/admin/loki')
      .set('Authorization', `Bearer ${platformAdminToken}`)
      .expect(200)
    expect(response.body.values).toEqual(values)
  })

  test('authenticated user should get api spec', async () => {
    // Real spec is ~1.5MB; a response that size leaves a lingering supertest/superagent
    // stream handle (STREAM_END_OF_STREAM) that blocks Jest from exiting. Shrink it here
    // since this test only checks that auth lets the request through, not spec content.
    jest.spyOn(appModule, 'getSpec').mockReturnValue({ spec: { ok: true }, valuesSchema: {} } as any)
    await agent
      .get('/v1/apiDocs')
      .set('Authorization', `Bearer ${teamMemberToken}`)
      .expect(200)
      .expect('Content-Type', /json/)
  })

  test('authenticated user can get session', async () => {
    jest.spyOn(otomiStack, 'getSession').mockResolvedValue({} as any)

    await agent
      .get('/v1/session')
      .set('Authorization', `Bearer ${teamMemberToken}`)
      .expect(200)
      .expect('Content-Type', /json/)
  })

  test('anonymous user cannot get session', async () => {
    await agent.get('/v1/session').expect(401).expect('Content-Type', /json/)
  })

  test('anonymous user should get api spec', async () => {
    jest.spyOn(appModule, 'getSpec').mockReturnValue({ spec: { ok: true }, valuesSchema: {} } as any)
    await agent.get('/v1/apiDocs').expect(200).expect('Content-Type', /json/)
  })

  describe('Platform Admin /users endpoint tests', () => {
    const userData = {
      email: 'user@one.com',
      firstName: 'user',
      lastName: 'one',
      teams: ['team1'],
    }

    test('platform admin can create platform admin users', async () => {
      jest.spyOn(otomiStack, 'createUser').mockResolvedValue({
        ...mockUser,
        isPlatformAdmin: true,
        isTeamAdmin: false,
      } as any)
      await agent
        .post('/v1/users')
        .send({ ...userData, isPlatformAdmin: true, isTeamAdmin: false })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })

    test('platform admin can create team admin users', async () => {
      jest.spyOn(otomiStack, 'createUser').mockResolvedValue({
        ...mockUser,
        isPlatformAdmin: false,
        isTeamAdmin: true,
      } as any)

      await agent
        .post('/v1/users')
        .send({ ...userData, isPlatformAdmin: false, isTeamAdmin: true })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })

    test('platform admin can create team member users', async () => {
      jest.spyOn(otomiStack, 'createUser').mockResolvedValue(mockUser as any)

      await agent
        .post('/v1/users')
        .send({ ...userData, isPlatformAdmin: false, isTeamAdmin: false })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })

    test('platform admin can get all users', async () => {
      await agent.get('/v1/users').set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
    })

    test('platform admin can update users', async () => {
      jest.spyOn(otomiStack, 'editUser').mockResolvedValue(mockUser as any)

      await agent
        .put('/v1/users/6383AB9D-3C42-4650-B8D8-4E58D0E97FEE')
        .send({ ...userData })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })

    test('platform admin can delete users', async () => {
      jest.spyOn(otomiStack, 'deleteUser').mockResolvedValue({} as any)

      await agent
        .delete('/v1/users/6383AB9D-3C42-4650-B8D8-4E58D0E97FEE')
        .send({ id: '6383AB9D-3C42-4650-B8D8-4E58D0E97FEE' })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })
  })

  describe('Team Admin /users endpoint tests', () => {
    const userData = {
      email: 'user@one.com',
      firstName: 'user',
      lastName: 'one',
      isPlatformAdmin: false,
      isTeamAdmin: false,
    }

    test('team admin cannot create users', async () => {
      await agent
        .post('/v1/users')
        .send({ ...userData })
        .set('Authorization', `Bearer ${teamAdminToken}`)
        .expect(403)
    })

    test('team admin can get all users with basic info', async () => {
      await agent.get('/v1/users').set('Authorization', `Bearer ${teamAdminToken}`).expect(200)
    })

    test('team admin can update all users teams field', async () => {
      jest.spyOn(otomiStack, 'editTeamUsers').mockResolvedValue([{ id: 'user1', teams: ['team1'] }] as any)

      await agent
        .put(`/v1/teams/${teamId}/users`)
        .send([{ id: 'user1', teams: ['team1'] }])
        .set('Authorization', `Bearer ${teamAdminToken}`)
        .expect(200)
    })

    test('team admin cannot delete users', async () => {
      await agent
        .delete('/v1/users/user1')
        .send({ id: 'A4E3926E-19AA-464D-B631-02B85609E91F' })
        .set('Authorization', `Bearer ${teamAdminToken}`)
        .expect(403)
    })
  })

  describe('Team Member /users endpoint tests', () => {
    const userData = {
      email: 'user@one.com',
      firstName: 'user',
      lastName: 'one',
      isPlatformAdmin: false,
      isTeamAdmin: false,
    }

    test('team member cannot get all users', async () => {
      await agent.get('/v1/users').set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
    })

    test('team member cannot get user', async () => {
      await agent.get('/v1/users/user1').set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
    })

    test('team member cannot create users', async () => {
      await agent
        .post('/v1/users')
        .send({ ...userData })
        .set('Authorization', `Bearer ${teamMemberToken}`)
        .expect(403)
    })

    test('team member cannot update users', async () => {
      await agent
        .put('/v1/users/user1')
        .send({ ...userData })
        .set('Authorization', `Bearer ${teamMemberToken}`)
        .expect(403)
    })

    test('team member cannot delete users', async () => {
      await agent
        .delete('/v1/users/user1')
        .send({ id: 'user1' })
        .set('Authorization', `Bearer ${teamMemberToken}`)
        .expect(403)
    })
  })

  describe('Maintenance import-keycloak-users endpoint tests', () => {
    const url = '/v1/maintenance/import-keycloak-users'

    test('platform admin can import keycloak users', async () => {
      jest.spyOn(otomiStack, 'importKeycloakUsers').mockResolvedValue({ results: [] })
      await agent.post(url).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
    })

    test('team admin cannot import keycloak users', async () => {
      const spy = jest.spyOn(otomiStack, 'importKeycloakUsers')
      await agent.post(url).set('Authorization', `Bearer ${teamAdminToken}`).expect(403)
      expect(spy).not.toHaveBeenCalled()
    })

    test('team member cannot import keycloak users', async () => {
      await agent.post(url).set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
    })
  })

  describe('Maintenance delete-gitea-users endpoint tests', () => {
    const url = '/v1/maintenance/delete-gitea-users'

    test('platform admin can delete gitea users', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteGiteaUsers').mockResolvedValue({ dryRun: false, results: [] })
      await agent.post(url).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
      expect(spy).toHaveBeenCalledWith(false)
    })

    test('platform admin can do a dry run', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteGiteaUsers').mockResolvedValue({ dryRun: true, results: [] })
      await agent.post(`${url}?dryRun=true`).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
      expect(spy).toHaveBeenCalledWith(true)
    })

    test('team admin cannot delete gitea users', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteGiteaUsers')
      await agent.post(url).set('Authorization', `Bearer ${teamAdminToken}`).expect(403)
      expect(spy).not.toHaveBeenCalled()
    })

    test('team member cannot delete gitea users', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteGiteaUsers')
      await agent.post(url).set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
      expect(spy).not.toHaveBeenCalled()
    })
  })

  describe('Maintenance delete-harbor-users endpoint tests', () => {
    const url = '/v1/maintenance/delete-harbor-users'

    test('platform admin can delete harbor users', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteHarborUsers').mockResolvedValue({ dryRun: false, results: [] })
      await agent.post(url).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
      expect(spy).toHaveBeenCalledWith(false)
    })

    test('platform admin can do a dry run', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteHarborUsers').mockResolvedValue({ dryRun: true, results: [] })
      await agent.post(`${url}?dryRun=true`).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
      expect(spy).toHaveBeenCalledWith(true)
    })

    test('team admin cannot delete harbor users', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteHarborUsers')
      await agent.post(url).set('Authorization', `Bearer ${teamAdminToken}`).expect(403)
      expect(spy).not.toHaveBeenCalled()
    })

    test('team member cannot delete harbor users', async () => {
      const spy = jest.spyOn(otomiStack, 'deleteHarborUsers')
      await agent.post(url).set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
      expect(spy).not.toHaveBeenCalled()
    })
  })

  describe('Cloud TTY endpoint tests', () => {
    beforeEach(() => {
      jest.spyOn(otomiStack, 'connectCloudtty').mockResolvedValue({ iFrameUrl: 'https://tty.example.com' } as any)
      jest.spyOn(otomiStack, 'deleteCloudtty').mockResolvedValue(undefined)
    })

    test('platform admin can connect cloudtty', async () => {
      await agent.get('/v1/cloudtty').query({ teamId }).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
    })

    test('platform admin can delete cloudtty', async () => {
      await agent
        .delete('/v1/cloudtty')
        .query({ teamId })
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })

    test('team member can connect cloudtty for own team when useCloudShell is enabled', async () => {
      await agent.get('/v1/cloudtty').query({ teamId }).set('Authorization', `Bearer ${teamMemberToken}`).expect(200)
    })

    test('team member can delete cloudtty for own team when useCloudShell is enabled', async () => {
      await agent.delete('/v1/cloudtty').query({ teamId }).set('Authorization', `Bearer ${teamMemberToken}`).expect(200)
    })

    test('team member cannot connect cloudtty for own team when useCloudShell is disabled', async () => {
      await agent
        .get('/v1/cloudtty')
        .query({ teamId: otherTeamId })
        .set('Authorization', `Bearer ${team2MemberToken}`)
        .expect(403)
    })

    test('team member cannot delete cloudtty for own team when useCloudShell is disabled', async () => {
      await agent
        .delete('/v1/cloudtty')
        .query({ teamId: otherTeamId })
        .set('Authorization', `Bearer ${team2MemberToken}`)
        .expect(403)
    })

    test('team admin cannot connect cloudtty for own team when useCloudShell is disabled', async () => {
      const team2AdminToken = getToken(['team-admin', 'team-team2'])
      await agent
        .get('/v1/cloudtty')
        .query({ teamId: otherTeamId })
        .set('Authorization', `Bearer ${team2AdminToken}`)
        .expect(403)
    })

    test('team admin cannot delete cloudtty for own team when useCloudShell is disabled', async () => {
      const team2AdminToken = getToken(['team-admin', 'team-team2'])
      await agent
        .delete('/v1/cloudtty')
        .query({ teamId: otherTeamId })
        .set('Authorization', `Bearer ${team2AdminToken}`)
        .expect(403)
    })

    test('anonymous user cannot connect cloudtty', async () => {
      await agent.get('/v1/cloudtty').query({ teamId }).expect(401)
    })

    test('anonymous user cannot delete cloudtty', async () => {
      await agent.delete('/v1/cloudtty').query({ teamId }).expect(401)
    })
  })

  describe('Policy endpoint tests', () => {
    const data = { action: 'Enforce', severity: 'high' }

    test('platform admin can get policies', async () => {
      await agent
        .get('/v1/teams/team1/policies')
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
        .expect('Content-Type', /json/)
    })

    test('platform admin can update policies', async () => {
      jest.spyOn(otomiStack, 'editPolicy').mockResolvedValue(data as any)
      await agent
        .put('/v1/teams/team1/policies/disallow-selinux')
        .send(data)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
        .expect('Content-Type', /json/)
    })

    test('team member can get policies', async () => {
      await agent
        .get('/v1/teams/team1/policies')
        .set('Authorization', `Bearer ${teamMemberToken}`)
        .expect(200)
        .expect('Content-Type', /json/)
    })

    test('team member can not update policies of other team', async () => {
      await agent
        .put('/v1/teams/team2/policies/disallow-selinux')
        .send(data)
        .set('Authorization', `Bearer ${teamMemberToken}`)
        .expect(403)
        .expect('Content-Type', /json/)
    })
  })

  describe('Kubecfg endpoint tests', () => {
    test('team member can get its own kubecfg', async () => {
      jest.spyOn(otomiStack, 'getKubecfg').mockResolvedValue(mockKubecfg as never)
      await agent.get(`/v1/kubecfg/${teamId}`).set('Authorization', `Bearer ${teamMemberToken}`).expect(200)
    })

    test('team member cannot get others kubecfg', async () => {
      await agent.get(`/v1/kubecfg/${otherTeamId}`).set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
    })

    test('team admin can get its own kubecfg', async () => {
      jest.spyOn(otomiStack, 'getKubecfg').mockResolvedValue(mockKubecfg as never)
      await agent.get(`/v1/kubecfg/${teamId}`).set('Authorization', `Bearer ${teamAdminToken}`).expect(200)
    })

    test('team admin cannot get others kubecfg', async () => {
      await agent.get(`/v1/kubecfg/${otherTeamId}`).set('Authorization', `Bearer ${teamAdminToken}`).expect(403)
    })

    test('platform admin can get any kubecfg', async () => {
      jest.spyOn(otomiStack, 'getKubecfg').mockResolvedValue(mockKubecfg as never)
      await agent.get(`/v1/kubecfg/${otherTeamId}`).set('Authorization', `Bearer ${platformAdminToken}`).expect(200)
    })

    test('anonymous user cannot get kubecfg', async () => {
      await agent.get(`/v1/kubecfg/${teamId}`).expect(401)
    })
  })

  describe('DockerConfig endpoint tests', () => {
    test('team member can get its own dockerconfig', async () => {
      jest.spyOn(otomiStack, 'getDockerConfig').mockResolvedValue('{}')
      await agent.get(`/v1/dockerconfig/${teamId}`).set('Authorization', `Bearer ${teamMemberToken}`).expect(200)
    })

    test('team member cannot get others dockerconfig', async () => {
      await agent.get(`/v1/dockerconfig/${otherTeamId}`).set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
    })

    test('team admin can get its own dockerconfig', async () => {
      jest.spyOn(otomiStack, 'getDockerConfig').mockResolvedValue('{}')
      await agent.get(`/v1/dockerconfig/${teamId}`).set('Authorization', `Bearer ${teamAdminToken}`).expect(200)
    })

    test('team admin cannot get others dockerconfig', async () => {
      await agent.get(`/v1/dockerconfig/${otherTeamId}`).set('Authorization', `Bearer ${teamAdminToken}`).expect(403)
    })

    test('platform admin can get any dockerconfig', async () => {
      jest.spyOn(otomiStack, 'getDockerConfig').mockResolvedValue('{}')
      await agent
        .get(`/v1/dockerconfig/${otherTeamId}`)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .expect(200)
    })

    test('anonymous user cannot get dockerconfig', async () => {
      await agent.get(`/v1/dockerconfig/${teamId}`).expect(401)
    })
  })

  test('team member cannot access settings', async () => {
    await agent.get('/v1/settings').set('Authorization', `Bearer ${teamMemberToken}`).expect(403)
  })
  test('team admin cannot access settings', async () => {
    await agent.get('/v1/settings').set('Authorization', `Bearer ${teamAdminToken}`).expect(403)
  })
})
