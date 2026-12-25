/* eslint-disable @typescript-eslint/naming-convention -- 환경변수 이름(TEST_DATABASE_URL 등)을 그대로 키로 사용 */
import { expect } from 'chai'
import { spawnSync } from 'child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'

/**
 * 실제 실행 진입점(.mocharc.json의 require, package.json의 pretest)에서 Guard가 동작하는지
 * 하위 프로세스로 검증합니다.
 *
 * 모든 URL은 존재하지 않는 `.invalid` 호스트이고, reset은 PATH 앞의 stub `prisma`로 대체되므로
 * 실제 DB에 연결하거나 초기화하지 않습니다. 부모 프로세스의 DATABASE_URL 등은 전달하지 않습니다.
 */
const BACKEND_DIR = join(__dirname, '..', '..', '..')

const FIXTURE_URL =
  'postgresql://guard:guard@guard-fixture.invalid:1/guard_fixture'
const SAFE_ENV = {
  TEST_DATABASE_URL: FIXTURE_URL,
  DATABASE_URL: FIXTURE_URL,
  // apps/backend/.env 유무와 관계없이 통과하도록 설정 (.env가 있으면 이 값은 무시되고 개발 DB와 비교됨)
  TEST_DATABASE_ISOLATED: 'true'
}

describe('test-db-guard entrypoints (subprocess)', function () {
  this.timeout(60_000)

  let dir: string
  let marker: string
  let run: (
    command: string,
    args: string[],
    vars: Record<string, string>
  ) => ReturnType<typeof spawnSync>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'test-db-guard-entry-'))
    marker = join(dir, 'marker')

    // reset 대신 실행되어 받은 DATABASE_URL과 인자를 기록하는 stub
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const stub = join(bin, 'prisma')
    writeFileSync(
      stub,
      '#!/bin/sh\nprintf "%s\\n%s\\n" "$DATABASE_URL" "$*" > "$GUARD_MARKER"\n'
    )
    chmodSync(stub, 0o755)

    run = (command, args, vars) => {
      const result = spawnSync(command, args, {
        cwd: BACKEND_DIR,
        encoding: 'utf8',
        timeout: 30_000,
        env: {
          PATH: [
            bin,
            join(BACKEND_DIR, 'node_modules', '.bin'),
            process.env.PATH
          ]
            .filter(Boolean)
            .join(delimiter),
          HOME: process.env.HOME,
          GUARD_MARKER: marker,
          ...vars
        }
      })
      // 실행 실패나 timeout(status null)이 Guard 차단(nonzero exit)으로 오인되지 않도록 합니다.
      expect(result.error, String(result.error)).to.be.undefined
      return result
    }
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  describe('mocha (.mocharc.json require)', () => {
    let sentinel: string

    beforeEach(() => {
      // 로드되는 즉시 marker를 남기는 spec
      sentinel = join(dir, 'sentinel.spec.js')
      writeFileSync(
        sentinel,
        "require('fs').writeFileSync(process.env.GUARD_MARKER, 'loaded')\n" +
          "it('sentinel', () => {})\n"
      )
    })

    const mocha = (vars: Record<string, string>) =>
      run('mocha', ['--config', '.mocharc.json', sentinel], vars)

    const unsafe: [string, Record<string, string>][] = [
      [
        'DATABASE_URL points to a different database',
        {
          TEST_DATABASE_URL: FIXTURE_URL,
          DATABASE_URL:
            'postgresql://guard:guard@guard-fixture.invalid:2/guard_fixture',
          TEST_DATABASE_ISOLATED: 'true'
        }
      ],
      [
        'DATABASE_URL is missing (direct mocha run)',
        { TEST_DATABASE_URL: FIXTURE_URL, TEST_DATABASE_ISOLATED: 'true' }
      ]
    ]
    for (const [label, vars] of unsafe) {
      it(`should exit nonzero without loading specs when ${label}`, () => {
        const result = mocha(vars)

        expect(result.status, String(result.stderr)).to.not.equal(0)
        expect(result.stderr).to.include('Refusing to run tests')
        expect(existsSync(marker)).to.be.false
      })
    }

    it('should load specs with a safe configuration (positive control)', () => {
      const result = mocha(SAFE_ENV)

      expect(result.status, String(result.stderr)).to.equal(0)
      expect(readFileSync(marker, 'utf8')).to.equal('loaded')
    })
  })

  describe('pretest (package.json)', () => {
    const pretest = JSON.parse(
      readFileSync(join(BACKEND_DIR, 'package.json'), 'utf8')
    ).scripts.pretest as string

    // npm/pnpm과 같이 sh -c로 스크립트를 실행합니다.
    const runPretest = (vars: Record<string, string>) =>
      run('sh', ['-c', pretest], vars)

    const unsafe: [string, Record<string, string>][] = [
      ['TEST_DATABASE_URL is missing', { TEST_DATABASE_ISOLATED: 'true' }],
      [
        'TEST_DATABASE_URL is not PostgreSQL',
        {
          TEST_DATABASE_URL: 'mysql://guard:guard@guard-fixture.invalid:1/db',
          TEST_DATABASE_ISOLATED: 'true'
        }
      ]
    ]
    for (const [label, vars] of unsafe) {
      it(`should not run reset when ${label}`, () => {
        const result = runPretest(vars)

        expect(result.status, String(result.stderr)).to.not.equal(0)
        expect(result.stderr).to.include('Refusing to run tests')
        expect(existsSync(marker)).to.be.false
      })
    }

    it('should run reset against TEST_DATABASE_URL with a safe configuration (positive control)', () => {
      const result = runPretest({
        TEST_DATABASE_URL: FIXTURE_URL,
        TEST_DATABASE_ISOLATED: 'true'
      })

      expect(result.status, String(result.stderr)).to.equal(0)
      expect(readFileSync(marker, 'utf8')).to.equal(
        `${FIXTURE_URL}\nmigrate reset --force\n`
      )
    })
  })
})
