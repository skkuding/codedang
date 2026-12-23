import bundleAnalyzer from '@next/bundle-analyzer'
import { withSentryConfig } from '@sentry/nextjs/config'
import type { NextConfig } from 'next'
import path from 'path'

const isAnalyze = process.env.ANALYZE === 'true'

const withBundleAnalyzer = bundleAnalyzer({
  enabled: isAnalyze
})

const withPWA = require('@ducanh2912/next-pwa').default({
  dest: 'public',
  register: true,
  disable: process.env.NODE_ENV === 'development',
  customWorkerDir: 'worker',
  skipWaiting: true,
  workboxOptions: {
    disableDevLogs: true,
    exclude: [/.*/]
  }
})

const BUCKET_NAME = process.env.MEDIA_BUCKET_NAME

const nextConfig = {
  images: {
    dangerouslyAllowSVG: true,
    contentDispositionType: 'attachment',
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
    remotePatterns: [
      {
        protocol: 'https',
        hostname: `${BUCKET_NAME}.s3.ap-northeast-2.amazonaws.com`
      },
      {
        protocol: 'https',
        hostname: 'media.codedang.com'
      },
      {
        protocol: 'https',
        hostname: 'minio.stage.codedang.com'
      },
      {
        protocol: 'https',
        hostname: '**.cdninstagram.com'
      },
      {
        protocol: 'https',
        hostname: 'api.dicebear.com'
      }
    ]
  },
  output: 'standalone',
  eslint: {
    ignoreDuringBuilds: true
  },
  turbopack: {
    rules: {
      './public/icons/*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js'
      }
    }
  },

  webpack(config, { webpack, dev }) {
    const fileLoaderRule = config.module.rules.find((rule: any) =>
      rule.test?.test?.('.svg')
    )

    if (fileLoaderRule) {
      fileLoaderRule.exclude = (resourcePath: string) => {
        return /\.svg$/i.test(resourcePath)
      }
    }

    // public/icons: SVGR로 처리 (React component)
    config.module.rules.push({
      test: /\.svg$/i,
      include: path.resolve(__dirname, 'public/icons'),
      use: [
        {
          loader: '@svgr/webpack',
          options: {
            typescript: true,
            ext: 'tsx'
          }
        }
      ]
    })

    // public/icons 제외한 다른 SVG: URL asset으로 처리
    config.module.rules.push({
      test: /\.svg$/i,
      exclude: path.resolve(__dirname, 'public/icons'),
      type: 'asset/resource'
    })

    // 개발 상황(pnpm dev)이 아닌 경우 __DEV__=false로 처리
    config.plugins.push(
      new webpack.DefinePlugin({
        'globalThis.__DEV__': JSON.stringify(dev)
      })
    )

    return config
  }
} satisfies NextConfig

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN

export default withSentryConfig(withBundleAnalyzer(withPWA(nextConfig)), {
  org: 'skkuding',
  project: 'codedang-frontend',
  authToken: sentryAuthToken,
  // The hook only instruments navigations for tracing, which is off.
  suppressOnRouterTransitionStartWarning: true,
  // Also upload maps of shared chunks: every map under static/ is deleted
  // after upload, not only the page chunks uploaded by default.
  widenClientFileUpload: true,
  sourcemaps: {
    // Without a token nothing is uploaded, so do not generate source maps
    // either: they would otherwise be served to users.
    disable: !sentryAuthToken,
    deleteSourcemapsAfterUpload: true
  }
})
