FROM ubuntu:22.04
COPY ubuntu-apt-install.sh /opt/cscb-ci/ubuntu-apt-install.sh
COPY mirror.py verify.py run-scenario.sh /opt/apt-failover/
# A real good-mirror control bootstraps the fixture's only prerequisite.
RUN set -eu; \
    sha256sum /opt/cscb-ci/ubuntu-apt-install.sh; \
    mkdir -p /tmp/apt-control; \
    started=$(date +%s); \
    if CSCB_APT_MIRRORS=http://archive.ubuntu.com/ubuntu \
       CSCB_APT_UPDATE_SECONDS=60 CSCB_APT_INSTALL_SECONDS=90 \
       CSCB_APT_LOCAL_SECONDS=30 CSCB_APT_TOTAL_SECONDS=270 \
       CSCB_APT_STALL_SECONDS=180 CSCB_APT_STALL_BYTES=262144 CSCB_APT_HTTP_SECONDS=10 \
       timeout -k 5s 285s bash /opt/cscb-ci/ubuntu-apt-install.sh \
       install --no-install-recommends python3 > /tmp/apt-control/helper.log 2>&1; \
       then status=0; else status=$?; fi; \
    elapsed=$(($(date +%s) - started)); \
    cat /tmp/apt-control/helper.log; \
    test "$status" -eq 0; \
    python3 /opt/apt-failover/verify.py control "$elapsed" 60 90 30 --logs /tmp/apt-control
# 404 falls through to the silent endpoint; two bounded updates must time out.
RUN bash /opt/apt-failover/run-scenario.sh rotation
# Both update and a distinct package install must finish within attempt 1.
RUN bash /opt/apt-failover/run-scenario.sh per-file
CMD ["/bin/true"]
