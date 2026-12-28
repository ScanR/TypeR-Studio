#!/usr/bin/env bash
# Run the two applications in separate cgroups. No elevated access, install
# or changes to the session's own controllers. systemd removes the scope.
set -euo pipefail
if [[ $# -lt 1 ]]; then
  echo "Usage: bash benchmarks/linux.sh node benchmarks/suite.cjs 3 reports/linux" >&2
  exit 2
fi
exec systemd-run --user --scope -q -p Delegate=yes bash -ec '
subtree=$(sed -n "s/^0:://p" /proc/self/cgroup)
if [[ "$subtree" != /*.scope ]]; then
  echo "This benchmark needs a delegated cgroup v2 scope" >&2
  exit 1
fi
group=/sys/fs/cgroup$subtree
mkdir "$group/runner"
echo $$ > "$group/runner/cgroup.procs"
echo "+memory" > "$group/cgroup.subtree_control"
export TYPER_BENCH_CGROUP="$group"
exec "$@"
' typer-bench "$@"
