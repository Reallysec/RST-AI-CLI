#!/bin/sh
# Regenerates the README images. Run from the repo root; needs Docker.
#   sh .github/assets/demo/render.sh
set -e
cd "$(dirname "$0")"
export MSYS_NO_PATHCONV=1           # Git Bash: keep container paths as written
here=$(pwd -W 2>/dev/null || pwd)    # Git Bash: docker wants a Windows path
docker build -q -t rstcli-vhs . >/dev/null
rm -f pkg.tgz && (cd ../../.. && npm pack --silent >/dev/null && mv reallysec-ai-cli-*.tgz .github/assets/demo/pkg.tgz)
mkdir -p out
for tape in install list doctor; do
  docker run --rm -w /work -v "$here:/work/demo" -v "$here/out:/work/out" rstcli-vhs "demo/$tape.tape"
done
# Screenshots are the last frame of their recording; VHS's own Screenshot is
# unreliable after Hide/Show.
for shot in list doctor; do
  docker run --rm --entrypoint ffmpeg -v "$here/out:/out" rstcli-vhs \
    -loglevel error -y -sseof -0.5 -i "/out/$shot.gif" -update 1 -frames:v 1 "/out/$shot.png"
done
cp out/install.gif out/list.png out/doctor.png ..
rm -rf out pkg.tgz
