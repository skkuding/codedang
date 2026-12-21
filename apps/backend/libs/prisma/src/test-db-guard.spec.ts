/* eslint-disable @typescript-eslint/naming-convention -- 환경변수 이름(TEST_DATABASE_URL 등)을 그대로 키로 사용 */
import { expect } from 'chai'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  assertSafeTestDatabase,
  isSameDatabaseTarget,
  parseDatabaseTarget,
  readDevelopmentDatabaseUrl,
  TestDatabaseGuardError
} from './test-db-guard'

// 실제 DB에 연결하지 않는 순수 검사이므로 모든 URL은 가짜 값입니다.
const DEV_URL =
  'postgresql://dev-user:dev-secret@127.0.0.1:5433/skkuding?schema=public'
const TEST_URL =
  'postgresql://test-user:test-secret@127.0.0.1:5434/skkuding?schema=public'
const CI_URL =
  'postgresql://ci-user:ci-secret@localhost:5432/skkuding?schema=public'

/** `apps/backend/.env`가 없는 환경(CI)을 나타냅니다. */
const NO_DEV_ENV = Symbol('no development .env')

const guard =
  (env: NodeJS.ProcessEnv, development: string | typeof NO_DEV_ENV = DEV_URL) =>
  () =>
    assertSafeTestDatabase({
      env,
      developmentDatabaseUrl:
        development === NO_DEV_ENV ? undefined : development
    })

describe('test-db-guard', () => {
  describe('parseDatabaseTarget', () => {
    it('should extract host, port and database', () => {
      expect(parseDatabaseTarget(TEST_URL, 'X')).to.deep.equal({
        host: 'loopback',
        port: 5434,
        database: 'skkuding'
      })
    })

    it('should accept postgres:// and default the port to 5432', () => {
      expect(
        parseDatabaseTarget('postgres://u@db.internal/app', 'X')
      ).to.deep.equal({
        host: 'db.internal',
        port: 5432,
        database: 'app'
      })
    })

    for (const host of ['localhost', '127.0.0.1', '[::1]', '[::]', '0.0.0.0']) {
      it(`should normalize ${host} as a loopback host`, () => {
        expect(
          parseDatabaseTarget(`postgresql://u@${host}:5434/skkuding`, 'X').host
        ).to.equal('loopback')
      })
    }

    const invalid: [string, string | undefined][] = [
      ['undefined', undefined],
      ['empty', ''],
      ['blank', '   '],
      ['not a URL', 'not-a-url'],
      ['non-PostgreSQL protocol', 'mysql://u@127.0.0.1:3306/skkuding'],
      ['missing host', 'postgresql://u@/skkuding'],
      ['missing database', 'postgresql://u@127.0.0.1:5434'],
      ['missing database (slash only)', 'postgresql://u@127.0.0.1:5434/'],
      [
        'host override by query',
        'postgresql://u@127.0.0.1:5434/skkuding?host=/tmp'
      ],
      ['nested database path', 'postgresql://u@127.0.0.1:5434/a/b'],
      ['port 0', 'postgresql://u@127.0.0.1:0/skkuding'],
      ['port out of range', 'postgresql://u@127.0.0.1:65536/skkuding']
    ]
    for (const [label, url] of invalid) {
      it(`should reject ${label}`, () => {
        expect(() => parseDatabaseTarget(url, 'TEST_DATABASE_URL')).to.throw(
          TestDatabaseGuardError
        )
      })
    }
  })

  describe('isSameDatabaseTarget', () => {
    const target = (url: string) => parseDatabaseTarget(url, 'X')

    it('should treat localhost and 127.0.0.1 as the same host', () => {
      expect(
        isSameDatabaseTarget(
          target('postgresql://a:1@localhost:5433/skkuding'),
          target('postgres://b:2@127.0.0.1:5433/skkuding?schema=public')
        )
      ).to.be.true
    })

    it('should ignore credentials, query parameters and schema', () => {
      expect(
        isSameDatabaseTarget(
          target('postgresql://a:1@127.0.0.1:5433/skkuding?schema=public'),
          target(
            'postgresql://b:2@127.0.0.1:5433/skkuding?schema=other&sslmode=disable'
          )
        )
      ).to.be.true
    })

    it('should distinguish ports, databases and hosts', () => {
      const base = target(DEV_URL)
      expect(isSameDatabaseTarget(base, target(TEST_URL))).to.be.false
      expect(
        isSameDatabaseTarget(
          base,
          target('postgresql://u@127.0.0.1:5433/other')
        )
      ).to.be.false
      expect(
        isSameDatabaseTarget(
          base,
          target('postgresql://u@db.internal:5433/skkuding')
        )
      ).to.be.false
    })
  })

  describe('assertSafeTestDatabase', () => {
    it('should allow a separated local test database (pnpm test)', () => {
      expect(
        guard({ TEST_DATABASE_URL: TEST_URL, DATABASE_URL: TEST_URL })()
      ).to.deep.equal({ host: 'loopback', port: 5434, database: 'skkuding' })
    })

    it('should allow DATABASE_URL written differently for the same test database', () => {
      expect(
        guard({
          TEST_DATABASE_URL: TEST_URL,
          DATABASE_URL: 'postgres://other:pw@localhost:5434/skkuding'
        })
      ).to.not.throw()
    })

    it('should block when TEST_DATABASE_URL is missing', () => {
      expect(guard({ DATABASE_URL: TEST_URL })).to.throw(
        TestDatabaseGuardError,
        'TEST_DATABASE_URL is not set'
      )
    })

    it('should block a direct mocha run without DATABASE_URL', () => {
      expect(guard({ TEST_DATABASE_URL: TEST_URL })).to.throw(
        TestDatabaseGuardError,
        'DATABASE_URL is not set'
      )
    })

    it('should block when DATABASE_URL points to the development database (set -a; source .env; pnpm exec mocha)', () => {
      // 이전 사고 정황과 같은 구성: .env의 두 값이 그대로 export된 상태
      expect(
        guard({ TEST_DATABASE_URL: TEST_URL, DATABASE_URL: DEV_URL })
      ).to.throw(TestDatabaseGuardError, 'different databases')
    })

    it('should block when TEST_DATABASE_URL points to the development database', () => {
      // pretest는 reset과 같은 DATABASE_URL=$TEST_DATABASE_URL로 검사하므로 두 값이 같은 상태입니다.
      const devAsTest = 'postgresql://x:y@localhost:5433/skkuding'
      expect(
        guard({ TEST_DATABASE_URL: devAsTest, DATABASE_URL: devAsTest })
      ).to.throw(TestDatabaseGuardError, 'local development database')
    })

    it('should not let the isolated flag bypass the development database comparison', () => {
      expect(
        guard({
          TEST_DATABASE_URL: DEV_URL,
          DATABASE_URL: DEV_URL,
          TEST_DATABASE_ISOLATED: 'true'
        })
      ).to.throw(TestDatabaseGuardError, 'local development database')
    })

    it('should block malformed URLs', () => {
      expect(
        guard({
          TEST_DATABASE_URL: 'localhost:5434',
          DATABASE_URL: 'localhost:5434'
        })
      ).to.throw(TestDatabaseGuardError)
      expect(
        guard({ TEST_DATABASE_URL: TEST_URL, DATABASE_URL: 'garbage' })
      ).to.throw(TestDatabaseGuardError)
    })

    it('should block when the development DATABASE_URL in .env is malformed', () => {
      expect(
        guard(
          { TEST_DATABASE_URL: TEST_URL, DATABASE_URL: TEST_URL },
          'garbage'
        )
      ).to.throw(TestDatabaseGuardError)
    })

    it('should allow the disposable CI database with the explicit isolated flag', () => {
      expect(
        guard(
          {
            DATABASE_URL: CI_URL,
            TEST_DATABASE_URL: CI_URL,
            TEST_DATABASE_ISOLATED: 'true'
          },
          NO_DEV_ENV
        )
      ).to.not.throw()
    })

    it('should not skip the checks just because CI=true', () => {
      expect(
        guard(
          { DATABASE_URL: CI_URL, TEST_DATABASE_URL: CI_URL, CI: 'true' },
          NO_DEV_ENV
        )
      ).to.throw(TestDatabaseGuardError, 'TEST_DATABASE_ISOLATED')
      expect(
        guard(
          { TEST_DATABASE_URL: CI_URL, TEST_DATABASE_ISOLATED: 'true' },
          NO_DEV_ENV
        )
      ).to.throw(TestDatabaseGuardError, 'DATABASE_URL is not set')
    })

    it('should never include URLs or credentials in error messages', () => {
      const cases = [
        guard({ TEST_DATABASE_URL: TEST_URL, DATABASE_URL: DEV_URL }),
        guard({ TEST_DATABASE_URL: DEV_URL, DATABASE_URL: DEV_URL }),
        guard({
          TEST_DATABASE_URL: 'mysql://leak-user:leak-secret@h/db',
          DATABASE_URL: TEST_URL
        })
      ]
      for (const run of cases) {
        // expect.fail()이 catch에 잡혀 통과하지 않도록 예외를 꺼내 try 밖에서 검증합니다.
        let error: unknown
        try {
          run()
        } catch (caught) {
          error = caught
        }
        expect(error).to.be.instanceOf(TestDatabaseGuardError)

        const message = (error as Error).message
        for (const secret of [
          'dev-secret',
          'test-secret',
          'leak-secret',
          'dev-user',
          '127.0.0.1',
          '5433',
          '5434',
          'postgresql://'
        ]) {
          expect(message).to.not.include(secret)
        }
      }
    })
  })

  describe('percent-encoded database names', () => {
    // Prisma 6.13은 DB 이름을 디코딩하지 않으므로 `%73kkuding`과 `skkuding`은 서로 다른 DB입니다.
    const ENCODED_DB_URL = 'postgresql://u:p@127.0.0.1:5434/%73kkuding'
    // 사용자 이름·비밀번호의 정상적인 URL 인코딩(@, /)은 비교에 영향을 주지 않아야 합니다.
    const ENCODED_CREDENTIALS_URL =
      'postgresql://u%40ser:p%40ss%2Fword@127.0.0.1:5434/skkuding?schema=public'

    it('should reject a percent-encoded database name', () => {
      expect(() =>
        parseDatabaseTarget(ENCODED_DB_URL, 'TEST_DATABASE_URL')
      ).to.throw(TestDatabaseGuardError, 'percent-encoded database name')
    })

    it('should block a percent-encoded database name in DATABASE_URL or TEST_DATABASE_URL', () => {
      expect(
        guard({ TEST_DATABASE_URL: TEST_URL, DATABASE_URL: ENCODED_DB_URL })
      ).to.throw(TestDatabaseGuardError, 'percent-encoded database name')
      expect(
        guard({
          TEST_DATABASE_URL: ENCODED_DB_URL,
          DATABASE_URL: ENCODED_DB_URL
        })
      ).to.throw(TestDatabaseGuardError, 'percent-encoded database name')
    })

    it('should block a percent-encoded development DATABASE_URL in .env', () => {
      expect(
        guard(
          { TEST_DATABASE_URL: TEST_URL, DATABASE_URL: TEST_URL },
          'postgresql://u:p@127.0.0.1:5433/%73kkuding'
        )
      ).to.throw(TestDatabaseGuardError, 'percent-encoded database name')
    })

    it('should allow URL-encoded credentials with a plain database name', () => {
      expect(parseDatabaseTarget(ENCODED_CREDENTIALS_URL, 'X')).to.deep.equal({
        host: 'loopback',
        port: 5434,
        database: 'skkuding'
      })
      expect(
        guard({
          TEST_DATABASE_URL: ENCODED_CREDENTIALS_URL,
          DATABASE_URL: ENCODED_CREDENTIALS_URL
        })
      ).to.not.throw()
    })
  })

  describe('readDevelopmentDatabaseUrl', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'test-db-guard-'))
    })

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true })
    })

    it('should read DATABASE_URL without loading it into process.env', () => {
      const file = join(dir, '.env')
      writeFileSync(file, `DATABASE_URL="${DEV_URL}"\nTEST_ONLY_GUARD_KEY=1\n`)

      expect(readDevelopmentDatabaseUrl(file)).to.equal(DEV_URL)
      expect(process.env.TEST_ONLY_GUARD_KEY).to.be.undefined
    })

    it('should return undefined when the file or the entry is missing', () => {
      expect(readDevelopmentDatabaseUrl(join(dir, 'missing.env'))).to.be
        .undefined

      const file = join(dir, '.env')
      writeFileSync(file, 'OTHER=1\nDATABASE_URL=\n')
      expect(readDevelopmentDatabaseUrl(file)).to.be.undefined
    })
  })
})
