import type {
  DynamicModule,
  ForwardReference,
  Provider,
  Type
} from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'
import { expect } from 'chai'
import { GroupMemberGuard, JwtAuthGuard, RolesModule } from '@libs/auth'

/**
 * Client AppModule 전역 Guard 등록 구조 회귀 테스트
 *
 * APP_GUARD는 등록한 Module과 무관하게 앱 전역에 적용되고, 등록할 때마다 별도 인스턴스가
 * 생성되어 요청마다 모두 실행됩니다. 실제 AppModule의 Module 그래프 metadata를 순회해
 * 전역 Guard의 등록 개수, 위치 및 순서를 검증합니다. Provider는 인스턴스화하지 않습니다.
 */

type ModuleDefinition =
  | Type<unknown>
  | DynamicModule
  | ForwardReference
  | Promise<DynamicModule>

type GuardRegistration = { module: string; guard: unknown }

const collectAppGuards = (root: Type<unknown>): GuardRegistration[] => {
  const registrations: GuardRegistration[] = []
  const visited = new Set<Type<unknown>>()

  const visit = (definition: ModuleDefinition | undefined) => {
    const target =
      definition && 'forwardRef' in definition
        ? definition.forwardRef()
        : definition
    // ConfigModule.forRoot() 등 Promise로 등록된 Module은 APP_GUARD를 제공하지 않습니다.
    if (!target || target instanceof Promise) return
    const dynamic = 'module' in target ? (target as DynamicModule) : undefined
    const moduleClass = dynamic?.module ?? (target as Type<unknown>)
    if (visited.has(moduleClass)) return
    visited.add(moduleClass)

    const providers: Provider[] = [
      ...(Reflect.getMetadata('providers', moduleClass) ?? []),
      ...(dynamic?.providers ?? [])
    ]
    for (const provider of providers) {
      if (
        typeof provider === 'object' &&
        'provide' in provider &&
        provider.provide === APP_GUARD
      ) {
        registrations.push({
          module: moduleClass.name,
          guard: 'useClass' in provider ? provider.useClass : provider
        })
      }
    }

    const imports: ModuleDefinition[] = [
      ...(Reflect.getMetadata('imports', moduleClass) ?? []),
      ...(dynamic?.imports ?? [])
    ]
    imports.forEach(visit)
  }

  visit(root)
  return registrations
}

describe('Client AppModule global guards', () => {
  let appModule: Type<unknown>

  before(async () => {
    // AppModule을 import하면 ConfigModule.forRoot()가 .env의 값을 process.env에 주입하므로
    // 다른 테스트에 영향을 주지 않도록 import 성공 여부와 관계없이 기존 환경 변수로 복원합니다.
    const envBefore = { ...process.env }
    try {
      appModule = (await import('./app.module')).AppModule
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in envBefore)) delete process.env[key]
      }
      Object.assign(process.env, envBefore)
    }
  })

  it('registers GroupMemberGuard globally exactly once, in AppModule', () => {
    const registrations = collectAppGuards(appModule).filter(
      ({ guard }) => guard === GroupMemberGuard
    )

    expect(registrations).to.deep.equal([
      { module: 'AppModule', guard: GroupMemberGuard }
    ])
  })

  it('runs GroupMemberGuard after JwtAuthGuard', () => {
    // 전역 Guard는 등록 순서대로 실행되며 GroupMemberGuard는 request.user가 필요합니다.
    const guards = collectAppGuards(appModule).map(({ guard }) => guard)
    const jwtIndex = guards.indexOf(JwtAuthGuard)

    expect(jwtIndex).to.not.equal(-1)
    expect(guards.indexOf(GroupMemberGuard)).to.be.greaterThan(jwtIndex)
  })

  it('imports RolesModule in AppModule for the GroupMemberGuard dependency', () => {
    expect(Reflect.getMetadata('imports', appModule)).to.include(RolesModule)
  })
})
