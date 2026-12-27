#!/usr/bin/env bun
/** Operator-only entry. The ordinary driver never imports this transport. */
import { checkBuildInputs } from '../ci-run.ts'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { archiveCommit, preparationEnv, readCheckedFile, treeDigest } from './context.ts'
import { collabFailureReason, requireRefreshableCodex } from './collab1-remote.ts'
import { COLLAB_RECOVERY_REFUSALS, commitModules, fullCommit, makePlan, planningRefusalReason } from './plan.ts'
import { collabKitInputs, collectCollab, readCollabEvidence, remoteDirectory, startCollab, type Transfer } from './collab1.ts'
import { saveJson } from './scheduler.ts'

export function operatorTransport(): Transfer {
  return { async call(argv, input) {
    // Only tools/HOME and the operator's existing SSH agent socket. No model
    // credentials or SendEnv options; ssh's pinned config remains authoritative.
    const child = Bun.spawn(argv, { env: { ...preparationEnv(process.env.HOME!), SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }, stdin: input ?? 'ignore', stdout: 'pipe', stderr: 'ignore' })
    return { text: await new Response(child.stdout).text(), code: await child.exited }
  } }
}
// Tests inject a small committed source; the CLI always uses this module's repo.
// A supplied suffix fixes the remote name so a caller can bind it before launch;
// it is checked before any output, archive or transfer effect.
export async function runCollabPart(argv: string[], transfer: Transfer = operatorTransport(), _sourceRepo = resolve(import.meta.dir, '../..'), suffix?: string): Promise<number> {
  let commit = '', output = '', reason = 'invalid arguments', outcome = 'FAIL'
  try {
    if (suffix !== undefined && !/^[a-f0-9]{16}$/.test(suffix)) throw new Error('invalid arguments')
    commit = fullCommit(argv[0] ?? '')
    if (argv[1] !== '--output' || !argv[2] || argv.length > 4 || argv[3] && argv[3] !== '--resume') throw new Error('invalid arguments')
    output = resolve(argv[2])
    const { HOME, CODEX_HOME } = process.env
    const inputs = checkBuildInputs({ HOME, CODEX_HOME }, _sourceRepo, output, join(output, 'collab1-upload'), import.meta.dir)
    if (!inputs.ok) throw new Error(inputs.reason)
    mkdirSync(output, { recursive: true, mode: 0o700 })
    const path = join(output, 'collab1-state.json'), stage = join(output, 'collab1-upload')
    let record: { commit: string; remote: string; phase: string; treeHash: string }
    const saved: typeof record | undefined = existsSync(path) ? JSON.parse(readCheckedFile(path).toString()) : undefined
    if (saved?.phase === 'unlaunched') throw new Error(COLLAB_RECOVERY_REFUSALS.unlaunched)
    if (argv[3] === '--resume') {
      if (saved === undefined) throw new Error(COLLAB_RECOVERY_REFUSALS.noRun)
      record = saved
      if (treeDigest(join(output, 'collab1-upload/tree')) !== record.treeHash) throw new Error('collab1 archived tree changed')
      if (record.commit !== commit || !/^cscb-sched-lanes\/[a-f0-9]{40}-[a-f0-9]{16}$/.test(record.remote) ||
          !record.remote.startsWith(`cscb-sched-lanes/${commit}-`) ||
          suffix !== undefined && record.remote !== remoteDirectory(commit, suffix)) throw new Error('collab1 resume identity differs')
    } else {
      if (!existsSync(path) && existsSync(stage)) throw new Error(COLLAB_RECOVERY_REFUSALS.orphanUpload)
      if (existsSync(path) || existsSync(join(output, 'collab1'))) throw new Error('collab1 already started; use --resume, never rerun')
      mkdirSync(stage)
      const tree = archiveCommit(_sourceRepo, commit, stage)
      const kit = join(stage, 'kit'), stageKit = collabKitInputs(tree, kit)
      const treeHash = treeDigest(tree)
      requireRefreshableCodex(await commitModules(tree))
      stageKit()
      record = { commit, remote: remoteDirectory(commit, suffix ?? randomBytes(8).toString('hex')), phase: 'unlaunched', treeHash }
      saveJson(path, record)
      await startCollab(transfer, record.remote, readCheckedFile(join(stage, 'commit.tar')), kit, commit, () => {
        record.phase = 'starting'; saveJson(path, record)
      })
      record.phase = 'started'; saveJson(path, record)
    }
    const manifest = await collectCollab(transfer, record.remote, output)
    if (manifest.commit !== commit) throw new Error('collab1 returned another commit')
    const tree = join(output, 'collab1-upload/tree'), modules = await commitModules(tree)
    const plan = makePlan(tree, modules, { commit, parts: ['codex'], latest: '0.0.0', model: '', aiModel: '', baseUrl: '' })
    const checked = await readCollabEvidence(output, plan, modules, tree)
    outcome = manifest.outcome === 'PASS' && checked.problems.length === 0 ? 'PASS' : 'FAIL'
    reason = outcome === 'PASS' ? 'Codex evidence validated' : collabFailureReason(manifest.heavySite, 'operator')
    record.phase = 'collected'; saveJson(path, record)
  } catch (error) {
    reason = planningRefusalReason(error) ?? 'collab1 preparation or transfer failed'
    if (output) {
      try { saveJson(join(output, 'collab1-failure.json'), { commit, outcome: 'FAIL', reason }) }
      catch { reason += '; failure report could not be saved' }
    }
  }
  process.stdout.write(`SCHED-LANES-COLLAB1 ${outcome} ${commit || 'invalid'} ${reason}\n`)
  return outcome === 'PASS' ? 0 : 1
}
if (import.meta.main) process.exit(await runCollabPart(process.argv.slice(2)))
