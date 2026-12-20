/** AD-only investigation B. Never starts CSCB or reads a terminal. */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

if (!existsSync('/etc/cscb-ci-image')) { console.error('busy-kill-resume requires the CI image'); process.exit(2) }

const { retryAdRead } = await import('./ad-read-retry.ts')
const proof = await import('./busy-kill-resume-proof.ts')
const [root, binary, work, stubDir] = process.argv.slice(2)
if (!root || !binary || !work || !stubDir || resolve(root) !== process.env.SCENARIO_ROOT) throw new Error('invalid scenario arguments')
const pkg = process.env.CSCB_PKG_DIR!
const { createAdSettingsReader, adGraceMs } = await import(join(pkg, 'src/ad-settings.ts'))
const { Client } = await import(Bun.resolveSync('agent-director', pkg))
const client = await Client.create() // Candidate-overlay RC client, same resolution as busy-send-driver.
const caller = randomUUID() // Fixed across this run; each Message has a fresh ID.
const summary = join(root, 'kill-resume-summary.tsv')
writeFileSync(summary, 'iteration\twatch_delay_ms\tkill_offset_ms\tactual_kill_offset_ms\taccepted_class\tclassification\tfinal_get_delivery\thook_start_ms\thook_exit_ms\twatch_registered_ms\twake_mtime_changes\tpre_force_takeins\tforce_result\tpost_force_get_delivery\tpost_force_takeins\tdetail\n')
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const sleepUntil = async (at: number) => { const remaining = at - performance.now(); if (remaining > 0) await Bun.sleep(remaining) }
function rows(path: string): any[] {
  if (!existsSync(path)) return []
  const text = readFileSync(path, 'utf8')
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
}
let failed = false
try {
  for (let index = 0; index < proof.KILL_RESUME_ITERATIONS; index++) {
    const iteration = index + 1, delay = proof.watchDelayMs(index), instance = `cscb_t73_${iteration}`
    const file = join(root, `kill-resume-${iteration}.jsonl`), statFile = join(root, `kill-resume-${iteration}-wake-stat.jsonl`)
    const stop = join(root, `kill-resume-${iteration}.stat-stop`), ready = join(root, `kill-resume-${iteration}.stat-ready`)
    writeFileSync(file, '')
    const record = (event: string, fields: Record<string, unknown>) => appendFileSync(file, JSON.stringify({ at_ms: Date.now(), event, iteration, ...fields }) + '\n')
    let acceptedClass = 'not-submitted', lastAnswer: any = null, observer: ReturnType<typeof Bun.spawn> | undefined
    async function ad(verb: string, args: string[] = [], deadline = Infinity) {
      // Harness reads only, matching scenario.sh's ad_capture policy. Keep
      // every attempt in evidence. Timed consumers pass their absolute
      // deadline; expired replies are diagnostic only, never observations.
      return retryAdRead(verb, async () => {
        const started = performance.now(), at = Date.now()
        if (started >= deadline) return { answer: null, completed: started, late: true }
        const child = Bun.spawn([binary!, verb, ...args], { stdout: 'pipe', stderr: 'pipe', timeout: 35_000 })
        const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
        const completed = performance.now()
        let answer: any
        try { answer = JSON.parse(stdout) } catch { answer = null }
        // Preserve reply bytes, including the final LF; parsed answer is only a convenience.
        const late = completed > deadline
        record('ad', { verb, args, started_at_ms: at, elapsed_ms: completed - started, code, stdout, stderr, answer, late })
        if (late) return { answer: null, completed, late: true }
        let errorName: unknown
        try { errorName = JSON.parse(stderr).err_name } catch { /* Not a retryable envelope. */ }
        if (code !== 0 || answer === null) throw Object.assign(
          new Error(`${verb} failed (exit ${code}); see verbatim reply`), { err_name: code !== 0 ? errorName : undefined })
        return { answer, completed }
      }, error => (error as { err_name?: unknown })?.err_name === 'ErrStoreBusy', deadline,
      () => ({ answer: null, completed: performance.now(), late: true }),
      { now: () => performance.now(), sleep: ms => Bun.sleep(ms) })
    }
    const identity = ['--instance-id', instance]
    const watches = () => rows(join(stubDir!, 'stub-claude-watches.jsonl')).filter(r => r.instance_id === instance)
    function checkWatch(watch: any, expectedDelay: number) {
      const args = rows(join(stubDir!, 'stub-claude-launches.jsonl')).filter(r => r.instance_id === instance).at(-1)?.argv
      if (!Array.isArray(args)) throw new Error('launch settings evidence missing')
      proof.assertKillResumeWatchRoute(watch, args)
      if (watch.delay_ms !== expectedDelay) throw new Error('watch delay differs from requested sweep')
      return watch
    }
    const records = (session: string) => rows(join(stubDir!, `stub-claude-hooks.${session}.jsonl`)).filter(r => r.instance_id === instance)
    async function until(label: string, fn: (deadline: number) => Promise<any>) {
      const deadline = performance.now() + 30_000
      do {
        const value = await fn(deadline)
        if (performance.now() > deadline) break
        if (value) return value
        await Bun.sleep(Math.min(50, Math.max(0, deadline - performance.now())))
      } while (performance.now() < deadline)
      throw new Error(label)
    }
    async function killAndReconcile() {
      const killed = await ad('kill', identity)
      if (typeof killed.answer.kill_sent !== 'boolean') throw new Error('kill has no kill_sent')
      // real-recovery.sh's bounded live-row sequence, without CSCB stop/start.
      for (let attempt = 1; attempt <= 4; attempt++) {
        if (attempt === 4) { await ad('kill', identity); await Bun.sleep(5000) }
        const status = (await ad('status', identity)).answer
        if (status.state === 'pending') {
          const reader = createAdSettingsReader({ home: () => process.env.HOME, log: () => {} })
          if (reader.read().kind !== 'accepted') throw new Error('cannot establish pending grace')
          const start = Date.parse(status.launch_started_at), grace = adGraceMs(reader.valuesInEffect())
          if (!Number.isFinite(start) || !Number.isFinite(grace)) throw new Error('invalid pending grace')
          const seconds = Math.max(0, Math.ceil((start + grace - Date.now()) / 1000))
          if (seconds > 300) throw new Error('pending grace exceeds fixture bound')
          if (seconds) await Bun.sleep(seconds * 1000)
        }
        await ad('find-missing')
        const row = (await ad('status', identity)).answer
        if (row.state === 'missing') return
        if (row.state === 'ended') throw new Error('kill ended the row instead of the required missing route')
        if (attempt < 3) await Bun.sleep(5000)
      }
      throw new Error('killed row remains live; operator inspection required')
    }
    try {
      record('iteration', { instance, watch_delay_ms: delay, kill_offset_ms: proof.KILL_RESUME_KILL_OFFSET_MS, caller_uuid: caller })
      // Fresh launches use D=0. On resume legacy watches register D ms after
      // SessionStart; matcher watches register at setup and delay first poll D ms.
      writeFileSync(join(stubDir!, 'stub-claude-watch-delay-ms'), '0\n')
      await ad('spawn', [...identity, '--agent', 'claude', '--delivery', 'busy_send', '--cwd', work!,
        '--tmux-session-name', instance, '--no-pre-trust', '--relay-mode', 'on', '--label', 'tag_prompt=1'])
      const initial = await until('stub never reported waiting/covered with a wake path', async deadline => {
        const reply = await ad('get', identity, deadline)
        if (reply.late) return false
        const row = reply.answer, watch = watches().at(-1)
        return row.state === 'waiting' && row.busy_send === 'covered' && row.session_id && watch?.session_id === row.session_id && watch
      })
      checkWatch(initial, 0)
      const session = initial.session_id, control = join(stubDir!, `stub-claude-hooks.${session}`)
      const seed = `test-73 foreground turn ${iteration} ${randomUUID()}`
      await ad('send-keys', [...identity, '--text', seed, '--send-mode', 'wait_turn', '--confirmed-delivery=true',
        '--caller-uuid', caller, '--delivery-request-id', `t73-seed/${randomUUID()}`])
      await until('seed never entered its busy turn', async deadline => {
        const reply = await ad('get', identity, deadline)
        if (reply.late) return false
        const row = reply.answer
        const submissions = records(session).filter(r => r.command === 'submitted' && r.text_hash === hash(seed))
        return row.state === 'working' && proof.isConsumedKillResumeTake(submissions, { pid: initial.pid, session })
      })
      appendFileSync(control, 'receipt-only\n') // Real native receipt, no Stop: foreground turn stays open.
      await until('seed receipt-only barrier not reached', async () => records(session).some(r => r.command === 'receipt-only' && r.pid === initial.pid))
      const busy = (await ad('get', identity)).answer
      if (busy.state !== 'working' || busy.busy_send !== 'covered') throw new Error('foreground turn is not covered/busy')
      const request = `t73-held/${iteration}/${randomUUID()}`, text = `test-73 unique held ${request}`, textHash = hash(text)
      record('busy', { instance, session, pid: initial.pid, wake_path: initial.path, text, text_sha256: textHash, caller_uuid: caller, delivery_request_id: request })
      const accepted = await ad('send-keys', [...identity, '--text', text, '--send-mode', 'wait_turn', '--confirmed-delivery=true',
        '--caller-uuid', caller, '--delivery-request-id', request])
      acceptedClass = accepted.answer.class ?? 'absent'
      if (acceptedClass !== 'held' || accepted.answer.final !== false || accepted.answer.caller_uuid !== caller
        || accepted.answer.request_id !== request || accepted.answer.instance_id !== instance) throw new Error('busy send was not accepted as its own Held pair')
      await sleepUntil(accepted.completed + proof.KILL_RESUME_KILL_OFFSET_MS)
      const actualKillOffset = performance.now() - accepted.completed
      record('kill-offset', { requested_ms: proof.KILL_RESUME_KILL_OFFSET_MS, actual_ms: actualKillOffset })
      await killAndReconcile()
      if (records(session).some(r => r.pid === initial.pid && r.event === 'Stop')) throw new Error('old launch ended its foreground turn before kill')
      writeFileSync(join(stubDir!, 'stub-claude-watch-delay-ms'), `${delay}\n`)
      observer = Bun.spawn([process.execPath, join(import.meta.dir, 'busy-kill-resume-stat.ts'),
        join(process.env.HOME!, '.config/agent-director/launch'), statFile, stop, ready], { stdout: 'ignore', stderr: 'inherit' })
      await until('10 ms stat observer not ready', async () => existsSync(ready))
      const resumed = await ad('resume', [...identity, '--delivery', 'busy_send'])
      let launch: { pid: number; token: string; session: string } | undefined, newWatch: any, receipted = false
      const takes = () => records(session).filter(r => r.command === 'submitted' && r.text_hash === textHash)
      async function observe(origin: number, duration: number, phase: string) {
        const deadline = origin + duration
        let answer: any = null, observedTakes: any[] = [], changes: any[] = []
        for (let sample = 0; sample <= duration / proof.KILL_RESUME_POLL_MS; sample++) {
          const at = origin + sample * proof.KILL_RESUME_POLL_MS
          if (at >= deadline) break
          await sleepUntil(at)
          if (performance.now() >= deadline) break
          const delivery = await ad('get-delivery', ['--caller-uuid', caller, '--delivery-request-id', request], deadline)
          if (delivery.late) break
          const watch = newWatch ?? watches().find(r => r.pid !== initial.pid)
          let observedLaunch = launch
          if (watch) {
            const newWatch = watch // validate the candidate before publishing it
            checkWatch(newWatch, delay)
            if (newWatch.session_id !== session || newWatch.path === initial.path
              || !resolve(newWatch.path).startsWith(join(process.env.HOME!, '.config/agent-director/launch') + '/')) throw new Error('resume did not own a new same-session wake path')
            if (!observedLaunch) {
              const reply = await ad('get', identity, deadline)
              if (reply.late) break
              const row = reply.answer
              if (['waiting', 'working'].includes(row.state) && row.session_id === session && row.busy_send === 'covered') {
                observedLaunch = { pid: newWatch.pid, token: basename(dirname(newWatch.path)), session }
                record('new-launch-reported', { ...observedLaunch, watch: newWatch, row })
              }
            }
          }
          const currentTakes = takes()
          const currentChanges = rows(statFile).filter(r => r.path === watch?.path && r.event === 'mtime-change')
          if (performance.now() > deadline) { record('late-sample', { phase, sample }); break }
          // Publish only a whole in-window sample. The final verdict uses
          // these frozen arrays, never a fresh read after the window closes.
          launch = observedLaunch; newWatch = watch
          answer = lastAnswer = delivery.answer; observedTakes = currentTakes; changes = currentChanges
          record('take-in', { phase, sample, takes: currentTakes, consumed: proof.isConsumedKillResumeTake(currentTakes, launch) })
          if (!receipted && proof.isConsumedKillResumeTake(currentTakes, launch)) {
            appendFileSync(control, `receipt:${textHash}\n`); receipted = true
          }
          if (observer!.exitCode !== null) throw new Error('stat observer ended before observation window')
        }
        // Never begin diagnostic force early merely because the last
        // scheduled in-window sample has completed.
        await sleepUntil(deadline)
        return { answer, takes: observedTakes, changes, launch, watch: newWatch }
      }
      const before = await observe(resumed.completed, proof.KILL_RESUME_OBSERVE_MS, 'before-force')
      const beforeForceAnswer = before.answer, beforeForceTakes = before.takes, changes = before.changes
      const classification = proof.classifyKillResume(beforeForceAnswer, beforeForceTakes, before.launch, changes, before.watch?.watch_registered_ms)
      // Force is diagnostic only. It can never repair the original verdict.
      failed ||= classification !== 'delivered-new-launch'
      record('classification-before-force', { classification, answer: beforeForceAnswer, takes: beforeForceTakes,
        consumed: proof.isConsumedKillResumeTake(beforeForceTakes, launch),
        watch: newWatch, wake_mtime_changes: changes, class: beforeForceAnswer?.result?.class,
        reason: beforeForceAnswer?.result?.reason, wait_reason: beforeForceAnswer?.result?.wait?.reason })
      let force: any = null
      let postForceTakes = beforeForceTakes
      if (beforeForceAnswer?.lookup === 'found' && beforeForceAnswer.result?.final === false) {
        const at = Date.now()
        force = await client.forceDelivery({ instance_id: instance }) // Once, RC client; no send/new pair.
        record('force-delivery', { started_at_ms: at, answer: force, json: JSON.stringify(force) })
        const after = await observe(performance.now(), proof.KILL_RESUME_FORCE_OBSERVE_MS, 'after-force')
        postForceTakes = after.takes; lastAnswer = after.answer
      }
      record('post-force', { force_result: force, answer: lastAnswer, takes: postForceTakes,
        consumed: proof.isConsumedKillResumeTake(postForceTakes, launch) })
      writeFileSync(stop, '')
      if (await observer.exited !== 0) throw new Error('stat observer failed')
      observer = undefined
      await killAndReconcile()
      const detail = { class: beforeForceAnswer?.result?.class, reason: beforeForceAnswer?.result?.reason,
        wait_reason: beforeForceAnswer?.result?.wait?.reason, launch, watch_route: newWatch?.route,
        pre_force_consumed: proof.isConsumedKillResumeTake(beforeForceTakes, before.launch),
        post_force_consumed: proof.isConsumedKillResumeTake(postForceTakes, launch) }
      appendFileSync(summary, [iteration, delay, proof.KILL_RESUME_KILL_OFFSET_MS, actualKillOffset, acceptedClass,
        classification, JSON.stringify(beforeForceAnswer), newWatch?.hook_start_ms ?? '', newWatch?.hook_exit_ms ?? '',
        newWatch?.watch_registered_ms ?? '', JSON.stringify(changes), JSON.stringify(beforeForceTakes), JSON.stringify(force),
        JSON.stringify(lastAnswer), JSON.stringify(postForceTakes), JSON.stringify(detail)].join('\t') + '\n')
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'unreadable fixture failure'
      record('other', { detail, final_answer: lastAnswer })
      appendFileSync(summary, [iteration, delay, proof.KILL_RESUME_KILL_OFFSET_MS, '', acceptedClass, 'other', JSON.stringify(lastAnswer),
        '', '', '', '[]', '[]', 'null', 'null', '[]', JSON.stringify(detail)].join('\t') + '\n')
      throw error // A failed lifecycle call is not permission to launch more agents.
    } finally {
      if (observer) { writeFileSync(stop, ''); await observer.exited }
    }
  }
} finally { client.close() }
// TODO LEG_B_CSCB_IN_LOOP: add only after the MI requests it from Leg A evidence.
if (failed) throw new Error('Leg A lacked delivery before force; retain evidence, never relax the verdict')
console.log(`recorded: kill-resume Leg A passed ${proof.KILL_RESUME_ITERATIONS} iterations`)
