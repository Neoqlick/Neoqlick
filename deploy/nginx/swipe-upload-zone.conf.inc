# Swipe's Flash upload throttle: ten requests a minute per address (the zone's name starts with
# neoqlick_ because zone names are global to Nginx, on a server shared with other projects).
limit_req_zone $binary_remote_addr zone=neoqlick_swipe_flash_upload:1m rate=10r/m;

