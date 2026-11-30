
    # Swipe's Flash routes (architecture 6.2.1.14): no one's opening of a Flash is written to Nginx's
    # logs. `access_log off` and `error_log /dev/null crit` replace this site's own log lines here
    # only; every other request keeps them. The optional `swipe/` is the internal route name. Proxies
    # like `location /`.
    location ~ "^/[a-z]{2}/(swipe/)?(flash|flash-file)/" {
        access_log off;
        error_log /dev/null crit;
        proxy_pass http://127.0.0.1:@WEB_PORT@;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
