# R-bindings-r66 — handoff (data only, HELD)

Files: `rebind_builder.py` (pure builder), `check_rebind.py` (FAKE controls), this file. Design and
evidence: `../r66-binding-implementation.md`, `../r66-binding-evidence/`.

Known references (reference data, not current observations): M = D commit a53d8130…bd4f, tree
19ec21dd…5a51, lane plan 18c063cb…f5ed, wrapper 43f990f2…1148 and map b4bd1f92…01db in
`M-native-a53d8130-v2`, 1655 map files, capsule 94a04ab1…2f98, R51 seal e093e789…51d2 (bound to D).

Future observed bindings: everything for R, plus dev2/test2 facts, tool pins, the original
authority/native acceptances, operator python, binding path, the kit root and manifest, the window,
and MI's identifier and recovery choice.

M bootstrap: `m_references.bootstrap_authority` is a static reference (path + sha256 84df4083…ba163 of
`M-bootstrap-a53d8130-v5.gate-accepted.json`) from Root's retained record, available as the phase-M
`originals.authority` input. The builder does not read or validate it. Current native qualification
(still UNKNOWN) and the actual R bootstrap remain separate.

Call budget (F7, open): the SRD t1.ptr.za exception allows at most 16 TOTAL test2 context calls; M and R
prepasses need 16 each (0/16 used). Only one M qualification fits; full M+R execution admission is HELD
pending the User's decision on Root's proposed 32-total ask (not adopted). No reset by phase, kit,
attempt or window; no meter added. See `../r66-admission-draft.md`.

Run the builder only offline:

```
/usr/bin/python3 -I -S -B <this dir>/rebind_builder.py plan [RECORD.json]
/usr/bin/python3 -I -S -B <this dir>/check_rebind.py
```

Kit pins (R66 repair round). `EXPECTED_M_MANIFEST` = c02f15e4c6904a38b03f6a78ad1ba2f75a525e764c0b95f53a8752488e1fc4eb is
checked before any kit member is executed. The default plan executes only own authority.py and the
assembled literal header after the fixed M manifest check. assemble.py executes only for phase-R
regeneration, after the same checks. A record's `kit.m_manifest_sha256` must equal it. Vectors and
`admission_proposed` are emitted only when `kit.m_manifest_sha256` and `kit.manifest_sha256` are both
present and match: phase M means the current M manifest, phase R the computed UNESTABLISHED R
derivative manifest that Root accepts after reviewing its bytes. `kit.root`: Phase M: a staged copy of
the reviewed M kit whose manifest SHA equals EXPECTED_M_MANIFEST; phase R: the NEW R kit directory
holding the computed derivative. Root preseal review verifies the actual named root bytes match
kit.manifest_sha256; this pure builder does not read kit.root. That preseal pin is not the final
sealed runtime-packet manifest, which comes after the vectors and MI approval. The binding proposal
stays separately labelled.

Limits, stated, not guarded: the map file count is catalogued only in its exact named count-field
contexts and may legitimately stay the same for R; there is no global bare-number scan, so a new
uncatalogued count context needs the next catalogue check. `canon()` and `ALIAS_OR_MALFORMED` are
lexical only; physical alias exclusion belongs to the later held-FD, Source and operator validation.

Neither command creates an R, writes a file, or releases an operator command. Vectors in the output are
labelled UNADMITTED_NOT_RELEASED_DO_NOT_RUN. A digest-shaped input proves nothing by itself; Root/MI
evidence review and MI's go happen outside this builder. All seven gates stay UNESTABLISHED.
