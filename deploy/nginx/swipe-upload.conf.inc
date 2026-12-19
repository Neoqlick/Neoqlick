    # Swipe's Flash upload: an original of up to 10 MB and the composer's overlay of up to 4 MiB, one
    # multipart request. The browser uses the host's public address, /{locale}/api/flash (the website
    # rewrites it to its route under swipe/); only that form gets the bigger body, so the folder form
    # /{locale}/swipe/api/flash keeps 1 MB like everything else. 16 MB leaves room for the multipart
    # envelope and the text fields; the website and the API refuse what is over their own limits with
    # their own codes. Streamed, so the photo never rests in Nginx's temp files. Throttled per address
    # (the zone is declared at the top of the site file) because the website's proxy buffers the body
    # before the route can answer 401; the refusal comes before the body is read. Unlike the routes
    # that open a Flash, it is logged like any request. Any of Neoqlick's six languages.
    location ~ "^/(en|es|fr|de|it|pt)/api/flash$" {
        limit_req zone=neoqlick_swipe_flash_upload burst=8 nodelay;
        limit_req_status 429;
        client_max_body_size 16m;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        proxy_pass http://127.0.0.1:@WEB_PORT@;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
