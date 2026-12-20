    # Compression of what the website sends (README, "Compression"). Next.js already compresses its
    # own responses, and Nginx leaves a response that carries Content-Encoding alone; this covers the
    # ones it does not, and is where a Brotli module would be added. text/html is always compressed
    # once gzip is on, so it is not listed.
    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_min_length 512;
    gzip_types text/plain text/css text/xml text/x-component text/javascript application/javascript application/json application/manifest+json application/xml application/rss+xml image/svg+xml;
