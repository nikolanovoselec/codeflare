#!/bin/sh
# Boost only the thread that execs Pi. On Linux exec preserves the policy
# and PID, while reset-on-fork keeps helpers and new workers at normal nice.
# Leave explicit scheduling alone; limited containers must still start.
prefer_input() {
    # /proc reports SCHED_OTHER as policy 0, and nice 0 as priority 120.
    /usr/bin/awk '
        $1 == "policy" { normal = ($3 == 0) }
        $1 == "prio"   { default_nice = ($3 == 120) }
        END { exit !(normal && default_nice) }
    ' "/proc/$$/sched" || return 0
    /usr/bin/chrt --other --reset-on-fork --pid 0 "$$" || return 0
    /usr/bin/renice -n -5 -p "$$" || return 0
}
prefer_input >/dev/null 2>&1
exec "$@"
