#!/bin/sh
set -eu

case "${QMS_WEB_CDN_ENABLED:-0}" in
  0) ;;
  1) cp /opt/qms-web-cdn/index.html /usr/share/nginx/html/index.html ;;
  *) exit 2 ;;
esac
