#!/usr/bin/env bash
# Tell the operator that `make selfhost` installs the published upstream
# images, which do not contain the changes in this checkout. It only warns:
# automation that wants the upstream images keeps working.
set -euo pipefail

backend=${MULTICA_BACKEND_IMAGE:-ghcr.io/multica-ai/multica-backend}
web=${MULTICA_WEB_IMAGE:-ghcr.io/multica-ai/multica-web}
case "$backend $web" in
  ghcr.io/multica-ai/* | *" ghcr.io/multica-ai/"*)
    cat >&2 <<'EOF'
==> Note: make selfhost installs the published upstream Multica images.
    They do not contain the features added in this checkout, and the CLI
    they point to is the upstream one. To run this checkout, use:
      make selfhost-build
EOF
    ;;
esac
