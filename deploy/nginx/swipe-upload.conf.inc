    # Swipe's Flash upload: an original of up to 10 MB and the composer's overlay of up to 4 MiB, one
    # multipart request to the website's route handler. 16 MB leaves room for the multipart envelope and
    # the text fields; the website and the API refuse what is over their own limits with their own
    # codes. Only this route gets a bigger body (every other request keeps 1 MB), streamed so the
    # photo never rests in Nginx's temp files. Unlike the routes that open a Flash, it is logged like
    # any request. Any of Neoqlick's six languages.
    location ~ "^/(en|es|fr|de|it|pt)/swipe/api/flash$" {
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
