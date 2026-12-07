#!/usr/bin/env bash
# 効果音mp3をR2バケットへ投入する。地獄のICT（既定）は hell-ict-sounds、
# 体験版（--env hell-company）は hell-company-sounds。
#
# 音源は効果音ラボで、規約が素材の再配布を禁じている。このリポジトリは公開なので
# assets/sounds/ は .gitignore で除外してあり、mp3の実体はコミットされていない。
# デプロイ（scripts/deploy-prod.sh）は origin/main を一時worktreeへ取り出して組み立てるので、
# 音源を静的アセットとして同梱することはできない。
# そのため配信元をR2へ一本化し、投入だけを手元から行う（apps/worker/src/sounds.ts）。
#
#   bash scripts/upload-sounds.sh                       # 本番R2（--remote）へ入れる
#   bash scripts/upload-sounds.sh --local               # wrangler dev のローカルR2へ入れる
#   bash scripts/upload-sounds.sh --env hell-company    # 体験版のR2へ入れる（--local と併用できる）
#
# 出し先は wrangler と同じ決まりで選ぶ: --env があればそれ、無ければ環境変数 CLOUDFLARE_ENV、
# どちらも無ければ地獄のICT。wrangler にも同じ --env を必ず渡し、バケットと出し先がずれないようにする。
#
# 音源を差し替えたときと、R2バケットを作り直したときだけ実行すればよい。
# 同じキーへの再投入は上書きなので、何度実行しても構わない。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
sounds_src="${repo_root}/assets/sounds"
worker_dir="${repo_root}/apps/worker"

usage() {
  echo "使い方: bash scripts/upload-sounds.sh [--local|--remote] [--env hell-company]" >&2
  exit 2
}

# 既定は本番R2。--local を付けたときだけ wrangler dev が使うローカルR2を対象にする。
target="--remote"
env_name="${CLOUDFLARE_ENV-}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --local) target="--local" ;;
    --remote | "") ;;
    --env)
      [ "$#" -ge 2 ] || usage
      env_name="$2"
      shift
      ;;
    --env=*) env_name="${1#--env=}" ;;
    *) usage ;;
  esac
  shift
done

# バケット名は apps/worker/wrangler.jsonc の SOUNDS の bucket_name と同じにする
# （scripts/upload-sounds.test.sh が両者の一致を確かめる）。
case "${env_name}" in
  "") bucket="hell-ict-sounds" ;;
  hell-company) bucket="hell-company-sounds" ;;
  *)
    echo "error: env '${env_name}' は無い。使えるのは hell-company だけ（指定なしは地獄のICT）。" >&2
    exit 2
    ;;
esac
# 空でも渡す（--env= は指定なしと同じ）。CLOUDFLARE_ENV が残っていても、wrangler の出し先を
# ここで選んだ env に固定するためである。
env_arg="--env=${env_name}"
echo "env: ${env_name:-（指定なし＝地獄のICT）} -> bucket: ${bucket}"

if [ ! -d "${sounds_src}" ]; then
  echo "error: ${sounds_src} が無い。効果音ラボの7点を置いてから実行する。" >&2
  exit 1
fi

# wranglerはapps/worker/wrangler.jsoncのbindingを読むので、そこで実行する。
cd "${worker_dir}"

# バケットの確認・作成はリモートR2にだけ要る。--local が使う wrangler dev の
# ローカルR2（.wrangler/state）はバケットを作る概念が無く、list と create は
# --local を渡してもリモートのAPIを叩きに行ってしまう（＝認証が要るうえ、
# ローカルのつもりで本番のバケットに触れる）。--local では触らない。
if [ "${target}" = "--remote" ]; then
  # 一覧を先に受け取ってから中身を見る。パイプで grep へ直結すると、認証切れや
  # 通信断で一覧が取れなかった場合まで「バケットが無い」と読み違えて作成へ進む。
  # 取れなかったのなら在否は確かめられていないので、その場で止める。
  if ! bucket_list="$(pnpm exec wrangler r2 bucket list "${env_arg}" 2>&1)"; then
    printf '%s\n' "${bucket_list}" >&2
    echo "error: R2バケットの一覧を取得できない。未認証なら apps/worker で 'pnpm exec wrangler login' を実行する。" >&2
    exit 1
  fi
  # 既にあるバケットへの create は失敗するので、無いと分かったときだけ作る。
  if ! printf '%s\n' "${bucket_list}" | grep -q "^name: *${bucket}\$"; then
    echo "creating bucket: ${bucket}"
    pnpm exec wrangler r2 bucket create "${bucket}" "${env_arg}"
  fi
else
  echo "local R2: バケットの確認・作成は行わない（リモートには触れない）"
fi

# .DS_Store を持ち込まないよう拡張子で絞る。一致が無いときにグロブ文字列そのものを
# 渡さないよう、実在チェックで読み飛ばす（build-testplay.sh と同じ書き方）。
uploaded=0
for file in "${sounds_src}"/*.mp3; do
  [ -e "${file}" ] || continue
  key="$(basename "${file}")"
  echo "put ${bucket}/${key} (${target})"
  pnpm exec wrangler r2 object put "${bucket}/${key}" \
    --file "${file}" \
    --content-type "audio/mpeg" \
    "${target}" \
    "${env_arg}"
  uploaded=$((uploaded + 1))
done

if [ "${uploaded}" -eq 0 ]; then
  echo "error: ${sounds_src} に .mp3 が1つも無い。" >&2
  exit 1
fi

echo "uploaded: ${uploaded} file(s) -> ${bucket} (${target})"
