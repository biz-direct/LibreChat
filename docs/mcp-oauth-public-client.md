# MCP servers with OAuth and no client secret

Some remote MCP servers support OAuth with dynamic client registration but issue only a
`client_id` and no `client_secret` (a public client, PKCE). With automatic registration LibreChat
requests `client_secret_basic`, so the token exchange can fail before any request is sent. The
callback page shows "Authentication callback failed" and the server log shows only
`OAuth token exchange failed`.

Workaround: register the client yourself and set `oauth.client_id`. With no secret configured,
LibreChat treats it as a public client (`token_endpoint_auth_method: none`).

## 1. Register a public client

Use the server's registration endpoint (see its
`/.well-known/oauth-authorization-server` metadata). The redirect URI is deployment-specific:

```
<DOMAIN_SERVER>/api/mcp/<server-name>/oauth/callback
```

```sh
curl -sS -X POST https://<mcp-host>/oauth/register \
  -H 'content-type: application/json' \
  -d '{"client_name":"LibreChat",
       "redirect_uris":["<DOMAIN_SERVER>/api/mcp/<server-name>/oauth/callback"],
       "grant_types":["authorization_code"],
       "response_types":["code"],
       "token_endpoint_auth_method":"none"}'
```

Register one client per deployment URL (local and production differ).

## 2. Add the server to `librechat.yaml`

Add the entry under the existing top-level `mcpServers:` key. A second `mcpServers:` key makes the
YAML invalid and the backend will not start.

```yaml
mcpServers:
  example:
    type: streamable-http
    url: https://<mcp-host>/mcp
    requiresOAuth: true
    oauth:
      authorization_url: https://<auth-host>/oauth/authorize
      token_url: https://<mcp-host>/oauth/token
      client_id: <PUBLIC_CLIENT_ID>
```

## 3. Verify

1. Restart the backend; the log lists the server without errors.
2. Connect it from the MCP server list and approve in the browser.
3. The log shows `Token exchange successful` and `Connection successfully established`.

## Deployment skills (optional)

Skills placed in a directory named by `DEPLOYMENT_SKILLS_DIR` (absolute path) load read-only at
startup; the log prints `Loaded N deployment skill(s)`. Use them to teach the model how to query a
connected MCP server.

Never commit `.env`, `librechat.yaml`, or tokens.
