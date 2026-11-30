
    # Swipe's Flash routes (architecture 6.2.1.14): no opening of a Flash is written to Nginx's logs.
    # `access_log off` is this location's; the error log is this site's own at level emerg, so only a
    # crash-level line (never a request) can appear. (`error_log /dev/null crit` would make Nginx chown
    # /dev/null to its worker user on every reopen, on a server shared with other projects.) The
    # language prefix and `swipe/` are optional. Proxies like `location /`.
    location ~ "^(/[a-z]{2})?/(swipe/)?(flash|flash-file)/" {
        access_log off;
        error_log /var/log/nginx/neoqlick/@HOST@.error.log emerg;
        proxy_pass http://127.0.0.1:@WEB_PORT@;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
