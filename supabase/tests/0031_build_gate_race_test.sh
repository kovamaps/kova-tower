#!/usr/bin/env bash
# Two sessions save min_build and latest_build at the same time, each valid against the value it would see alone;
# together they would leave min_build above latest_build. The second must wait for the first and be refused.
# Both orders. Run by run.sh with PGHOST/PGPORT/PGUSER/PGDATABASE pointing at the throwaway cluster, after 0031.
set -euo pipefail
q() { psql -X -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }
saved_min="$(q "select value::text from public.app_config where key = 'min_build'")"
saved_latest="$(q "select value::text from public.app_config where key = 'latest_build'")"
race() { # $1 first statement (held open), $2 second statement, $3 label
    q "update public.app_config set value = '{\"ios\": null, \"android\": null}' where key = 'min_build';
       update public.app_config set value = '{\"ios\": 100, \"android\": null}' where key = 'latest_build';" >/dev/null
    psql -X -q -v ON_ERROR_STOP=1 -c "begin; $1; select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
    local a=$!
    sleep 0.4
    local b_out; b_out="$(psql -X -q -v ON_ERROR_STOP=1 -c "$2" 2>&1 || true)"
    wait "$a" || { echo "FAIL: $3: the first save failed"; exit 1; }
    echo "$b_out" | grep -q "is above latest_build" || { echo "FAIL: $3: the concurrent save was not refused: $b_out"; exit 1; }
    [ "$(q "select coalesce((select value->>'ios' from public.app_config where key = 'min_build')::int <= (select value->>'ios' from public.app_config where key = 'latest_build')::int, true)")" = t ] \
        || { echo "FAIL: $3: min_build ended above latest_build"; exit 1; }
}
race "update public.app_config set value = value || '{\"ios\": 100}' where key = 'min_build'" \
     "update public.app_config set value = value || '{\"ios\": 50}' where key = 'latest_build'" "min first"
race "update public.app_config set value = value || '{\"ios\": 50}' where key = 'latest_build'" \
     "update public.app_config set value = value || '{\"ios\": 100}' where key = 'min_build'" "latest first"
echo "ok - min_build and latest_build saved at once: the second waits for the first and is refused, both orders"
q "update public.app_config set value = '{\"ios\": null, \"android\": null}' where key = 'min_build';
   update public.app_config set value = '$saved_latest' where key = 'latest_build';
   update public.app_config set value = '$saved_min' where key = 'min_build';" >/dev/null
