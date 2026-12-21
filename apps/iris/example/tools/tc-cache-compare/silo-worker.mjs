// Serves the unmodified Silo PoC loader with the same protocol as pv.go.
// Each cacheId is a separate Silo bucket, so a new ID always starts empty.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const poc = path.resolve(process.env.SILO_POC_DIR ?? '/app')
const { createLoader } = await import(
  pathToFileURL(path.join(poc, 'src/cache.js'))
)
const { S3Client, CreateBucketCommand, GetObjectCommand, HeadBucketCommand } =
  createRequire(path.join(poc, 'package.json'))('@aws-sdk/client-s3')

const env = (name) => {
  if (!process.env[name]) throw new Error(`${name} is required`)
  return process.env[name]
}
// CLOCK_MONOTONIC, the same clock as monotonicMs in pv.go.
const monotonicMs = () => Number(process.hrtime.bigint()) / 1e6

// Origin credentials come from the standard AWS variables, as for the PV worker.
const origin = {
  bucket: env('ORIGIN_S3_BUCKET'),
  client: new S3Client({
    region: 'ap-northeast-2',
    endpoint: process.env.MINIO_ENDPOINT_URL || undefined,
    forcePathStyle: true
  })
}
const cacheClient = new S3Client({
  region: 'us-east-1',
  endpoint: env('CACHE_S3_ENDPOINT'),
  forcePathStyle: true,
  credentials: {
    accessKeyId: env('SILO_ROOT_USER'),
    secretAccessKey: env('SILO_ROOT_PASSWORD')
  }
})

// An untimed manifest read leaves an open S3 connection for the timed phase.
async function warm({ cacheId, manifestKey }) {
  const [object] = await Promise.all([
    origin.client.send(
      new GetObjectCommand({ Bucket: origin.bucket, Key: manifestKey })
    ),
    cacheClient.send(new HeadBucketCommand({ Bucket: cacheId }))
  ])
  await object.Body.transformToByteArray()
  return {}
}

async function prepare(request) {
  await cacheClient.send(new CreateBucketCommand({ Bucket: request.cacheId }))
  return warm(request)
}

async function run({ cacheId, testcaseSetId, manifestKey, startAtMs }) {
  const load = createLoader({
    origin,
    cache: { client: cacheClient, bucket: cacheId }
  })
  for (let left; (left = startAtMs - monotonicMs()) > 0; ) {
    await new Promise((resolve) => setTimeout(resolve, left))
  }
  const startedAtMs = monotonicMs()
  const start = performance.now()
  const { testcases, metrics } = await load({
    testcaseSetId,
    manifestKey,
    judgeOnlyHiddenTestcases: false
  })
  const milliseconds = performance.now() - start

  const hash = createHash('sha256')
  let rawBytes = 0
  for (const { id, input, output } of testcases) {
    const sizes = [input, output].map((text) => Buffer.byteLength(text))
    rawBytes += sizes[0] + sizes[1]
    hash.update(`${id}:${sizes[0]}:${sizes[1]}:`).update(input).update(output)
  }
  return {
    startedAtMs,
    milliseconds,
    rawBytes,
    contentSha256: hash.digest('hex'),
    bundleGets: metrics.originArtifactGets,
    bundleBytes: metrics.originArtifactBytes
  }
}

const routes = { '/prepare': prepare, '/warm': warm, '/run': run }
const server = createServer(async (request, response) => {
  if (request.url === '/healthz') return response.end()
  try {
    const action = routes[request.url]
    if (!action) {
      response.statusCode = 404
      return response.end()
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const result = await action(JSON.parse(Buffer.concat(chunks).toString()))
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(result))
  } catch (error) {
    console.error(error)
    response.statusCode = 500
    response.end(`${error.name}: ${error.message}`)
  }
})
server.listen(Number(process.env.PORT ?? 8080), () =>
  console.log(`listening on ${server.address().port}`)
)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit(0))
}
