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
export const startRuntimeMetrics = () => {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    return
  }

  try {
    // MeterProvider instead of NodeSDK: NodeSDK also registers a global
    // TracerProvider, which Sentry has already set up.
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
  } catch (error) {
    console.error('Failed to start runtime metrics', error)
  }
}
