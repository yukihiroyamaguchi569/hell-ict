#!/usr/bin/env bash
# scripts/lib/deploy-checks.sh のテスト。`pnpm test:scripts`（verify:checks）から走る。
# gh は fetch_ci_runs を差し替えてスタブし、一時gitリポジトリの上で判定を試す。
# デプロイ（build・wrangler deploy）そのものはここでは試さない。
set -euo pipefail

lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/deploy-checks.sh"
failures=0
ok() { echo "ok - $1"; }
ng() {
  echo "not ok - $1" >&2
  failures=$((failures + 1))
}

# --- CIを省略してよいファイルの判定（verify.yml の push の paths と同じ規則）
expect_skippable() {
  if (source "${lib}" && ci_skippable_path "$1"); then ok "省略してよい: $1"; else ng "省略してよい: $1"; fi
}
expect_required() {
  if (source "${lib}" && ci_skippable_path "$1"); then ng "CIが要る: $1"; else ok "CIが要る: $1"; fi
}
expect_skippable "docs/development-harness.md"
expect_skippable "docs/ui/00_共通シェルと通奏低音.md"
expect_skippable "docs/review/a/b.png"
expect_skippable "README.md"
expect_skippable "AGENTS.md"
expect_skippable "docs/materials/stage1.md"
expect_required "apps/web/src/main.ts"
expect_required "apps/web/notes.md"
expect_required "scripts/deploy-prod.sh"
expect_required "package.json"
expect_required "docsx/a.md"

# --- 一時リポジトリ。履歴は c0（検証済み）→ c1 docs → c2 README → c3 教材 → c4 コード
#     → c5 コードをdocsへ移動 → c6 コード
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
repo="${work}/repo"
stub_dir="${work}/runs"
mkdir -p "${stub_dir}"
git init -q -b main "${repo}"
cd "${repo}"

# 手元のグローバルなgitフック（mainへのコミット禁止など）に左右されないよう、フックを切る。
git_commit() {
  git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null commit -q -m "$1"
}
commit_file() {
  mkdir -p "$(dirname "$1")"
  echo "${RANDOM}" >>"$1"
  git add "$1"
  git_commit "$1"
  git rev-parse HEAD
}
stub_runs() { echo "$2" >"${stub_dir}/$1.json"; }
run() { echo "{\"status\":\"$1\",\"conclusion\":\"$2\",\"event\":\"$3\",\"databaseId\":$4}"; }

c0="$(commit_file apps/a.ts)"
c1="$(commit_file docs/note.md)"
c2="$(commit_file README.md)"
c3="$(commit_file docs/materials/stage1.md)"
c4="$(commit_file apps/b.ts)"
git mv apps/b.ts docs/b.ts
git_commit "move"
c5="$(git rev-parse HEAD)"
c6="$(commit_file apps/c.ts)"
stub_runs "${c0}" "[$(run completed success push 1)]"

# check_ci をサブシェルで呼ぶ。gh の代わりに runs/<sha>.json を返す。
check() {
  (
    source "${lib}"
    fetch_ci_runs() { cat "${stub_dir}/$1.json" 2>/dev/null || echo "[]"; }
    if [ -n "${2-}" ]; then ci_search_limit="$2"; fi
    check_ci "$1"
  ) >/dev/null 2>&1
}
expect_pass() { if check "$2" "${3-}"; then ok "$1"; else ng "$1"; fi; }
expect_stop() { if check "$2" "${3-}"; then ng "$1"; else ok "$1"; fi; }

expect_pass "検証済みのコミットそのものは通す" "${c0}"
expect_pass "検証済みからdocsだけの変更は通す" "${c1}"
expect_pass "検証済みからdocsとルートの*.mdだけの変更は通す" "${c2}"
expect_pass "検証済みから docs/materials の変更も通す（docs/ は丸ごと省略してよい）" "${c3}"
expect_stop "コードを含む変更は止める" "${c4}"
expect_stop "遡りの上限までに検証済みが無ければ止める" "${c2}" 2

stub_runs "${c4}" "[$(run completed success push 2)]"
expect_stop "コードをdocsへ移しただけの変更も止める（移動元を見る）" "${c5}"

stub_runs "${c6}" "[$(run in_progress "" push 3)]"
expect_stop "対象の実行が終わっていなければ止める" "${c6}"
stub_runs "${c6}" "[$(run completed failure push 3)]"
expect_stop "対象の実行が失敗なら止める" "${c6}"
stub_runs "${c6}" "[$(run completed failure push 3),$(run completed success workflow_dispatch 4)]"
expect_pass "同じコミットの手動の再実行が成功なら通す" "${c6}"
stub_runs "${c6}" "[$(run completed success push 3),$(run completed failure workflow_dispatch 4)]"
expect_stop "最新の実行が失敗なら止める" "${c6}"
stub_runs "${c6}" "[$(run completed success pull_request 5)]"
expect_stop "PRの実行は main の検証として数えない" "${c6}"

rm -f "${stub_dir}"/*.json
expect_stop "どこにも実行が無ければ止める" "${c2}"

# --- デプロイ用の一時worktreeを作って片付ける
if (
  source "${lib}"
  dir="$(mktemp -d)"
  add_deploy_worktree "${dir}" "${c0}" >/dev/null 2>&1
  [ -f "${dir}/apps/a.ts" ] && [ ! -e "${dir}/apps/c.ts" ] || exit 1
  remove_deploy_worktree "${dir}"
  [ ! -e "${dir}" ] && [ "$(git worktree list | wc -l | tr -d ' ')" = "1" ]
); then ok "一時worktreeを作って跡形なく片付ける"; else ng "一時worktreeを作って跡形なく片付ける"; fi
mkdir -p "${work}/wt-parent"
if (
  source "${lib}"
  add_deploy_worktree "${work}/wt-parent/wt" "${c0}" >/dev/null 2>&1
  chmod 555 "${work}/wt-parent"
  out="$(remove_deploy_worktree "${work}/wt-parent/wt" 2>&1)" && exit 1
  grep -qF "一時worktree（${work}/wt-parent/wt）を消せない" <<<"${out}"
); then ok "一時worktreeを消せなければ場所を出して失敗する"; else ng "一時worktreeを消せなければ場所を出して失敗する"; fi
chmod 755 "${work}/wt-parent"
(source "${lib}" && remove_deploy_worktree "${work}/wt-parent/wt")

# --- 実行中のデプロイの仕組みが、出す版（ここでは HEAD）と同じか
commit_file scripts/deploy-prod.sh >/dev/null
commit_file scripts/lib/deploy-checks.sh >/dev/null
check_scripts() { (source "${lib}" && check_deploy_scripts HEAD) 2>&1; }
if check_scripts >/dev/null; then ok "デプロイの仕組みが一致すれば続ける"; else ng "デプロイの仕組みが一致すれば続ける"; fi
echo "local" >>scripts/lib/deploy-checks.sh
if out="$(check_scripts)"; then
  ng "デプロイの仕組みが違えば止める"
elif grep -qF "デプロイの仕組みが origin/main と違う" <<<"${out}"; then
  ok "デプロイの仕組みが違えば止める"
else
  ng "デプロイの仕組みが違えば止める（理由の表示が無い）"
fi
git checkout -q -- scripts/lib/deploy-checks.sh
commit_file scripts/lib/scenario-overlay.sh >/dev/null
commit_file scripts/smoke-prod.sh >/dev/null
for script in scripts/lib/scenario-overlay.sh scripts/smoke-prod.sh; do
  echo "local" >>"${script}"
  if check_scripts >/dev/null; then ng "${script} が違えば止める"; else ok "${script} が違えば止める"; fi
  git checkout -q -- "${script}"
done

# --- 本物のシナリオの置き場所（HELL_ICT_SCENARIO_DIR）
expect_scenario_dir() {
  local name="$1" want="$2" dir="$3" out
  if out="$(source "${lib}" && HELL_ICT_SCENARIO_DIR="${dir}" require_scenario_dir 2>&1)"; then
    if [ -z "${want}" ]; then ok "${name}"; else ng "${name}"; fi
  elif [ -n "${want}" ] && grep -qF "${want}" <<<"${out}"; then
    ok "${name}"
  else
    ng "${name}（${out}）"
  fi
}
expect_scenario_dir "HELL_ICT_SCENARIO_DIR が未設定なら止める" "HELL_ICT_SCENARIO_DIR が無い" ""
expect_scenario_dir "HELL_ICT_SCENARIO_DIR が存在しなければ止める" "git リポジトリではない" "${work}/no-such"
mkdir -p "${work}/not-git"
expect_scenario_dir "HELL_ICT_SCENARIO_DIR が git でなければ止める" "git リポジトリではない" "${work}/not-git"
expect_scenario_dir "HELL_ICT_SCENARIO_DIR が git リポジトリなら通す" "" "${repo}"

# --- /api/health の応答の判定（smoke-prod.sh が使う）
health() { echo "{\"status\":\"ok\",\"guards\":{\"eventNo\":true,\"teamMax\":6}$1}"; }
expect_health() {
  if (source "${lib}" && health_body_ok "$3" "${4-}"); then
    if [ "$2" = pass ]; then ok "$1"; else ng "$1"; fi
  elif [ "$2" = stop ]; then
    ok "$1"
  else
    ng "$1"
  fi
}
expect_health "health: 本物のシナリオなら通す" pass "$(health ',"scenario":"real-1"')"
expect_health "health: 期待値と一致すれば通す" pass "$(health ',"scenario":"real-1"')" real-1
expect_health "health: scenario が無ければ止める" stop "$(health '')"
expect_health "health: scenario が文字列でなければ止める" stop "$(health ',"scenario":1')"
expect_health "health: scenario が dummy なら止める" stop "$(health ',"scenario":"dummy"')"
expect_health "health: 期待値と違えば止める" stop "$(health ',"scenario":"real-1"')" real-2
expect_health "health: eventNo が false なら止める" stop '{"status":"ok","guards":{"eventNo":false,"teamMax":6},"scenario":"real-1"}'
expect_health "health: teamMax が数値でなければ止める" stop '{"status":"ok","guards":{"eventNo":true,"teamMax":"invalid"},"scenario":"real-1"}'
expect_health "health: JSON でなければ止める" stop "<html></html>"

# --- 本番URL（HELL_ICT_PROD_URL）を .deploy.env から読む
#     deploy-prod.sh を一時ディレクトリへ写して走らせる。pnpm・gh・wrangler はスタブで、
#     呼ばれたら calls.log に残す。gh は未認証として失敗させ、それ以上は進ませない。
deploy_root="${work}/deploy-root"
stub_bin="${work}/bin"
calls="${work}/calls.log"
mkdir -p "${deploy_root}/scripts/lib" "${stub_bin}"
cp "$(dirname "${lib}")/../deploy-prod.sh" "${deploy_root}/scripts/"
cp "${lib}" "$(dirname "${lib}")/scenario-overlay.sh" "${deploy_root}/scripts/lib/"
for cmd in pnpm gh wrangler; do
  printf '#!/usr/bin/env bash\necho "%s $*" >>"%s"\nexit 1\n' "${cmd}" "${calls}" >"${stub_bin}/${cmd}"
  chmod +x "${stub_bin}/${cmd}"
done
# $1.. は deploy-prod.sh へ渡す環境変数（KEY=VALUE）、-- のあとは deploy-prod.sh の引数。
run_deploy() {
  local envs=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    envs+=("$1")
    shift
  done
  [ "$#" -eq 0 ] || shift
  : >"${calls}"
  env -u HELL_ICT_PROD_URL -u HELL_ICT_SCENARIO_DIR -u HELL_ICT_SCENARIO_REF -u HELL_ICT_EXPECTED_SCENARIO \
    -u HELL_ICT_SCENARIO_SUBDIR -u CLOUDFLARE_ENV PATH="${stub_bin}:${PATH}" ${envs[@]+"${envs[@]}"} \
    bash "${deploy_root}/scripts/deploy-prod.sh" ${1+"$@"} 2>&1
}

if out="$(run_deploy)"; then
  ng "HELL_ICT_PROD_URL が無ければ install・build より前に止まる"
elif grep -qF "HELL_ICT_PROD_URL が無い" <<<"${out}" && [ ! -s "${calls}" ]; then
  ok "HELL_ICT_PROD_URL が無ければ install・build より前に止まる"
else
  ng "HELL_ICT_PROD_URL が無ければ install・build より前に止まる（${out}）"
fi

echo "HELL_ICT_PROD_URL=https://example.invalid" >"${deploy_root}/.deploy.env"
if out="$(run_deploy)"; then
  ng "HELL_ICT_SCENARIO_DIR が無ければ install・build より前に止まる"
elif grep -qF "HELL_ICT_SCENARIO_DIR が無い" <<<"${out}" && [ ! -s "${calls}" ]; then
  ok "HELL_ICT_SCENARIO_DIR が無ければ install・build より前に止まる"
else
  ng "HELL_ICT_SCENARIO_DIR が無ければ install・build より前に止まる（${out}）"
fi

echo "HELL_ICT_SCENARIO_DIR=${repo}" >>"${deploy_root}/.deploy.env"
if out="$(run_deploy)"; then
  ng ".deploy.env があれば変数の確認を通る"
elif ! grep -qF "HELL_ICT_PROD_URL が無い" <<<"${out}" && grep -qF "gh が未認証" <<<"${out}" &&
  ! grep -q '^pnpm' "${calls}"; then
  ok ".deploy.env があれば変数の確認を通る"
else
  ng ".deploy.env があれば変数の確認を通る（${out}）"
fi

# 以下では、.deploy.env を読んだら calls に残す（読む前に止まったかを見分けるため）。
echo "echo 'loaded .deploy.env' >>'${calls}'" >>"${deploy_root}/.deploy.env"

# deploy-prod.sh を走らせ、終了コード $2・出力に含む語 $3・calls の中身 $4 を確かめる。
# 残りは run_deploy の引数（環境変数、-- のあとに deploy-prod.sh の引数）。
expect_deploy() {
  local name="$1" want_code="$2" want="$3" want_calls="$4" out code=0
  shift 4
  out="$(run_deploy "$@")" || code=$?
  if [ "${code}" = "${want_code}" ] && grep -qF -- "${want}" <<<"${out}" &&
    [ "$(cat "${calls}")" = "${want_calls}" ]; then
    ok "${name}"
  else
    ng "${name}（終了コード ${code}、calls: $(cat "${calls}")、${out}）"
  fi
}

# 読めない引数は、.deploy.env も gh も読まずに 2 で止まる。読み飛ばして地獄のICT へ出さないため。
# .deploy.env がそろった状態で試す（引数を読み飛ばせば .deploy.env を読み、gh の確認へ進んでしまう）。
for args in "extra" "--env" "--env=" "--env nope" "--env=nope" "--env hell-company extra" \
  "--env hell-company --env hell-company" "--env=hell-company --env=" "-e hell-company" "--env=hell-company=x"; do
  # shellcheck disable=SC2086 # split the case into separate arguments on purpose
  expect_deploy "引数（${args}）は何も読まずに 2 で止まる" 2 "使い方: pnpm deploy:prod" "" -- ${args}
done
expect_deploy "値が空の --env \"\" は何も読まずに 2 で止まる" 2 "--env に名前が無い" "" -- --env ""
expect_deploy "wrangler.jsonc に無い env 名は名前を出して止まる" 2 "env 'nope' は apps/worker/wrangler.jsonc に無い" "" -- --env nope
for name in "*" "hell-*" " hell-company" "hell-company hell-company"; do
  expect_deploy "名前の一部やパターン（'${name}'）は出し先として認めない" 2 "apps/worker/wrangler.jsonc に無い" "" -- --env "${name}"
done

# 指定なしは .deploy.env を読む。HELL_ICT_SCENARIO_SUBDIR が残っていれば止まる（直下を出すので）。
expect_deploy "指定なしで HELL_ICT_SCENARIO_SUBDIR が残っていれば .deploy.env を読む前に止まる" 1 \
  "HELL_ICT_SCENARIO_SUBDIR（scenarios/hell-company）が、出し先（地獄のICT）のシナリオ（直下）と違う" \
  "" HELL_ICT_SCENARIO_SUBDIR=scenarios/hell-company
echo "HELL_ICT_SCENARIO_SUBDIR=scenarios/hell-company" >>"${deploy_root}/.deploy.env"
expect_deploy "指定なしで .deploy.env に HELL_ICT_SCENARIO_SUBDIR があれば gh より前に止まる" 1 \
  "HELL_ICT_SCENARIO_SUBDIR（scenarios/hell-company）" "loaded .deploy.env"
sed -i.bak '/^HELL_ICT_SCENARIO_SUBDIR=/d' "${deploy_root}/.deploy.env"
rm -f "${deploy_root}/.deploy.env.bak"
expect_deploy "指定なしで HELL_ICT_SCENARIO_SUBDIR が空なら続ける" 1 "gh が未認証" \
  "loaded .deploy.env
gh auth status" HELL_ICT_SCENARIO_SUBDIR=

# --env hell-company は .deploy.hell-company.env だけを読む（.deploy.env は読まない）。
named_env="${deploy_root}/.deploy.hell-company.env"
expect_deploy "--env hell-company で .deploy.hell-company.env が無ければ gh より前に止まる" 1 \
  ".deploy.hell-company.env が無い" "" -- --env hell-company
printf 'HELL_ICT_SCENARIO_DIR=%s\nHELL_ICT_EXPECTED_SCENARIO=company-1\n' "${repo}" >"${named_env}"
expect_deploy "--env hell-company は、シェルに残った HELL_ICT_PROD_URL を使わずに止まる" 1 \
  "リポジトリ直下の .deploy.hell-company.env に HELL_ICT_PROD_URL" "" \
  HELL_ICT_PROD_URL=https://hell-ict.invalid -- --env hell-company
printf 'HELL_ICT_PROD_URL=https://company.invalid\nHELL_ICT_EXPECTED_SCENARIO=company-1\n' >"${named_env}"
expect_deploy "--env hell-company は、シェルに残った HELL_ICT_SCENARIO_DIR を使わずに止まる" 1 \
  "HELL_ICT_SCENARIO_DIR が無い。.deploy.hell-company.env に" "" \
  HELL_ICT_SCENARIO_DIR="${repo}" -- --env hell-company
printf 'HELL_ICT_PROD_URL=https://company.invalid\nHELL_ICT_SCENARIO_DIR=%s\n' "${repo}" >"${named_env}"
expect_deploy "--env hell-company は、シェルに残った HELL_ICT_EXPECTED_SCENARIO を使わずに止まる" 1 \
  "HELL_ICT_EXPECTED_SCENARIO が無い" "" HELL_ICT_EXPECTED_SCENARIO=company-1 -- --env hell-company
echo "HELL_ICT_EXPECTED_SCENARIO=company-1" >>"${named_env}"
expect_deploy "--env hell-company は .deploy.hell-company.env がそろえば gh の確認へ進む" 1 "gh が未認証" \
  "gh auth status" -- --env hell-company
expect_deploy "--env=hell-company の形も同じ" 1 "gh が未認証" "gh auth status" -- --env=hell-company
expect_deploy "--env hell-company で HELL_ICT_SCENARIO_SUBDIR が合っていれば続ける" 1 "gh が未認証" \
  "gh auth status" HELL_ICT_SCENARIO_SUBDIR=scenarios/hell-company -- --env hell-company
expect_deploy "--env hell-company で HELL_ICT_SCENARIO_SUBDIR が食い違えば gh より前に止まる" 1 \
  "HELL_ICT_SCENARIO_SUBDIR（scenarios/other）が、出し先（hell-company）のシナリオ（scenarios/hell-company）と違う" "" \
  HELL_ICT_SCENARIO_SUBDIR=scenarios/other -- --env hell-company
expect_deploy "--env hell-company で HELL_ICT_SCENARIO_SUBDIR の末尾に / が付いていても食い違いとして止まる" 1 \
  "HELL_ICT_SCENARIO_SUBDIR（scenarios/hell-company/）" "" \
  HELL_ICT_SCENARIO_SUBDIR=scenarios/hell-company/ -- --env hell-company
echo "HELL_ICT_SCENARIO_SUBDIR=scenarios/other" >>"${named_env}"
expect_deploy "--env hell-company で .deploy.hell-company.env の HELL_ICT_SCENARIO_SUBDIR が食い違っても止まる" 1 \
  "HELL_ICT_SCENARIO_SUBDIR（scenarios/other）" "" -- --env hell-company
printf 'HELL_ICT_PROD_URL=https://company.invalid\nHELL_ICT_SCENARIO_DIR=%s\nHELL_ICT_EXPECTED_SCENARIO=company-1\n' "${repo}" >"${named_env}"
echo "HELL_ICT_SCENARIO_SUBDIR=scenarios/hell-company" >>"${named_env}"
expect_deploy "--env hell-company でシェルの HELL_ICT_SCENARIO_SUBDIR が食い違えば、設定ファイルが合う値で上書きしても止まる" 1 \
  "HELL_ICT_SCENARIO_SUBDIR（scenarios/other）" "" HELL_ICT_SCENARIO_SUBDIR=scenarios/other -- --env hell-company
echo "deploy_env=" >>"${named_env}"
expect_deploy "設定ファイルは出し先（deploy_env）を書き換えられない" 1 "deploy_env: readonly variable" "" -- --env hell-company
rm -f "${named_env}"

# 出せる env の名前（deploy-checks.sh の deploy_env_names）が wrangler.jsonc の env と同じ。
config_envs="$(cd "$(dirname "${lib}")/../../apps/worker" && node -e '
  const { experimental_readRawConfig } = require("wrangler");
  const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
  process.stdout.write(Object.keys(rawConfig.env ?? {}).sort().join(" "));
')"
script_envs="$(source "${lib}" && printf '%s\n' "${deploy_env_names[@]}" | sort | paste -sd ' ' -)"
if [ -n "${config_envs}" ] && [ "${config_envs}" = "${script_envs}" ]; then
  ok "出せる env の名前が wrangler.jsonc の env と同じ（${config_envs}）"
else
  ng "出せる env の名前が wrangler.jsonc の env と食い違う（スクリプト ${script_envs}、設定 ${config_envs}）"
fi

if [ "$(
  unset HELL_ICT_PROD_URL
  source "${lib}"
  load_deploy_env "${deploy_root}" && bash -c 'printf %s "${HELL_ICT_PROD_URL}"'
)" = "https://example.invalid" ]; then
  ok ".deploy.env の値を子プロセス（smoke）へ渡す"
else
  ng ".deploy.env の値を子プロセス（smoke）へ渡す"
fi

# --- デプロイの経路（overlay → install・検査 → build → wrangler deploy → smoke の順）
#     本物の git で public 役（origin つき）と scenario 役（origin つき）を作り、deploy-prod.sh を
#     そのまま走らせる。gh・pnpm・curl はスタブで、pnpm の呼び出しを順に calls に、
#     gh と curl の呼び出しを順に ext に残す。
flow="${work}/flow"
flow_bin="${flow}/bin"
flow_calls="${flow}/calls.log"
flow_ext="${flow}/ext.log"
mkdir -p "${flow_bin}"
flow_git() { git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"; }
flow_put() {
  mkdir -p "$(dirname "$1")"
  printf '%s\n' "$2" >"$1"
}
# origin つきの repo を作り、$3 の操作でファイルを置いて main を push する。
flow_repo() {
  git init -q --bare -b main "$1.git"
  git init -q -b main "$1"
  (cd "$1" && eval "$2")
  flow_git -C "$1" add -A
  flow_git -C "$1" commit -q -m init
  flow_git -C "$1" remote add origin "$1.git"
  flow_git -C "$1" push -q origin main
  flow_git -C "$1" fetch -q origin
}
scripts_src="$(dirname "${lib}")/.."
flow_repo "${flow}/public" "
  mkdir -p scripts/lib apps/worker
  cp '${scripts_src}/deploy-prod.sh' '${scripts_src}/smoke-prod.sh' scripts/
  cp '${scripts_src}/lib/deploy-checks.sh' '${scripts_src}/lib/scenario-overlay.sh' scripts/lib/
  printf '.scenario-overlay\n.deploy.env\n.deploy.*.env\n' >.gitignore
  touch apps/worker/.gitkeep
  flow_put packages/content/src/index.ts index
  flow_put packages/content/src/schemas.ts schemas
  flow_put packages/content/src/scenario.ts 'export const scenarioId = \"dummy\";'
  flow_put packages/content/src/stage1.ts 'dummy stage1'
"
printf 'HELL_ICT_PROD_URL=https://prod.invalid\nHELL_ICT_SCENARIO_DIR=%s\n' "${flow}/scenario" >"${flow}/public/.deploy.env"
flow_target="$(git -C "${flow}/public" rev-parse origin/main)"
# 体験版の設定。$1 は期待するシナリオの id。
flow_named_env() {
  printf 'HELL_ICT_PROD_URL=https://company.invalid\nHELL_ICT_SCENARIO_DIR=%s\nHELL_ICT_EXPECTED_SCENARIO=%s\n' \
    "${flow}/scenario" "$1" >"${flow}/public/.deploy.hell-company.env"
}

cat >"${flow_bin}/gh" <<'EOF'
#!/usr/bin/env bash
echo "gh $*" >>"${FLOW_EXT}"
[ "$1" = auth ] && exit 0
echo '[{"status":"completed","conclusion":"success","event":"push","databaseId":1}]'
EOF
printf '#!/usr/bin/env bash\necho "pnpm $* @ $(cat packages/content/src/stage1.ts 2>/dev/null || cat ../../packages/content/src/stage1.ts)" >>"%s"\n' "${flow_calls}" >"${flow_bin}/pnpm"
# smoke の確かめに答える。health は地獄のICT（prod.invalid）が real-1、体験版（company.invalid）が
# company-1 のシナリオ、/ は Vue アプリの器、音は 200。
cat >"${flow_bin}/curl" <<'EOF'
#!/usr/bin/env bash
echo "curl $*" >>"${FLOW_EXT}"
case "$*" in
  *-w*) printf 200 ;;
  *company.invalid/api/health) echo '{"status":"ok","guards":{"eventNo":true,"teamMax":6},"scenario":"company-1"}' ;;
  */api/health) echo '{"status":"ok","guards":{"eventNo":true,"teamMax":6},"scenario":"real-1"}' ;;
  */app/*) ;;
  *) echo '<div id="root"></div><script src="/app/a.js"></script>' ;;
esac
EOF
chmod +x "${flow_bin}"/*

# $1 はシナリオ役の中身。続けて deploy-prod.sh へ渡す環境変数（KEY=VALUE）、-- のあとは引数。
run_flow() {
  local scenario="$1" envs=()
  shift
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    envs+=("$1")
    shift
  done
  [ "$#" -eq 0 ] || shift
  rm -rf "${flow}/scenario" "${flow}/scenario.git"
  flow_repo "${flow}/scenario" "${scenario}"
  : >"${flow_calls}"
  : >"${flow_ext}"
  (cd "${flow}/public" && env -u HELL_ICT_PROD_URL -u HELL_ICT_SCENARIO_DIR -u HELL_ICT_SCENARIO_REF \
    -u HELL_ICT_EXPECTED_SCENARIO -u HELL_ICT_SCENARIO_SUBDIR -u CLOUDFLARE_ENV \
    PATH="${flow_bin}:${PATH}" FLOW_EXT="${flow_ext}" ${envs[@]+"${envs[@]}"} bash scripts/deploy-prod.sh ${1+"$@"} 2>&1)
}
# 直下が地獄のICT（real-1）、scenarios/hell-company が体験版（company-1）。
real_scenario="
  flow_put packages/content/src/scenario.ts 'export const scenarioId = \"real-1\";'
  flow_put packages/content/src/stage1.ts 'real stage1'
  flow_put scenarios/hell-company/packages/content/src/scenario.ts 'export const scenarioId = \"company-1\";'
  flow_put scenarios/hell-company/packages/content/src/stage1.ts 'company stage1'
"
flow_clean() {
  [ -z "$(git -C "${flow}/public" status --porcelain)" ] &&
    [ "$(git -C "${flow}/public" worktree list | wc -l | tr -d ' ')" = "1" ]
}
# $1 の出し先（URL）・$2 の中身・$3 の wrangler の --env で流れたときの pnpm と gh・curl の呼び出し。
flow_expected_calls() {
  printf '%s\n' "pnpm install --frozen-lockfile @ $2" "pnpm typecheck @ $2" "pnpm test:content @ $2" \
    "pnpm test:domain @ $2" "pnpm test:worker @ $2" "pnpm build:testplay @ $2" \
    "pnpm exec wrangler deploy --env=$3 @ $2"
}
flow_expected_ext() {
  printf '%s\n' "gh auth status" \
    "gh run list --workflow verify.yml --branch main --commit ${flow_target} --json status,conclusion,event,databaseId" \
    "curl -fsS https://$1/api/health" "curl -fsS https://$1/" "curl -fsS -o /dev/null https://$1/app/a.js" \
    "curl -s -o /dev/null -w %{http_code} https://$1/sounds/decision1.mp3"
}
# 流れが期待どおりか。$1 の出し先・$2 の中身・$3 の --env。
flow_ran() {
  [ "$(cat "${flow_calls}")" = "$(flow_expected_calls "$1" "$2" "$3")" ] &&
    [ "$(cat "${flow_ext}")" = "$(flow_expected_ext "$1")" ] && flow_clean
}

# 指定なし（地獄のICT）の流れは、変更前（引数を受けなかったころ）と同じコマンドと引数の並びになる。
if out="$(run_flow "${real_scenario}")" && flow_ran prod.invalid "real stage1" "" &&
  grep -qF "（real-1、origin/main）" <<<"${out}" && grep -qF "health ok" <<<"${out}"; then
  ok "デプロイ: overlay した中身で検査・build・deploy・smoke を順に流し、跡を残さない"
else
  ng "デプロイ: overlay した中身で検査・build・deploy・smoke を順に流し、跡を残さない（$(cat "${flow_calls}" "${flow_ext}") ${out:-}）"
fi

# シェルに CLOUDFLARE_ENV（例 hell-company）が残っていても、地獄のICT（指定なし）へ出す。
# wrangler は --env を CLOUDFLARE_ENV より優先し、--env= は指定なしと同じに解決する。
if out="$(run_flow "${real_scenario}" CLOUDFLARE_ENV=hell-company)" &&
  [ "$(grep 'wrangler deploy' "${flow_calls}")" = "pnpm exec wrangler deploy --env= @ real stage1" ]; then
  ok "デプロイ: CLOUDFLARE_ENV=hell-company が残っていても wrangler へ --env= を渡す"
else
  ng "デプロイ: CLOUDFLARE_ENV=hell-company が残っていても wrangler へ --env= を渡す（$(cat "${flow_calls}") ${out:-}）"
fi

# 体験版: .deploy.hell-company.env を読み、scenarios/hell-company を重ね、id を照合して
# wrangler へ --env=hell-company、smoke は体験版の URL。
flow_named_env company-1
if out="$(run_flow "${real_scenario}" -- --env hell-company)" && flow_ran company.invalid "company stage1" hell-company &&
  grep -qF "（company-1、origin/main）" <<<"${out}" && grep -qF "health ok" <<<"${out}"; then
  ok "デプロイ: --env hell-company は体験版のシナリオで検査・build・deploy・smoke を流す"
else
  ng "デプロイ: --env hell-company は体験版のシナリオで検査・build・deploy・smoke を流す（$(cat "${flow_calls}" "${flow_ext}") ${out:-}）"
fi

# シェルに残った値（地獄のICT の URL・id・シナリオのコミット、別の CLOUDFLARE_ENV）より、--env と .deploy.hell-company.env が優先する。
if out="$(run_flow "${real_scenario}" CLOUDFLARE_ENV=other HELL_ICT_PROD_URL=https://prod.invalid \
  HELL_ICT_EXPECTED_SCENARIO=real-1 HELL_ICT_SCENARIO_SUBDIR=scenarios/hell-company \
  HELL_ICT_SCENARIO_REF=refs/heads/no-such -- --env=hell-company)" &&
  flow_ran company.invalid "company stage1" hell-company && grep -qF "（company-1、origin/main）" <<<"${out}"; then
  ok "デプロイ: CLOUDFLARE_ENV などが残っていても --env=hell-company と体験版の設定で出す"
else
  ng "デプロイ: CLOUDFLARE_ENV などが残っていても --env=hell-company と体験版の設定で出す（$(cat "${flow_calls}" "${flow_ext}") ${out:-}）"
fi

# $2 はシナリオ役の中身、$3 は出力に含む語。残りは run_flow へ渡す（環境変数と -- のあとの引数）。
expect_flow_stop() {
  local name="$1" scenario="$2" want="$3" out
  shift 3
  if out="$(run_flow "${scenario}" "$@")"; then
    ng "${name}"
  elif ! grep -qF "${want}" <<<"${out}"; then
    ng "${name}（理由の表示が違う: ${out}）"
  elif [ -s "${flow_calls}" ] || ! flow_clean; then
    ng "${name}（install・deploy へ進んだか、跡が残った）"
  else
    ok "${name}"
  fi
}
expect_flow_stop "デプロイ: ダミーのシナリオなら install より前に止まる" \
  "flow_put packages/content/src/scenario.ts 'export const scenarioId = \"dummy\";'; flow_put packages/content/src/stage1.ts x" \
  "scenarioId が dummy"
expect_flow_stop "デプロイ: 許可外のパスを含むシナリオなら install より前に止まる" \
  "${real_scenario} flow_put packages/domain/src/judge.ts evil" "overlay できないパス"
expect_flow_stop "デプロイ: content を置き換え漏らすシナリオなら install より前に止まる" \
  "flow_put packages/content/src/scenario.ts 'export const scenarioId = \"real-1\";'" "ダミーのまま出てしまう"
flow_named_env real-1
expect_flow_stop "デプロイ: --env hell-company で overlay した id が期待と違えば install より前に止まる" \
  "${real_scenario}" "overlay したシナリオの id（company-1）が、期待（HELL_ICT_EXPECTED_SCENARIO=real-1）と違う" \
  -- --env hell-company
flow_named_env company-1
expect_flow_stop "デプロイ: --env hell-company でシナリオの repo に scenarios/hell-company が無ければ止まる" \
  "flow_put packages/content/src/scenario.ts 'export const scenarioId = \"company-1\";'; flow_put packages/content/src/stage1.ts x" \
  "シナリオの repo に scenarios/hell-company のフォルダが無い" -- --env hell-company

if [ "${failures}" -gt 0 ]; then
  echo "${failures} 件失敗" >&2
  exit 1
fi
echo "すべて成功"
