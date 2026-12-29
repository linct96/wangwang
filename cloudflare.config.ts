import { bindings, defineConfig, triggers } from 'cf/config'

// cf 生成的 Worker 类型也会引用此配置，避免为 Worker 全局引入 Node 类型。
declare const process: { env: Record<string, string | undefined> }

const localDatabaseId = '00000000-0000-4000-8000-000000000001'
const localNamespaceId = '00000000000000000000000000000001'

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'wangwang',
    compatibilityDate: '2026-08-26',
    entrypoint: './worker/index.ts',
    workersDev: false,
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/s/*', '/healthz'],
    },
    triggers: [
      triggers.scheduled({ schedule: '*/5 * * * *' }),
      triggers.scheduled({ schedule: '17 3 * * *' }),
      triggers.queue({ name: 'wangwang-jobs', maxBatchSize: 1, maxBatchTimeout: 1, maxRetries: 3 }),
    ],
    env: {
      DB: bindings.d1({
        name: 'wangwang-db',
        id: mode === 'production' ? process.env.WANGWANG_D1_ID || localDatabaseId : localDatabaseId,
      }),
      KV: bindings.kv({
        id: mode === 'production' ? process.env.WANGWANG_KV_ID || localNamespaceId : localNamespaceId,
      }),
      JOBS: bindings.queue({ name: 'wangwang-jobs' }),
      ASSETS: bindings.assets(),
    },
  },
}))
