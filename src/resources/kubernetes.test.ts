import { CoreV1Api } from '@kubernetes/client-node'
import { FileStore } from 'src/fileStore/file-store'
import { fakeValues } from './fake-values'
import { Kubernetes } from './kubernetes'

jest.mock('@kubernetes/client-node', () => {
  const actual = jest.requireActual('@kubernetes/client-node')
  return {
    ...actual,
    KubeConfig: jest.fn().mockImplementation(() => ({
      loadFromDefault: jest.fn(),
      makeApiClient: jest.fn(() => new actual.CoreV1Api()),
    })),
  }
})

describe('Kubernetes pods', () => {
  let clientMock: { listNamespacedPod: jest.SpyInstance; listPodForAllNamespaces: jest.SpyInstance }

  const { values } = fakeValues(new FileStore())
  const kubernetes = new Kubernetes(values)

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    clientMock = {
      listNamespacedPod: jest.spyOn(CoreV1Api.prototype, 'listNamespacedPod'),
      listPodForAllNamespaces: jest.spyOn(CoreV1Api.prototype, 'listPodForAllNamespaces'),
    }
  })

  afterEach(() => jest.restoreAllMocks())

  describe('podLabels', () => {
    const baseLabels = { 'app.kubernetes.io/name': 'test', custom: 'label' }

    it('should return labels on primary Istio selector (namespaced)', async () => {
      clientMock.listNamespacedPod.mockResolvedValue({ items: [{ metadata: { labels: baseLabels } }] })

      const labels = await kubernetes.podLabels('test', 'default')

      expect(clientMock.listNamespacedPod).toHaveBeenCalledWith({
        namespace: 'default',
        labelSelector: 'service.istio.io/canonical-name=test',
      })
      expect(labels).toEqual(baseLabels)
    })

    it('should go through all fallback selectors and return empty object if none found', async () => {
      clientMock.listNamespacedPod.mockResolvedValue({ items: [] })

      const labels = await kubernetes.podLabels('foo', 'bar')

      expect(clientMock.listNamespacedPod).toHaveBeenCalledTimes(4)
      expect(labels).toEqual({})
    })

    it('should search across all namespaces when no namespace provided', async () => {
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: [{ metadata: { labels: { global: 'yes' } } }] })

      const labels = await kubernetes.podLabels('global', undefined)

      expect(clientMock.listPodForAllNamespaces).toHaveBeenCalledWith({
        labelSelector: 'service.istio.io/canonical-name=global',
      })
      expect(labels).toEqual({ global: 'yes' })
    })
  })

  describe('podNames', () => {
    it('should return empty array when no pods found (namespaced)', async () => {
      clientMock.listNamespacedPod.mockResolvedValue({ items: [] })

      const names = await kubernetes.podNames('app=test', 'default')

      expect(names).toEqual([])
      expect(clientMock.listNamespacedPod).toHaveBeenCalledWith({ namespace: 'default', labelSelector: 'app=test' })
    })

    it('should return full names for unique bases', async () => {
      const pods = [
        { metadata: { name: 'frontend-abc123' } },
        { metadata: { name: 'backend-def456' } },
        { metadata: { name: 'db-gh789' } },
      ]
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: pods })

      const names = await kubernetes.podNames('app=all')

      expect(names).toEqual(['frontend-abc123', 'backend-def456', 'db-gh789'])
    })

    it('should filter out duplicate base names, keeping first occurrence', async () => {
      const pods = [
        { metadata: { name: 'app-1-a1' } },
        { metadata: { name: 'app-1-b2' } },
        { metadata: { name: 'app-2-c3' } },
        { metadata: { name: 'app-2-d4' } },
      ]
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: pods })

      const names = await kubernetes.podNames('app=dup')

      expect(names).toEqual(['app-1-a1', 'app-2-c3'])
    })

    it('should handle pod names without dashes', async () => {
      const pods = [{ metadata: { name: 'singlename' } }]
      clientMock.listPodForAllNamespaces.mockResolvedValue({ items: pods })

      const names = await kubernetes.podNames('app=uniq')

      expect(names).toEqual(['singlename'])
    })
  })
})
