#!/bin/sh
# Shared by deploy/setup-nginx.sh and deploy/switch-to-neoqlick.sh (sourced, never run): the list of
# Neoqlick's Nginx sites and the function that renders one from deploy/nginx/*.template.
#
# The caller sets TEMPLATES (the templates folder) and WEB_PORT, API_PORT and UMAMI_PORT (the loopback
# ports of this stack, from .env), and has `fail` defined.

# The sites: "<conf name>|<template>|<app>|<names for the certificate>" (the first name is the
# certificate's). The apps' names are the keys of the API's apps.
# shellcheck disable=SC2034 # read by the scripts that source this file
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
  # The marker line `#@UPLOAD@` becomes Cruising's 100 MB route or Swipe's Flash upload route, and
  # `#@FLASH@` Swipe's Flash routes (out of the logs); each disappears for every other app. `#@GZIP@`
  # becomes the compression settings (gzip.conf.inc) in every site that proxies the website.
  flash_inc="$TEMPLATES/swipe-flash.conf.inc"
  swipe_upload_inc="$TEMPLATES/swipe-upload.conf.inc"
  swipe_zone_inc="$TEMPLATES/swipe-upload-zone.conf.inc"
  if [ "$app" = swipe ]; then
    [ -f "$flash_inc" ] || fail "missing $flash_inc"
    [ -f "$swipe_upload_inc" ] || fail "missing $swipe_upload_inc"
    [ -f "$swipe_zone_inc" ] || fail "missing $swipe_zone_inc"
  fi
  gzip_inc="$TEMPLATES/gzip.conf.inc"
  [ -f "$gzip_inc" ] || fail "missing $gzip_inc"
  awk -v upload="$TEMPLATES/cruising-upload.conf.inc" -v swipe_upload="$swipe_upload_inc" \
    -v gzip="$gzip_inc" \
    -v swipe_zone="$swipe_zone_inc" \
    -v flash="$flash_inc" -v app="$app" '
    /^#@UPLOADZONE@$/ {
      if (app == "swipe") { while ((getline line < swipe_zone) > 0) print line }
      next
    }
    /^#@GZIP@$/ {
      while ((getline line < gzip) > 0) print line
      close(gzip)
      next
    }
    /^#@UPLOAD@$/ {
      if (app == "cruising") { while ((getline line < upload) > 0) print line }
      if (app == "swipe") { while ((getline line < swipe_upload) > 0) print line }
      next
    }
    /^#@FLASH@$/ {
      if (app == "swipe") { while ((getline line < flash) > 0) print line }
      next
    }
    { print }' "$file" |
    sed -e "s|@HOST@|$host|g" -e "s|@APP@|$app|g" \
      -e "s|@WEB_PORT@|$WEB_PORT|g" -e "s|@API_PORT@|$API_PORT|g" -e "s|@UMAMI_PORT@|$UMAMI_PORT|g"
}

# nginx_worker_user: the user Nginx's workers run as (the `user` directive of nginx.conf; without
# one, www-data, nginx or nobody, whichever exists). They reopen their logs by path after a rotation.
nginx_worker_user() {
  worker="$(sed -n 's/^[[:space:]]*user[[:space:]][[:space:]]*\([A-Za-z0-9_.-]*\).*/\1/p' "${NGINX_CONF:-/etc/nginx/nginx.conf}" 2>/dev/null | head -n 1)"
  if [ -z "$worker" ]; then
    for candidate in www-data nginx nobody; do
      if id "$candidate" >/dev/null 2>&1; then worker="$candidate" && break; fi
    done
  fi
  id "$worker" >/dev/null 2>&1 || fail "can't tell which user Nginx's workers run as (set 'user' in nginx.conf)"
  printf '%s\n' "$worker"
}

# ensure_log_dir: the folder of the sites' own logs (/var/log/nginx/neoqlick, set up by
# deploy/setup-server.sh). Every rendered site writes its logs there and `nginx -t` fails when the
# folder is missing, so the scripts that write a site make sure it exists first. It belongs to root
# with the workers' group, mode 750 (the workers reopen the files by path after a rotation, which
# fails with "Permission denied" in a folder they can't enter); a folder made wrongly is corrected.
# Only that folder and the .log files in it.
ensure_log_dir() {
  log_dir=/var/log/nginx/neoqlick
  log_user="$(nginx_worker_user)"
  log_group="$(id -gn "$log_user")"
  install -d -o root -g "$log_group" -m 750 "$log_dir"
  chown "root:$log_group" "$log_dir"
  chmod 750 "$log_dir"
  for existing in "$log_dir"/*.log; do
    if [ -e "$existing" ]; then chown -h "$log_user" "$existing"; fi
  done
}

# quiet_redirect_block SITE: certbot's port 80 block of the Swipe site (the redirect it adds, with
# only `listen`, `server_name` and a redirect) has no log lines of its own, so Flash paths would reach
# the server's common log. Gives each server block of the file that listens on 80 and has no
# access_log yet this site's two log lines, with the Flash routes' access log off. Idempotent.
quiet_redirect_block() {
  site="$1"
  host="$(basename "$site" .conf)"
  awk -v host="$host" '
    function flush(   i) { for (i = 1; i <= n; i++) print buf[i]; n = 0 }
    /^server[ \t]*\{/ { inblock = 1; n = 0; has80 = 0; hasLog = 0; has443 = 0 }
    {
      if (inblock) {
        buf[++n] = $0
        if ($0 ~ /listen[ \t]+(\[::\]:|[0-9.]*:)?80[ \t;]/) has80 = 1
        if ($0 ~ /listen[ \t].*443/) has443 = 1
        if ($0 ~ /access_log/) hasLog = 1
        if ($0 ~ /^}/) {
          inblock = 0
          if (has80 && !has443 && !hasLog) {
            for (i = 1; i <= n; i++) {
              print buf[i]
              if (buf[i] ~ /^[ \t]*server_name[ \t]/) {
                print "    access_log off;"
                print "    error_log /var/log/nginx/neoqlick/" host ".error.log emerg;"
              }
            }
            n = 0
          } else flush()
        }
        next
      }
      print
    }' "$site" >"$site.new" && cat "$site.new" >"$site" && rm -f "$site.new"
}
