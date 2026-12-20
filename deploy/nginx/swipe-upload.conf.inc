    # Swipe's Flash upload: an original of up to 10 MB and the composer's overlay of up to 4 MiB, one
    # multipart request, to the website's route handler by its own folder address (as Cruising's media
    # upload: the website's proxy leaves this path out of its matcher, because it would buffer the body
    # in memory before the route could answer 401, and the route checks the session itself). Only this
    # exact path gets the bigger body; every other request keeps 1 MB, the public form
    # /{locale}/api/flash included. 16 MB leaves room for the multipart envelope and the text fields;
    # the website and the API refuse what is over their own limits with their own codes. Streamed, so
    # the photo never rests in Nginx's temp files. Throttled per address (the zone is declared at the
    # top of the site file); the refusal comes before the body is read. Unlike the routes that open a
    # Flash, it is logged like any request. Any of Neoqlick's seven languages.
    location ~ "^/(en|es|fr|de|it|pt|pt-br)/swipe/api/flash$" {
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
