# Cloudflare settings for example.com

These settings live in the Cloudflare dashboard. No other generated file applies them: use this page as a checklist.

## SSL/TLS

Mode: **Full**. HTTPS on port 443 to your server, but any certificate is accepted, even a self-signed one. Encrypted, yet Cloudflare cannot tell your server from an impostor.

Dashboard: SSL/TLS > Overview > Configure.
Docs: https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/

Always Use HTTPS: **off**. http:// requests are passed on as they are.

Dashboard: SSL/TLS > Edge Certificates > Always Use HTTPS.
Docs: https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/

## WAF custom rules

No custom rules.

## Cache rules

No cache rules.

## Proxied records

- example.com (A 203.0.113.2)
- api.example.com (A 203.0.113.2)
