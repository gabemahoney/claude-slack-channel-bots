import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  AGENT_DELIVERY_RC_VERSION, AGENT_DELIVERY_VERSION, BUSY_SEND_AD_CANDIDATE_VERSION, PRE_AGENT_DELIVERY_AD_VERSION,
} from './test-helpers/agent-director-versions.ts'
import { CI_AD_CLIENT_VERSION, CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

const TEMPLATE = resolve(import.meta.dir, '../scripts/ad-gate/template')
const FLOOR_PARTS = AGENT_DELIVERY_VERSION.split('.').map(Number)
const LATER_MINOR = `${FLOOR_PARTS[0]}.${FLOOR_PARTS[1] + 2}.1`
const LATER_MAJOR = `${FLOOR_PARTS[0] + 1}.0.0`
const THREE_DIGIT_MINOR = `${FLOOR_PARTS[0]}.${FLOOR_PARTS[1] + 81}.0`
// Outer children should finish in milliseconds; this bounds a broken setup or
// accidental entry into the real hold loop within Bun's default test timeout.
const CHILD_TIMEOUT_MS = 3_000
const OUTPUT_LIMIT = 1024 * 1024

interface FixtureOptions {
  version?: string
  oldClient?: boolean
  binaryMode?: 'delivery' | 'stdout-limit' | 'stderr-limit' | 'nonzero' | 'reply'
  reply?: string
  legacyResult?: unknown
  legacyReject?: boolean
  binaryPath?: 'absent' | 'relative'
}
interface Event { kind: string; [key: string]: unknown }
interface ChildReply { status: number | null; code?: string; throws?: boolean; stdout?: string }

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(options: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ad-gate-filter-'))
  roots.push(root)
  const home = join(root, 'home')
  const work = join(root, 'work with spaces; literal $(no-shell)')
  const stub = join(root, 'stub')
  const clientDir = join(root, 'pinned-client')
  const trace = join(root, 'trace.jsonl')
  const environment = join(root, 'binary-environment.json')
  const executable = join(root, 'inert binary')
  for (const dir of [home, work, stub, join(clientDir, 'dist')]) mkdirSync(dir, { recursive: true })
  const childExtras = { BUN_RUNTIME_TRANSPILER_CACHE_PATH:'0', FILTER_ENV_MARKER:'ad-gate-fixture' }
  const expectedEnv = hostSafeChildEnv(home, {tools:[], extras:{...childExtras, SLACK_STATE_DIR:join(home, 'state')}})
  const binaryPath = options.binaryPath === 'absent' ? '' : options.binaryPath === 'relative'
    ? 'relative-binary' : executable
  const config = {
    version: AGENT_DELIVERY_VERSION, oldClient: false, binaryMode: 'delivery', ...options,
    binaryPath, trace, work, stub, environment, expectedEnv,
  }
  writeFileSync(join(root, 'fixture.json'), JSON.stringify(config))
  writeFileSync(join(clientDir, 'package.json'), JSON.stringify({
    type: 'module', version: options.oldClient ? PRE_AGENT_DELIVERY_AD_VERSION : CI_AD_CLIENT_VERSION,
  }))
  // This staged client models the old serializer: unknown delivery is dropped
  // even if a caller adds it. It never discovers a binary or loads the real client.
  writeFileSync(join(clientDir, 'dist/index.js'), `
    import { appendFileSync, readFileSync, existsSync } from 'node:fs';
    import { spawnSync } from 'node:child_process';
    const c = JSON.parse(readFileSync(${JSON.stringify(join(root, 'fixture.json'))}, 'utf8'));
    const record = event => appendFileSync(c.trace, JSON.stringify(event) + '\\n');
    export const Client = { async create() {
      record({kind:'create'});
      let reads = 0;
      return {
        binaryVersion:c.version, binaryPath:c.binaryPath,
        async spawn(params) {
          record({kind:'client-spawn', params});
          if (c.legacyReject) throw new Error('private-client-detail');
          if (Object.hasOwn(c, 'legacyResult')) return c.legacyResult;
          const args = ['spawn', '--cwd', params.cwd, '--agent', params.agent,
            '--relay-mode', params.relay_mode, ...params.label.flatMap(l => ['--label', l])];
          if (!c.oldClient && params.delivery !== undefined) args.push('--delivery', params.delivery);
          const r = spawnSync(c.binaryPath, args, {encoding:'utf8', timeout:1000});
          if (r.error || r.status !== 0) throw new Error(r.stderr || 'inert binary failed');
          return JSON.parse(r.stdout);
        },
        async get(params) {
          record({kind:'get', params});
          if (++reads === 1) return {state:'waiting'};
          if (!existsSync(c.stub + '/fire-permission')) throw new Error('permission not fired');
          return {state:'check_permission', permission_requests:[{request_token:'fixture-request',
            tool_name:'Read', delivery:'relayed'}]};
        },
        async list(query) { record({kind:'list', query}); throw new Error('fixture-list-stop'); },
        async kill(params) { record({kind:'kill', params}); },
        close() { record({kind:'close'}); },
      };
    }};
  `)
  writeFileSync(executable, `#!${process.execPath}
    import { appendFileSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
    const c = JSON.parse(readFileSync(${JSON.stringify(join(root, 'fixture.json'))}, 'utf8'));
    const argv = process.argv.slice(2);
    appendFileSync(c.trace, JSON.stringify({kind:'binary', argv}) + '\\n');
    // Record only names and comparisons with fixture-supplied values, never env values.
    writeFileSync(c.environment, JSON.stringify({names:Object.keys(process.env).sort(),
      matches:Object.fromEntries(Object.entries(c.expectedEnv).map(([name, value]) =>
        [name, process.env[name] === value]))}));
    switch (c.binaryMode) {
      case 'stdout-limit': writeSync(1, Buffer.alloc(${OUTPUT_LIMIT + 1}, 'x')); break;
      case 'stderr-limit': writeSync(2, Buffer.alloc(${OUTPUT_LIMIT + 1}, 'x')); break;
      case 'nonzero': writeSync(2, 'private-binary-detail'); process.exit(23); break;
      case 'reply': writeSync(1, c.reply); break;
      default:
        if (c.version !== ${JSON.stringify(PRE_AGENT_DELIVERY_AD_VERSION)} &&
            (argv[argv.indexOf('--delivery') + 1] !== 'busy_send' || !argv.includes('--delivery'))) {
          writeSync(2, 'ErrDeliveryMissing: Claude spawn requires delivery'); process.exit(64);
        }
        writeSync(1, JSON.stringify({instance_id:'filter-row', extra:'discard-me'}));
    }
  `, { mode: 0o755 })
  // Before the fix the helper is absent. Do not stub it: adapter cases must fail,
  // while the independent real-main cases still reach the actual missing-delivery defect.
  const setup = join(root, 'filter-setup.ts')
  if (existsSync(join(TEMPLATE, 'filter-setup.ts'))) {
    writeFileSync(setup, readFileSync(join(TEMPLATE, 'filter-setup.ts')))
  }
  return { root, home, work, stub, clientDir, trace, executable, setup, environment, expectedEnv, childExtras }
}
type Fixture = ReturnType<typeof fixture>

function events(f: Fixture): Event[] {
  return existsSync(f.trace) ? readFileSync(f.trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
}

function run(f: Fixture, script: string, args: string[] = []) {
  const result = runInFakeHome({
    home:f.home, stateDir:join(f.home, 'state'), cwd:f.root, scriptPath:script, args,
    tools:[], noInstall:true, timeoutMs:CHILD_TIMEOUT_MS, env:f.childExtras,
  })
  expect(result.observedHomedir).toBe(f.home)
  return result
}

function expectBinaryEnvironment(f: Fixture) {
  const observed = JSON.parse(readFileSync(f.environment, 'utf8'))
  const names = Object.keys(f.expectedEnv).sort()
  expect(observed.names).toEqual(names)
  expect(observed.matches).toEqual(Object.fromEntries(names.map(name => [name, true])))
  expect(observed.names.filter((name: string) => /^(?:ANTHROPIC_|CI_ANTHROPIC_)|TOKEN/i.test(name))).toEqual([])
}

function spawnThroughAdapter(f: Fixture, timeoutExpression?: string, childReply?: ChildReply) {
  const script = join(f.root, 'adapter-driver.ts')
  writeFileSync(script, `
    import {appendFileSync} from 'node:fs';
    const {spawnFilterRow} = await import(${JSON.stringify(f.setup)});
    const {Client} = await import(${JSON.stringify(join(f.clientDir, 'dist/index.js'))});
    const client = await Client.create();
    const reply = ${JSON.stringify(childReply) ?? 'undefined'};
    const runChild = reply === undefined ? undefined : (command, args, options) => {
      const {shell, stdio, encoding, timeout, killSignal, maxBuffer} = options;
      appendFileSync(${JSON.stringify(f.trace)}, JSON.stringify({kind:'child-operation', command, args,
        optionNames:Object.keys(options).sort(), options:{shell, stdio, encoding, timeout, killSignal, maxBuffer}}) + '\\n');
      if (reply.throws) throw new Error('private-child-detail');
      return {status:reply.status, stdout:reply.stdout ?? 'private-child-detail',
        ...(reply.code ? {error:Object.assign(new Error('private-child-detail'), {code:reply.code})} : {})};
    };
    try {
      const result = await spawnFilterRow(client, ${JSON.stringify(f.work)},
        {timeoutMs:${timeoutExpression ?? 'undefined'}, runChild});
      console.log(JSON.stringify({ok:true, result}));
    } catch (e) { console.log(JSON.stringify({ok:false, message:e.message})); }
    finally { client.close(); }
  `)
  const result = run(f, script)
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
  return JSON.parse(result.payloadStdout)
}

function expectedParams(f: Fixture) {
  return { cwd: f.work, agent: 'claude', relay_mode: 'on', label: ['service=cscb', 'persona=adgate'] }
}
function expectedArgv(f: Fixture, modern = true) {
  return ['spawn', '--cwd', f.work, '--agent', 'claude', '--relay-mode', 'on',
    '--label', 'service=cscb', '--label', 'persona=adgate', ...(modern ? ['--delivery', 'busy_send'] : [])]
}

function expectedChildOperation(f: Fixture, timeout = 30_000): Event {
  const options = {shell:false, stdio:['ignore', 'pipe', 'pipe'], encoding:'utf8',
    timeout, killSignal:'SIGKILL', maxBuffer:OUTPUT_LIMIT}
  return {kind:'child-operation', command:f.executable, args:expectedArgv(f),
    optionNames:Object.keys(options).sort(), options}
}

describe('AD gate filter setup adapter', () => {
  test('import is inert without a client package, binary discovery or launch', () => {
    const f = fixture()
    // Copy only the helper into a directory with no pinned client. The child's
    // PATH is empty; a dependency on discovery or Client.create cannot succeed.
    const isolated = join(f.root, 'import-only')
    mkdirSync(isolated)
    if (existsSync(f.setup)) writeFileSync(join(isolated, 'filter-setup.ts'), readFileSync(f.setup))
    const script = join(f.root, 'import-driver.ts')
    writeFileSync(script, `
      const m = await import(${JSON.stringify(join(isolated, 'filter-setup.ts'))});
      console.log(JSON.stringify([m.FILTER_DELIVERY_FLOOR, m.FILTER_SPAWN_TIMEOUT_MS,
        m.FILTER_SPAWN_MAX_OUTPUT_BYTES, typeof m.spawnFilterRow, typeof m.filterRequiresDelivery]));
    `)
    const r = run(f, script)
    expect({status:r.status, stderr:r.stderr}).toEqual({status:0, stderr:''})
    expect(JSON.parse(r.payloadStdout)).toEqual([AGENT_DELIVERY_VERSION, 30_000, OUTPUT_LIMIT, 'function', 'function'])
    expect(events(f)).toEqual([])
    expect(readdirSync(f.home)).toEqual([])
  })

  test.each([
    [PRE_AGENT_DELIVERY_AD_VERSION, false], [AGENT_DELIVERY_VERSION, true],
    [LATER_MINOR, true], [LATER_MAJOR, true], [THREE_DIGIT_MINOR, true],
    [`${FLOOR_PARTS[0]}.${FLOOR_PARTS[1] - 10}.999`, false],
    [`${FLOOR_PARTS[0]}.${FLOOR_PARTS[1]}.1`, true],
    [`${Number.MAX_SAFE_INTEGER}.0.0`, true],
    // A published X.Y.Z-rc.N counts as its release X.Y.Z, as CSCB's feature gates do.
    [CI_AD_RUNTIME_VERSION, true], [AGENT_DELIVERY_RC_VERSION, true],
    [`${AGENT_DELIVERY_VERSION}-rc.0`, true], [`${LATER_MINOR}-rc.12`, true],
    [`${PRE_AGENT_DELIVERY_AD_VERSION}-rc.1`, false],
  ] as const)('delivery capability compares %s numerically: %s', async (version, expected) => {
    const { filterRequiresDelivery } = await import(join(TEMPLATE, 'filter-setup.ts'))
    expect(filterRequiresDelivery(version)).toBe(expected)
  })

  test.each([
    '', 'private-version-detail', ` ${AGENT_DELIVERY_VERSION}`, `${AGENT_DELIVERY_VERSION}\n`,
    `v${AGENT_DELIVERY_VERSION}`, `${AGENT_DELIVERY_VERSION}+build`,
    `0${AGENT_DELIVERY_VERSION}`, `${FLOOR_PARTS[0]}.0${FLOOR_PARTS[1]}.0`,
    `${FLOOR_PARTS[0]}.${FLOOR_PARTS[1]}.00`, `${FLOOR_PARTS[0]}.${FLOOR_PARTS[1]}`,
    `${Number.MAX_SAFE_INTEGER + 1}.0.0`, `0.${Number.MAX_SAFE_INTEGER + 1}.0`,
    `0.0.${Number.MAX_SAFE_INTEGER + 1}`,
    // Unapproved prereleases and build suffixes: only a published -rc.N passes.
    `${AGENT_DELIVERY_VERSION}-beta.1`, BUSY_SEND_AD_CANDIDATE_VERSION, `${AGENT_DELIVERY_VERSION}-rc`,
    `${AGENT_DELIVERY_VERSION}-RC.1`, `${AGENT_DELIVERY_VERSION}-rc.01`, `${AGENT_DELIVERY_RC_VERSION}.1`,
    `${CI_AD_RUNTIME_VERSION}+build.5`, `${CI_AD_RUNTIME_VERSION}\n`,
  ])('invalid version %j is refused before either launch path', async version => {
    const { filterRequiresDelivery } = await import(join(TEMPLATE, 'filter-setup.ts'))
    expect(() => filterRequiresDelivery(version)).toThrow('filter setup: candidate binary version must be X.Y.Z or X.Y.Z-rc.N')
    const f = fixture({ version })
    expect(spawnThroughAdapter(f)).toEqual({ok:false, message:'filter setup: candidate binary version must be X.Y.Z or X.Y.Z-rc.N'})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'close'}])
  })

  test("the filter's version pattern is ad-client-check.sh's VERSION_RE, with no pinned rc named", async () => {
    const { AD_RELEASE_VERSION_SOURCE } = await import(join(TEMPLATE, 'filter-setup.ts'))
    const check = readFileSync(resolve(import.meta.dir, '../docker/ad-client-check.sh'), 'utf8')
    expect(/^VERSION_RE='([^']+)'$/m.exec(check)?.[1]).toBe(AD_RELEASE_VERSION_SOURCE)
    expect(readFileSync(join(TEMPLATE, 'filter-setup.ts'), 'utf8')).not.toContain(CI_AD_RUNTIME_VERSION)
  })

  test('modern spawn takes the pinned rc candidate with delivery', () => {
    const f = fixture({ version: CI_AD_RUNTIME_VERSION })
    expect(spawnThroughAdapter(f)).toEqual({ok:true, result:{instance_id:'filter-row'}})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'binary', argv:expectedArgv(f)}, {kind:'close'}])
  })

  test.each([false, true])('modern spawn uses the resolved absolute binary once (old serializer: %s)', oldClient => {
    const f = fixture({ oldClient, version: LATER_MINOR })
    expect(spawnThroughAdapter(f)).toEqual({ok:true, result:{instance_id:'filter-row'}})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'binary', argv:expectedArgv(f)}, {kind:'close'}])
    expectBinaryEnvironment(f)
  })

  test('legacy spawn calls the pinned client exactly once without delivery and projects the result', () => {
    const f = fixture({version:PRE_AGENT_DELIVERY_AD_VERSION, oldClient:true})
    expect(spawnThroughAdapter(f)).toEqual({ok:true, result:{instance_id:'filter-row'}})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'client-spawn', params:expectedParams(f)},
      {kind:'binary', argv:expectedArgv(f, false)}, {kind:'close'}])
  })

  test('legacy setup needs no absolute binary path when the pinned client returns its row', () => {
    const f = fixture({version:PRE_AGENT_DELIVERY_AD_VERSION, binaryPath:'relative',
      legacyResult:{instance_id:'legacy-row', extra:'discard-me'}})
    expect(spawnThroughAdapter(f, undefined, {status:null, throws:true})).toEqual({ok:true, result:{instance_id:'legacy-row'}})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'client-spawn', params:expectedParams(f)}, {kind:'close'}])
  })

  test.each(['0', '-1', '0.5', 'Number.NaN', 'Infinity', String(Number.MAX_SAFE_INTEGER + 1), "'1'", 'null'])(
    'invalid timeout %s refuses modern and legacy paths before launch', timeout => {
      for (const version of [AGENT_DELIVERY_VERSION, PRE_AGENT_DELIVERY_AD_VERSION]) {
        const f = fixture({version})
        expect(spawnThroughAdapter(f, timeout)).toEqual({ok:false, message:'filter setup: spawn timeout must be a positive safe integer'})
        expect(events(f)).toEqual([{kind:'create'}, {kind:'close'}])
      }
    },
  )

  test.each(['absent', 'relative'] as const)('modern %s binary path refuses without client fallback', binaryPath => {
    const f = fixture({binaryPath})
    expect(spawnThroughAdapter(f)).toEqual({ok:false, message:'filter setup: resolved binary path must be absolute'})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'close'}])
  })

  test.each([undefined, 7])('child operation receives exact bounded options (timeout override: %s)', timeout => {
    const f = fixture()
    expect(spawnThroughAdapter(f, timeout?.toString(), {status:0, stdout:'{"instance_id":"filter-row"}'}))
      .toEqual({ok:true, result:{instance_id:'filter-row'}})
    expect(events(f)).toEqual([{kind:'create'}, expectedChildOperation(f, timeout), {kind:'close'}])
  })

  test.each([
    ['timeout before nonzero exit', {code:'ETIMEDOUT', status:23}, 'filter setup: binary spawn timed out'],
    ['output limit before successful exit', {code:'ENOBUFS', status:0}, 'filter setup: binary spawn output exceeded its limit'],
    ['missing executable', {code:'ENOENT', status:null}, 'filter setup: binary spawn could not start'],
    ['other start error', {code:'private-error-code', status:0}, 'filter setup: binary spawn could not start'],
    ['thrown operation', {throws:true, status:null}, 'filter setup: binary spawn could not start'],
    ['termination without exit code', {status:null}, 'filter setup: binary spawn terminated without an exit code'],
    ['nonzero exit before JSON parsing', {status:23}, 'filter setup: binary spawn exited with status 23'],
  ] as const)('injected child %s is sanitized, with no retry or client fallback', (_name, reply, message) => {
    const f = fixture()
    expect(spawnThroughAdapter(f, undefined, reply)).toEqual({ok:false, message})
    expect(events(f)).toEqual([{kind:'create'}, expectedChildOperation(f), {kind:'close'}])
    expect(existsSync(f.environment)).toBe(false) // the seam launched no executable
  })

  test.each(['stdout-limit', 'stderr-limit'] as const)('finite inert child %s is bounded without retry', binaryMode => {
    const f = fixture({binaryMode})
    expect(spawnThroughAdapter(f)).toEqual({ok:false, message:'filter setup: binary spawn output exceeded its limit'})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'binary', argv:expectedArgv(f)}, {kind:'close'}])
  })

  test.each(['private-binary-detail', '{', '{}\n{}'])('malformed JSON %j fails once without echoing child output', reply => {
    const f = fixture({binaryMode:'reply', reply})
    expect(spawnThroughAdapter(f)).toEqual({ok:false, message:'filter setup: binary spawn returned invalid JSON'})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'binary', argv:expectedArgv(f)}, {kind:'close'}])
  })

  test('valid JSON exactly at the output bound succeeds and returns only the ID', () => {
    const envelope = JSON.stringify({instance_id:'filter-row', padding:''})
    const reply = JSON.stringify({instance_id:'filter-row', padding:'x'.repeat(OUTPUT_LIMIT - envelope.length)})
    const f = fixture({binaryMode:'reply', reply})
    expect(spawnThroughAdapter(f)).toEqual({ok:true, result:{instance_id:'filter-row'}})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'binary', argv:expectedArgv(f)}, {kind:'close'}])
  })

  // Wrap each JSON value as one argument; a bare [] is an empty argument tuple.
  test.each([null, [], 'private-binary-detail', {}, {instance_id:''}, {instance_id:' \t\n'}, {instance_id:7}]
    .map(result => [result] as const))(
    'invalid result %j is rejected identically on modern and legacy paths', result => {
      for (const modern of [true, false]) {
        const f = fixture(modern ? {binaryMode:'reply', reply:JSON.stringify(result)}
          : {version:PRE_AGENT_DELIVERY_AD_VERSION, legacyResult:result})
        expect(spawnThroughAdapter(f)).toEqual({ok:false, message:'filter setup: spawn returned no nonempty instance_id'})
        expect(events(f)).toEqual([{kind:'create'}, modern
          ? {kind:'binary', argv:expectedArgv(f)} : {kind:'client-spawn', params:expectedParams(f)}, {kind:'close'}])
      }
    },
  )

  test('legacy client rejection is sanitized with no binary retry or path switch', () => {
    const f = fixture({version:PRE_AGENT_DELIVERY_AD_VERSION, legacyReject:true})
    expect(spawnThroughAdapter(f)).toEqual({ok:false, message:'filter setup: client spawn failed'})
    expect(events(f)).toEqual([{kind:'create'}, {kind:'client-spawn', params:expectedParams(f)}, {kind:'close'}])
  })
})

describe('real filter-regression entry through the pinned client', () => {
  function stageMain(f: Fixture) {
    const source = readFileSync(join(TEMPLATE, 'filter-regression.ts'), 'utf8')
    const fixedClientPath = '/test-repo/node_modules/agent-director'
    expect(source.split(fixedClientPath)).toHaveLength(2)
    const main = join(f.root, 'filter-regression.ts')
    // No logic extraction or rewritten spawn: only the image's fixed package
    // location moves. The helper, if present, was copied byte-for-byte above.
    writeFileSync(main, source.replace(fixedClientPath, f.clientDir))
    return run(f, main, [f.stub, f.work])
  }

  test.each([
    ['modern client', LATER_MINOR, false, true],
    ['delivery-dropping old client', LATER_MINOR, true, true],
    ['legacy binary preservation control', PRE_AGENT_DELIVERY_AD_VERSION, true, false],
  ] as const)('%s: exact setup argv, get/list query and kill/close cleanup', (_label, version, oldClient, modern) => {
    const f = fixture({version, oldClient})
    const r = stageMain(f)
    expect(r.status).toBe(1) // the list sentinel deliberately aborts before the 75-second hold
    expect(r.stderr).toBe('')
    expect(r.payloadStdout).toContain('FILTER-REGRESSION FAIL: setup: Error: fixture-list-stop')
    expect(events(f)).toEqual([{kind:'create'},
      ...(!modern ? [{kind:'client-spawn', params:expectedParams(f)}] : []),
      {kind:'binary', argv:expectedArgv(f, modern)},
      {kind:'get', params:{instance_id:'filter-row'}}, {kind:'get', params:{instance_id:'filter-row'}},
      {kind:'list', query:{state:['check_permission'], label:['service=cscb']}},
      {kind:'kill', params:{instance_id:'filter-row'}}, {kind:'close'}])
    expect(existsSync(join(f.stub, 'fire-permission'))).toBe(true)
    expect(existsSync(join(f.stub, 'kill-hook'))).toBe(false)
    expectBinaryEnvironment(f)
  })

  test('modern setup failure keeps the main error framing and closes without retry or a fabricated kill', () => {
    const f = fixture({binaryMode:'nonzero', oldClient:true})
    const r = stageMain(f)
    expect(r.status).toBe(1)
    expect(r.stderr).toBe('')
    expect(r.payloadStdout).toContain('FILTER-REGRESSION FAIL: setup: Error: filter setup: binary spawn exited with status 23')
    expect(r.payloadStdout).not.toContain('private-binary-detail')
    expect(events(f)).toEqual([{kind:'create'}, {kind:'binary', argv:expectedArgv(f)}, {kind:'close'}])
  })
})
