"""Retain build provenance in scheduler output, then run unchanged complete Unit."""
import hashlib, json, os, pwd, shutil, subprocess, sys
from pathlib import Path

# This descendant has the Unit filesystem role, never integration admission.
MARKER=Path('/etc/cscb-ci-image')

def require_unit_role():
    try: MARKER.lstat()
    except FileNotFoundError: return
    raise ValueError('Unit-only filesystem required; image marker present')

def verify_proof(data,binding,expected,nonce,source_map_bytes,expected_bytes,bundle):
    if data.get('kind')!='REAL_BUILD_PUBLIC_CORE_AND_ACTUAL_BYTES': raise ValueError('real build proof missing')
    if expected!={'commit':'a53d81300e9abe77d594042b0950b1e81d79bd4f','tree':'19ec21dd7e68c73040abff79cfe7deb8958d5a51'}:
        raise ValueError('wrong expected M/tree')
    if data.get('binding')!=binding or data.get('source')!=expected or binding.get('source')!=expected:
        raise ValueError('proof source/input binding mismatch')
    if data.get('nonce')!=nonce or binding.get('nonce')!=nonce or len(nonce)!=64:
        raise ValueError('proof nonce mismatch')
    for key,raw in [('source_map_sha256',source_map_bytes),('expected_source_sha256',expected_bytes),('bundle_sha256',bundle)]:
        if binding.get(key)!=hashlib.sha256(raw).hexdigest(): raise ValueError('sealed input bytes mismatch')
    public=data.get('publicResult',{})
    if not public.get('publicEvidence') or not public.get('base') or not data.get('actual',{}).get('native'):
        raise ValueError('incomplete build proof')

def run_unit(proof,binding,expected,nonce,source_map,bundle,output,runner=subprocess.run):
    require_unit_role() # Refuse even dangling markers before proof copy or Unit.
    expected_bytes=expected.read_bytes()
    data=json.loads(proof.read_text())
    verify_proof(data,json.loads(binding.read_text()),json.loads(expected_bytes),nonce.read_text().strip(),
        source_map.read_bytes(),expected_bytes,bundle.read_bytes())
    shutil.copyfile(proof,output/'m-bootstrap-provenance.json')
    print('M-BOOT BUILD-PROOF '+json.dumps(data,sort_keys=True),flush=True)
    return runner(['python3','-I','-B','/opt/unit-entry.py','all']).returncode

def main():
    if sys.argv[1:]!=['all']: raise SystemExit('complete Unit required')
    if os.getuid()!=pwd.getpwnam('unit').pw_uid: raise SystemExit('Unit account required')
    # These reads run as unit; unreadable COPY/proof ownership stops before Unit.
    return run_unit(Path('/opt/mi/evidence/provenance.json'),Path('/opt/mi/build-binding.json'),
        Path('/opt/expected-source.json'),Path('/opt/mi/nonce'),Path('/opt/mi/source-map.json'),
        Path('/tmp/repo.bundle'),Path('/out'))

if __name__=='__main__': raise SystemExit(main())
