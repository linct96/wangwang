const { WANGWANG_D1_ID, WANGWANG_KV_ID } = process.env

if (
  !WANGWANG_D1_ID ||
  !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(WANGWANG_D1_ID) ||
  WANGWANG_D1_ID === '00000000-0000-4000-8000-000000000001'
) {
  throw new Error('请将 WANGWANG_D1_ID 设置为生产 D1 数据库的 UUID')
}

if (
  !WANGWANG_KV_ID ||
  !/^[0-9a-f]{32}$/i.test(WANGWANG_KV_ID) ||
  WANGWANG_KV_ID === '00000000000000000000000000000001'
) {
  throw new Error('请将 WANGWANG_KV_ID 设置为生产 KV 命名空间的 32 位十六进制 ID')
}
