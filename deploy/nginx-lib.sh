#!/bin/sh
# Shared by deploy/setup-nginx.sh and deploy/switch-to-neoqlick.sh (sourced, never run): the list of
# Neoqlick's Nginx sites and the function that renders one from deploy/nginx/*.template.
#
# The caller sets TEMPLATES (the templates folder) and WEB_PORT, API_PORT and UMAMI_PORT (the loopback
# ports of this stack, from .env), and has `fail` defined.

# The sites: "<conf name>|<template>|<app>|<names for the certificate>" (the first name is the
# certificate's). The apps' names are the keys of the API's apps.
SITES='neoqlick.com|neoqlick.com.conf.template||neoqlick.com www.neoqlick.com
account.neoqlick.com|account.neoqlick.com.conf.template||account.neoqlick.com
api.neoqlick.com|api.neoqlick.com.conf.template||api.neoqlick.com
admin.neoqlick.com|admin.neoqlick.com.conf.template||admin.neoqlick.com
cruising.neoqlick.com|app.conf.template|cruising|cruising.neoqlick.com
swipe.neoqlick.com|app.conf.template|swipe|swipe.neoqlick.com
videochat.neoqlick.com|app.conf.template|videochat|videochat.neoqlick.com
stats.neoqlick.com|stats.neoqlick.com.conf.template||stats.neoqlick.com'

# render TEMPLATE APP HOST: writes the site to stdout.
render() {
  template="$1"
  app="$2"
  host="$3"
  file="$TEMPLATES/$template"
  [ -f "$file" ] || fail "missing $file"
  # The marker line `#@UPLOAD@` becomes Cruising's 100 MB route, and disappears elsewhere.
  awk -v upload="$TEMPLATES/cruising-upload.conf.inc" -v app="$app" '
    /^#@UPLOAD@$/ {
      if (app == "cruising") { while ((getline line < upload) > 0) print line }
      next
    }
    { print }' "$file" |
    sed -e "s|@HOST@|$host|g" -e "s|@APP@|$app|g" \
      -e "s|@WEB_PORT@|$WEB_PORT|g" -e "s|@API_PORT@|$API_PORT|g" -e "s|@UMAMI_PORT@|$UMAMI_PORT|g"
}
