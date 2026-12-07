#!/usr/bin/env bash
# scripts/upload-sounds.sh のテスト。`pnpm test:scripts`（verify:checks）から走る。
# 一時ディレクトリへスクリプトと偽の音源を置き、PATH の先頭の偽の pnpm で wrangler を差し替えて、
# Cloudflare に触れずに組み立てる引数（バケット・--remote/--local・--env）だけを確かめる。
# 最後に、スクリプトが選ぶバケット名が apps/worker/wrangler.jsonc の解決結果と一致することを確かめる。
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${here}/.." && pwd)"
failures=0
ok() { echo "ok - $1"; }
ng() {
  echo "not ok - $1" >&2
  failures=$((failures + 1))
}

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
tree="${work}/repo"
mkdir -p "${tree}/scripts" "${tree}/apps/worker" "${tree}/assets/sounds" "${work}/bin"
cp "${here}/upload-sounds.sh" "${tree}/scripts/"
touch "${tree}/assets/sounds/a.mp3" "${tree}/assets/sounds/b.mp3" "${tree}/assets/sounds/.DS_Store"

# Fake pnpm: logs one line per call (arguments joined by spaces).
# `r2 bucket list` prints FAKE_BUCKETS and exits with FAKE_LIST_EXIT.
cat >"${work}/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"${FAKE_LOG}"
case "$*" in
  *"r2 bucket list"*)
    printf '%s\n' "${FAKE_BUCKETS-}"
    exit "${FAKE_LIST_EXIT:-0}"
    ;;
esac
EOF
chmod +x "${work}/bin/pnpm"

existing=$'name: hell-ict-sounds\ncreation_date: x\nname: hell-company-sounds'

# Runs the script with the fake pnpm. Sets $out, $code and $log.
#   $1.. env assignments (KEY=VALUE), then `--`, then script arguments.
run_upload() {
  local envs=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    envs+=("$1")
    shift
  done
  shift
  : >"${work}/log"
  set +e
  out="$(env -u CLOUDFLARE_ENV PATH="${work}/bin:${PATH}" FAKE_LOG="${work}/log" \
    FAKE_BUCKETS="${existing}" ${envs[@]+"${envs[@]}"} \
    bash "${tree}/scripts/upload-sounds.sh" "$@" 2>&1)"
  code=$?
  set -e
  log="$(cat "${work}/log")"
}

# Expects success and the exact wrangler calls.
expect_calls() { # $1 description, $2 expected log; then run_upload arguments
  local desc="$1" want="$2"
  shift 2
  run_upload "$@"
  if [ "${code}" = 0 ] && [ "${log}" = "${want}" ]; then
    ok "${desc}"
  else
    ng "${desc}（終了コード ${code}、呼び出し:
${log}
出力: ${out}）"
  fi
}

# Expects a failure with the given exit code and text, and no wrangler call at all
# (or only the calls given in $4).
expect_stop() { # $1 description, $2 exit code, $3 text, $4 expected log; then run_upload arguments
  local desc="$1" want="$2" text="$3" want_log="$4"
  shift 4
  run_upload "$@"
  if [ "${code}" = "${want}" ] && grep -qF -- "${text}" <<<"${out}" && [ "${log}" = "${want_log}" ]; then
    ok "${desc}"
  else
    ng "${desc}（終了コード ${code}、呼び出し:
${log}
出力: ${out}）"
  fi
}

puts() { # $1 bucket, $2 target, $3 env arg
  printf 'exec wrangler r2 object put %s/a.mp3 --file %s/assets/sounds/a.mp3 --content-type audio/mpeg %s %s\n' \
    "$1" "${tree}" "$2" "$3"
  printf 'exec wrangler r2 object put %s/b.mp3 --file %s/assets/sounds/b.mp3 --content-type audio/mpeg %s %s' \
    "$1" "${tree}" "$2" "$3"
}

# --- 指定なしは今どおり地獄のICT（hell-ict-sounds、--remote）
expect_calls "指定なしは hell-ict-sounds へ --remote で入れる" \
  "exec wrangler r2 bucket list --env=
$(puts hell-ict-sounds --remote --env=)" --
expect_calls "--remote だけでも同じ" \
  "exec wrangler r2 bucket list --env=
$(puts hell-ict-sounds --remote --env=)" -- --remote
expect_calls "空の引数は指定なしと同じ" \
  "exec wrangler r2 bucket list --env=
$(puts hell-ict-sounds --remote --env=)" -- ""
expect_calls "--local は一覧も作成も呼ばずローカルR2へ入れる" \
  "$(puts hell-ict-sounds --local --env=)" -- --local

# --- 体験版（hell-company）
expect_calls "--env hell-company は hell-company-sounds へ入れ、wrangler にも同じ env を渡す" \
  "exec wrangler r2 bucket list --env=hell-company
$(puts hell-company-sounds --remote --env=hell-company)" -- --env hell-company
expect_calls "--env=hell-company の形も同じ" \
  "exec wrangler r2 bucket list --env=hell-company
$(puts hell-company-sounds --remote --env=hell-company)" -- --env=hell-company
expect_calls "--local と --env はどちらの順でもよい" \
  "$(puts hell-company-sounds --local --env=hell-company)" -- --env hell-company --local
expect_calls "--local を先に書いてもよい" \
  "$(puts hell-company-sounds --local --env=hell-company)" -- --local --env hell-company
expect_calls "体験版のバケットが無ければ、その env で作ってから入れる" \
  "exec wrangler r2 bucket list --env=hell-company
exec wrangler r2 bucket create hell-company-sounds --env=hell-company
$(puts hell-company-sounds --remote --env=hell-company)" \
  FAKE_BUCKETS="name: hell-ict-sounds" -- --env hell-company
expect_calls "似た名前のバケットがあっても、無いものとして作る" \
  "exec wrangler r2 bucket list --env=
exec wrangler r2 bucket create hell-ict-sounds --env=
$(puts hell-ict-sounds --remote --env=)" \
  FAKE_BUCKETS="name: hell-ict-sounds-old" --

# --- CLOUDFLARE_ENV（wrangler と同じく --env が優先する）
expect_calls "CLOUDFLARE_ENV=hell-company だけなら体験版へ入れる" \
  "exec wrangler r2 bucket list --env=hell-company
$(puts hell-company-sounds --remote --env=hell-company)" CLOUDFLARE_ENV=hell-company --
expect_calls "CLOUDFLARE_ENV があっても --env= が優先し、地獄のICTへ入れる" \
  "exec wrangler r2 bucket list --env=
$(puts hell-ict-sounds --remote --env=)" CLOUDFLARE_ENV=hell-company -- --env=
expect_calls "CLOUDFLARE_ENV が空なら指定なしと同じ" \
  "exec wrangler r2 bucket list --env=
$(puts hell-ict-sounds --remote --env=)" CLOUDFLARE_ENV= --

# --- 止まるとき（wrangler を1回も呼ばない）
expect_stop "存在しない env は止まる" 2 "env 'hell-ict' は無い" "" -- --env hell-ict
expect_stop "大文字違いの env も止まる" 2 "env 'Hell-Company' は無い" "" -- --env Hell-Company
expect_stop "CLOUDFLARE_ENV が存在しない env なら止まる" 2 "env 'staging' は無い" "" CLOUDFLARE_ENV=staging --
expect_stop "--env の値が無ければ止まる" 2 "使い方" "" -- --env
expect_stop "知らない引数は止まる" 2 "使い方" "" -- --env hell-company --dry-run
expect_stop "一覧が取れなければ作成も投入もしない" 1 "R2バケットの一覧を取得できない" \
  "exec wrangler r2 bucket list --env=hell-company" FAKE_LIST_EXIT=1 -- --env hell-company

# --- バケット名が wrangler.jsonc の解決結果（SOUNDS の bucket_name）と一致する
config_bucket() {
  (cd "${repo_root}/apps/worker" && node -e '
    const { unstable_readConfig } = require("wrangler");
    const c = unstable_readConfig({ config: "wrangler.jsonc", env: process.argv[1] });
    const b = c.r2_buckets.find((r) => r.binding === "SOUNDS");
    process.stdout.write(b ? b.bucket_name : "");
  ' "$1")
}
for env_name in "" hell-company; do
  run_upload -- --local "--env=${env_name}"
  got="$(sed -n 's|^exec wrangler r2 object put \([^/]*\)/a.mp3 .*|\1|p' <<<"${log}")"
  want="$(config_bucket "${env_name}")"
  if [ -n "${want}" ] && [ "${got}" = "${want}" ]; then
    ok "env '${env_name}' のバケットが wrangler.jsonc と一致（${want}）"
  else
    ng "env '${env_name}' のバケットが wrangler.jsonc と食い違う（スクリプト ${got}、設定 ${want}）"
  fi
done

if [ "${failures}" -gt 0 ]; then
  echo "${failures} failure(s)" >&2
  exit 1
fi
echo "all upload-sounds tests passed"
