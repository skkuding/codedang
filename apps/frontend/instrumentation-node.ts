import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc'
import { registerInstrumentations } from '@opentelemetry/instrumentation'
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node'
import {
  defaultResource,
  detectResources,
  envDetector,
  hostDetector
} from '@opentelemetry/resources'
import {
  MeterProvider,
  PeriodicExportingMetricReader
} from '@opentelemetry/sdk-metrics'

// Node.js runtime metrics only: heap, GC and event loop delay (v8js.*,
// nodejs.eventloop.*), under the same names as the backend services.
// Traces are left to Sentry, so this sets up a MeterProvider and not NodeSDK,
// which would also register a global TracerProvider.
// Service name and collector address come from OTEL_SERVICE_NAME and
// OTEL_EXPORTER_OTLP_ENDPOINT. Without an endpoint (local dev, PR previews)
// nothing starts.
export const startRuntimeMetrics = () => {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    return
  }

  const meterProvider = new MeterProvider({
    resource: defaultResource().merge(
      detectResources({ detectors: [envDetector, hostDetector] })
    ),
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter(),
        exportIntervalMillis: 15000
      })
    ]
  })

  registerInstrumentations({
    meterProvider,
    instrumentations: [new RuntimeNodeInstrumentation()]
  })
}
