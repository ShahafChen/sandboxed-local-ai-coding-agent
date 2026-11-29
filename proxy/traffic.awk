# Turns tinyproxy's log into one line per request from the agent, with the action taken:
#   2026-11-29T21:35:39Z PASS  172.30.0.130 CONNECT pypi.org:443
#   2026-11-29T21:35:43Z BLOCK 172.30.0.130 CONNECT example.com:443 (not on the allowlist)
#   2026-11-29T21:36:02Z ERROR 172.30.0.130 CONNECT nothere.org:443 (allowed, but the connection failed: ...)
# Lines that are not tinyproxy's per-request chatter (startup, warnings, errors, config errors) pass through.
# tinyproxy logs no request id: outcomes are matched to requests by host, oldest first.
function push(host, line) { req[host, ++tail[host]] = line }
function pop(host, newest,    k, line) {
  if (head[host] >= tail[host]) return host
  k = newest ? tail[host]-- : ++head[host]
  line = req[host, k]; delete req[host, k]; return line
}
function emit(action, line, why) {
  printf "%s %-5s %s%s\n", strftime("%Y-%m-%dT%H:%M:%SZ"), action, line, why ? " (" why ")" : ""
  fflush()
}
{ msg = substr($0, index($0, "]: ") + 3); split(msg, q, "\""); n = split(msg, w, " ") }
msg ~ /^Connect \(file descriptor / { client[w[4]] = w[5]; next }
msg ~ /^Request \(file descriptor / {
  last = w[6]; sub(/^[a-z]+:\/\//, "", last); sub(/[:\/].*/, "", last)
  push(last, client[w[4]] " " w[5] " " w[6]); next
}
msg ~ /^Established connection to host / { emit("PASS", pop(q[2])); next }
msg ~ /^Proxying refused on filtered / { emit("BLOCK", pop(q[2]), "not on the allowlist"); next }
msg ~ /^Unauthorized connection from / { emit("BLOCK", q[2], "client outside the sandbox network"); next }
# Refused right after its Request line, before any other request could be logged in between.
msg ~ /^Refused CONNECT method on port / { emit("BLOCK", pop(last, 1), "port " w[n] " not allowed, only 443"); next }
msg ~ /^opensock: Could not/ {
  host = msg; sub(/.* (for|to) /, "", host); sub(/:.*/, "", host)
  emit("ERROR", pop(host), "allowed, but the connection failed: " substr(msg, 11)); next
}
/^(CONNECT|INFO) / { next }
{ print; fflush() }
