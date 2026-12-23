#!/bin/bash
# Local-only trials. The host owner checks the login bind, restores private
# tmpfs files and acknowledges each trial on a log-driver=none attachment.
set -euo pipefail
[[ -e /etc/cscb-ci-image && -f /run/codex-login/auth.json ]] || exit 2
[[ "${CODEX_TEST_MODEL:-}" =~ ^[A-Za-z0-9._:/-]+$ ]] || exit 64
[[ -n "${CODEX_HOST_CONFIG_KEYS:-}" ]] || exit 64
# Cross-check the host's login-free probe in the actual job as the driver user.
[[ "$#" == 17 && "$1" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 64
image_id=$1
actual="$(gosu testuser bash /opt/cscb-ci/install-real-codex.sh --verify /opt/codex/0.179.0/codex)"
[[ -n "$actual" && "$actual" == "$2" ]] || exit 1
shift 2
printf 'recorded: native Codex %s\nrecorded: codex-model %s\n' "$actual" "$CODEX_TEST_MODEL"
[[ "$#" == 15 ]] || exit 64
gosu testuser bun /ci-live/lib/codex-login-bridge.ts wait /tmp
# On both success and failure, an active or uncertain writer prevents sealing.
trap 'gosu testuser bun /ci-live/lib/codex-login-bridge.ts seal /tmp || exit 2' EXIT
gosu testuser bun install /opt/cscb-ci/package.tgz > /tmp/real-agent-install.log 2>&1
gosu testuser bun -e 'try { const { decodeCodexHostConfigKeys } = await import("/test-repo/node_modules/claude-slack-channel-bots/src/codex-config-keys.ts"); decodeCodexHostConfigKeys(process.env.CODEX_HOST_CONFIG_KEYS) } catch { console.error("FAIL: Codex host config key projection is missing or invalid"); process.exit(64) }'
gosu testuser /opt/agent-director/check/ad-client-check.sh --package /test-repo/node_modules/claude-slack-channel-bots
declare -A seen
failed=0
for spec in "$@"; do
    IFS=: read -r script trial extra <<< "$spec"
    [[ -z "${extra:-}" && "$trial" =~ ^[123]$ ]] || exit 64
    case "$script" in
        real-agent/test-111-fmk-real-codex-ai-ac11.sh|real-agent/test-112-fmk-real-codex-ai-ac12.sh|real-agent/test-115-fmk-real-codex-ai-ac15.sh|real-agent/test-120-fmk-real-codex-ai-ac20.sh|real-agent/test-206-fmk-real-codex-ai-ac106.sh) ;;
        *) exit 64 ;;
    esac
    [[ -z "${seen[$spec]:-}" ]] || exit 64
    seen[$spec]=1
    status=0
    # Capture both streams privately. Neither a per-trial log nor the output
    # of an unverified driver goes to Docker's logging service.
    python3 - "$script" "$trial" "$CODEX_TEST_MODEL" "$image_id" "$actual" <<'PY' || status=$?
import json,subprocess,sys
script,trial,model,image_id,actual=sys.argv[1:]
install=json.loads(actual)
child=subprocess.Popen(['gosu','testuser','env','REAL_AGENT_TRIAL='+trial,'bash','/tests/'+script],
    stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
limit=8*1024**2
data=child.stdout.read(limit+1)
if len(data)>limit:
    child.kill()
    child.wait()
    sys.exit(2)
rc=child.wait()
text=data.decode('utf-8')
lines=text.split('\n')
# Refuse a forged boundary and require the same ordered proof as the host.
if any(line.startswith('real-agent-result') for line in lines): sys.exit(2)
# A marker can only refuse a trial, even beside a forged successful summary.
# No captured bytes leave this process on the diagnostic path.
stops=[line for line in lines if line.startswith('recorded: codex-stop')]
stop_words=('turn-failed','bound','oracle','cscb','ad','lifecycle','cleanup')
stop_status=None
if stops:
    if len(stops)!=1: sys.exit(2)
    for index,word in enumerate(stop_words):
        if stops[0]=='recorded: codex-stop '+word: stop_status=80+index
    if stop_status is None: sys.exit(2)
auth=[line for line in lines if line.startswith('recorded: codex-auth')]
proof=subprocess.run(['gosu','testuser','bun','/opt/cscb-ci/codex-auth-evidence.ts',script,trial],
    input='\n'.join(auth).encode(),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
if stop_status is not None: sys.exit(stop_status)
if proof.returncode!=0: sys.exit(2)
def unique(prefix):
    values=[line[len(prefix):].strip() for line in lines if line.startswith(prefix)]
    if len(values)!=1: raise ValueError()
    return values[0]
def unique_members(pairs):
    obj=dict(pairs)
    if len(obj)!=len(pairs): raise ValueError()
    return obj
duplicate=None
usage=None
valid=False
try:
    duplicate=int(unique('duplicates:'))
    if duplicate<0: raise ValueError()
    usage=json.loads(unique('tokens:'),object_pairs_hook=unique_members)
    if not isinstance(usage,dict) or set(usage)!={'input','output','cache_read','cache_creation'}: raise ValueError()
    if any(type(n) is not int or n<0 for n in usage.values()) or usage['input']+usage['output']<=0: raise ValueError()
    if [line for line in lines if line.startswith('recorded: codex-native')]!=['recorded: codex-native '+actual]: raise ValueError()
    if unique('recorded: codex-model ')!=model: raise ValueError()
    if unique('recorded: codex-completed ')!='true': raise ValueError()

    valid=True
except (ValueError,TypeError):
    pass
result={'agent':'codex','completed':valid,'script':script,'trial':int(trial),'version':install['version'],
        'codexNative':{'imageId':image_id,'install':install},'model':model,'exit':int(rc),
        'reported':valid,'duplicates':duplicate,'tokens':usage}
print(text,end='' if text.endswith('\n') else '\n')
print('real-agent-result: '+json.dumps(result,separators=(',',':')))

if rc!=0 or not valid: sys.exit(1)
PY
    # The Python status selects literals only; never interpolate driver text.
    stop=
    case "$status" in
        80) stop=turn-failed ;; 81) stop=bound ;; 82) stop=oracle ;;
        83) stop=cscb ;; 84) stop=ad ;; 85) stop=lifecycle ;; 86) stop=cleanup ;;
    esac
    if [[ -n "$stop" ]]; then
        printf 'cscb-trial-stop %s %s\ncscb-trial-end %s\n' "$spec" "$stop" "$spec" >&2
        exit 1
    fi
    # No next consumer until the host scanned this trial with every secret
    # observed so far and verified its finished writer. Never pass stdin on.
    if (( status > 1 )); then exit 2; fi
    # Only the wrapper writes this fence. On each pipe every byte from
    # this trial precedes its end record, regardless of delivery order.
    printf 'cscb-trial-end %s\n' "$spec" >&2
    IFS= read -r ack && [[ $ack == next ]] || exit 2
    if (( status )); then failed=1; fi
done
exit "$failed"
