// MI-only build entry. This file is never executed on the development host.
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {parseAdPins, checkLatestAd, fetchReleasedAd, compareBaseAdRecord,
  formatAdCheckError} from '/repo/scripts/lib/ad-latest.ts';

export async function publicProvenance() {
  const parsed = parseAdPins({
    dockerfile: readFileSync('/repo/docker/Dockerfile.test.base', 'utf8'),
    packageJson: readFileSync('/repo/package.json', 'utf8'),
    lockfile: readFileSync('/repo/bun.lock', 'utf8'),
  });
  if (!parsed.ok) throw new Error(formatAdCheckError(parsed.error));
  const started = new Date().toISOString();
  const result = await checkLatestAd(parsed.value, {fetchAd: fetchReleasedAd, clock: {
    now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>),
  }});
  if (!result.ok) throw new Error(formatAdCheckError(result.error));
  const base = compareBaseAdRecord(parsed.value,
    readFileSync('/opt/agent-director/client/release.json'));
  if (!base.ok) throw new Error(formatAdCheckError(base.error));
  return {pins: parsed.value, publicEvidence: result.value, base: base.value,
    started, finished: new Date().toISOString()};
}

export function requireDigest(bytes: Uint8Array, expected: string) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== expected) throw new Error('actual-file digest mismatch');
  return digest;
}

function file(path: string) {
  if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) throw new Error('nonregular provenance input');
  return readFileSync(path);
}

function run(argv: string[], env: Record<string, string>) {
  const result = spawnSync(argv[0]!, argv.slice(1), {env, cwd: '/', encoding: 'utf8', timeout: 120_000, maxBuffer: 1_048_576});
  if (result.error || result.status !== 0) throw new Error('actual executable/checker refused');
  return result.stdout;
}

export async function ordered<P, B>(publicCheck: () => Promise<P>, bytesCheck: (p: P) => Promise<B>,
  persist: (p: P, b: B) => void) {
  const p = await publicCheck();
  const b = await bytesCheck(p);
  persist(p, b);
}

async function actualBytes(publicResult: Awaited<ReturnType<typeof publicProvenance>>) {
  const {pins} = publicResult;
  const record = JSON.parse(file('/opt/agent-director/client/release.json').toString());
  if (record.candidate_overlay !== undefined && record.candidate_overlay !== false) throw new Error('candidate overlay refused');
  const paths = {
    binary: '/opt/agent-director/bin/agent-director', admin: '/opt/agent-director/admin/agent-director-admin',
    installer: '/opt/agent-director/install/install.sh', client: record.client_tarball as string,
  };
  const expectedHashes: Record<string, string> = {
    binary: pins.binarySha256, admin: pins.adminSha256, installer: pins.installerSha256,
    client: pins.clientTarballSha256,
  };
  const hashes = Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, requireDigest(file(path), expectedHashes[key]!)]));
  const home = mkdtempSync('/tmp/m-bootstrap-');
  for (const name of ['tmp', 'cache', 'state']) mkdirSync(`${home}/${name}`, {mode: 0o700});
  const imagePath = process.env.PATH;
  if (!imagePath || imagePath.split(':').some(p => !p.startsWith('/'))) throw new Error('image PATH invalid');
  const env = {HOME: home, XDG_CONFIG_HOME: `${home}/.config`, XDG_CACHE_HOME: `${home}/cache`,
    SLACK_STATE_DIR: `${home}/state`, TMPDIR: `${home}/tmp`,
    PATH: imagePath, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8'};
  if (run(['bash', '-c', 'command -v agent-director'], env).trim() !== paths.binary ||
      spawnSync('bash', ['-c', 'command -v agent-director-admin'], {env}).status !== 1) throw new Error('PATH identity refused');
  const versions: Record<string, unknown> = {};
  for (const key of ['binary', 'admin'] as const) {
    const value = JSON.parse(run([paths[key], 'version'], env));
    if (value.version !== pins.version || value.commit !== pins.commit) throw new Error('actual version/commit mismatch');
    versions[key] = {version: value.version, commit: value.commit};
  }
  // This archived checker verifies tarball equality, exports, client floor,
  // actual binary and Client.create(), without any CSCB dependency install.
  requireDigest(file('/opt/agent-director/check/ad-client-check.sh'),
    createHash('sha256').update(file('/repo/docker/ad-client-check.sh')).digest('hex'));
  const client = '/root/.bun/install/global/node_modules/agent-director';
  const pkg = JSON.parse(file(`${client}/package.json`).toString());
  if (pkg.name !== 'agent-director' || pkg.version !== pins.clientVersion) throw new Error('actual client package mismatch');
  const clientProof = run(['bash', '/repo/docker/ad-client-check.sh', '--client', client], env).trim();
  // The --client form checks the client's floor. Read CSCB's literal exports
  // without loading their application dependency closure before installation.
  const floorSource = file('/repo/src/ad-version-gate.ts').toString();
  for (const name of ['PHASE1_FLOOR_VERSION', 'AGENT_DELIVERY_FLOOR_VERSION', 'CODEX_BOTS_FLOOR_VERSION']) {
    const matches = [...floorSource.matchAll(new RegExp(`^export const ${name} = '(\\d+\\.\\d+\\.\\d+)'$`, 'gm'))];
    if (matches.length !== 1) throw new Error('invalid CSCB literal floor export');
    const floor = matches[0]![1]!;
    const minimum = floor.split('.').map(Number);
    for (const v of [pins.version, pins.clientVersion]) {
      const actual = v.split('-')[0]!.split('.').map(Number);
      const first = actual.findIndex((part, i) => part !== minimum[i]);
      if (first >= 0 && actual[first]! < minimum[first]!) throw new Error('CSCB floor mismatch');
    }
  }
  const installer = file('/repo/docker/install-real-codex.sh').toString();
  const version = /^version=(\d+\.\d+\.\d+)$/m.exec(installer)?.[1];
  if (!version) throw new Error('archived native pin missing');
  requireDigest(file('/opt/cscb-ci/install-real-codex.sh'), createHash('sha256').update(installer).digest('hex'));
  const native = JSON.parse(run(['bash', '/repo/docker/install-real-codex.sh', '--verify', `/opt/codex/${version}/codex`], env));
  if (native.version !== version) throw new Error('native verifier identity mismatch');
  return {paths, hashes, versions, baseRecordSha256: createHash('sha256').update(file('/opt/agent-director/client/release.json')).digest('hex'),
    client: {name: pkg.name, version: pkg.version,
    floor: JSON.parse(file(`${client}/dist/version-floor.json`).toString()), checker: clientProof}, native};
}

if (import.meta.main) {
  try {
    const nonce = process.env.M_BOOTSTRAP_NONCE;
    if (!nonce || !/^[0-9a-f]{64}$/.test(nonce) || file('/opt/mi/nonce').toString().trim() !== nonce) throw new Error('fresh attempt nonce missing');
    const binding = JSON.parse(file('/opt/mi/build-binding.json').toString());
    if (binding.nonce !== nonce) throw new Error('build binding nonce mismatch');
    requireDigest(file('/opt/expected-source.json'), binding.expected_source_sha256);
    requireDigest(file('/opt/mi/source-map.json'), binding.source_map_sha256);
    requireDigest(file('/tmp/repo.bundle'), binding.bundle_sha256);
    await ordered(publicProvenance, actualBytes, (publicResult, actual) => {
      mkdirSync('/opt/mi/evidence', {recursive: true});
      writeFileSync('/opt/mi/evidence/provenance.json', JSON.stringify({kind: 'REAL_BUILD_PUBLIC_CORE_AND_ACTUAL_BYTES',
        source: JSON.parse(file('/opt/expected-source.json').toString()), nonce, binding, publicResult, actual,
        completed: new Date().toISOString()}, null, 2) + '\n', {flag: 'wx', mode: 0o644});
      console.log(`M-BOOT PROVENANCE PASS nonce=${nonce}`);
    });
  } catch { console.error('M-BOOT PROVENANCE STOP; CSCB install not authorized'); process.exitCode = 1; }
}
