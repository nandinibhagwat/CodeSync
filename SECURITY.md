# Security

## Reporting a problem

Please report vulnerabilities through [a private security advisory](https://github.com/nandinibhagwat/CodeSync/security/advisories/new), not a public issue. Include the steps to reproduce it and what an attacker could do.

Only the latest version on `main` is maintained.

## Running your own copy

- Use a long, random `JWT_SECRET_KEY`. The server does not start without one.
- Set `NODE_ENV=production` behind HTTPS, so that the session cookie is marked secure.
- Set `ALLOWED_ORIGINS` to your own frontend only.

## Known limits

- Rate limits are kept in memory, so they apply to each server process separately.
- A session cannot be revoked before it expires after seven days. Signing out only removes the cookie from that browser.
- Questions to the AI assistant are sent to Cohere. Do not paste secrets into them.
