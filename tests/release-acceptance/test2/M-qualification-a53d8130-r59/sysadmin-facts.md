# Finite current-facts list for sysadmin (test2) — R59

Ask only through existing supported owner access. Any item may be answered
UNESTABLISHED. Please give each answer with the command or interface used and
the observation time. Answers are current observations, not guarantees for a
future interval, and do not admit anything.

Do not send or inspect private config, credentials, environment values,
process environ or cmdline, denied reads, or root permission changes. Do not
give universal or future guarantees (non-replacement, no FD passing, no other
holders). Root plan, payload, review and MI/User authority are not yours.

1. Host binding: test2 hostname and current boot_id.
2. Account: horde exists on test2 with uid and primary gid (as `id` reports).
3. Installed Docker client: physical path that `docker` resolves to for
   horde's normal login PATH, owning package name and version, and the file's
   SHA256.
4. Configured local Docker service: unit name(s), whether socket-activated
   (socket unit and its ListenStream) or listening directly, and whether it is
   rootful or rootless.
5. Public socket identity: socket path, owner/group/mode, and device/inode as
   `stat` shows it.
6. Whether any other Docker endpoint (remote context, TCP listener, proxy
   socket) is configured for horde through supported settings you already
   administer. "UNESTABLISHED" is acceptable; do not read horde's private files.
