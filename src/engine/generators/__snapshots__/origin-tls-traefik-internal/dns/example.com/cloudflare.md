# Cloudflare settings for example.com

These settings live in the Cloudflare dashboard. No other generated file applies them: use this page as a checklist.

## SSL/TLS

Mode: **Full (strict)**. HTTPS on port 443 to your server, and the certificate must be valid: issued by a public CA or by Cloudflare Origin CA. The setting to aim for.

Dashboard: SSL/TLS > Overview > Configure.
Docs: https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/

Always Use HTTPS: **on**. Every http:// request is redirected to https:// at the edge, before it reaches your server.

Dashboard: SSL/TLS > Edge Certificates > Always Use HTTPS.
Docs: https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/

## WAF custom rules

Rules run top to bottom and the first match decides; the request never reaches your server when it is blocked.

1. Block admin: Block when `(starts_with(http.request.uri.path, "/admin"))`

Dashboard: Security > WAF > Custom rules > Create rule > Edit expression.
Docs: https://developers.cloudflare.com/waf/custom-rules/

## Cache rules

- Paths starting with `/static`: cache at the edge for 3600 s (Edge TTL, "Override origin"). Infra Lab simulates 90% of these requests as cache hits; the real ratio depends on your traffic.

Dashboard: Caching > Cache Rules > Create rule.
Docs: https://developers.cloudflare.com/cache/how-to/cache-rules/

## Proxied records

- app.example.com (A 203.0.113.2)
