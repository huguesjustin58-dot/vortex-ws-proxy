# Vortex WS Proxy

A WebSocket relay intended to run on Google Cloud Run and forward selected paths to Vortex VPN Xray WebSocket inbounds.

## Routing

| Incoming path | Upstream |
|---|---|
| `/revendeur1` | `ws://156.67.101.98:10000/revendeur1` |
| `/revendeur2` | `ws://77.216.151.82:10000/revendeur2` |

The paths and port must exactly match the Xray inbounds on the VPS servers. This proxy does not create or change Xray inbounds.

## Local run

Requirements: Node.js 20+.

```bash
cp .env.example .env
npm install
# Set ROUTES_JSON and a strong PROXY_TOKEN in your environment.
npm start
```

Health check: `GET /healthz`.

For WebSocket requests, clients connect to `/revendeur1` or `/revendeur2`. If `PROXY_TOKEN` is configured, the client must send `X-Vortex-Token: <token>` or `Authorization: Bearer <token>` during the WebSocket handshake. Confirm that the Vortex VPN client supports sending this header before enabling the token.

## Container

```bash
docker build -t vortex-ws-proxy .
docker run --rm -p 8080:8080 \
  -e 'ROUTES_JSON={"/revendeur1":"ws://156.67.101.98:10000/revendeur1","/revendeur2":"ws://77.216.151.82:10000/revendeur2"}' \
  vortex-ws-proxy
```

## Google Cloud Run deployment

Enable Cloud Run, Cloud Build, and Artifact Registry APIs; authenticate with `gcloud`; select the intended Google Cloud project.

Build and deploy:

```bash
gcloud builds submit --config cloudbuild.yaml
```

The included Cloud Build file uses `us-central1` as a starter region. Change it to a region appropriate for your users and latency tests.

Set `ROUTES_JSON` and `PROXY_TOKEN` in Cloud Run configuration. Store `PROXY_TOKEN` in Secret Manager rather than committing it to Git. Do not enable unauthenticated proxy traffic without understanding the abuse risk. Cloud Run's service-level IAM authentication is distinct from the WebSocket token used by this application.

## Security and production checklist

- Prefer `wss://` upstreams with valid certificates; TLS certificate validation is enabled.
- The example upstreams use plain `ws://`, so the VPS-to-Cloud-Run leg is not encrypted. Do not treat this as production-secure. Configure TLS on the VPS inbounds or use a private authenticated network before production.
- Restrict VPS firewall access to the required source ranges/network design; do not expose the Xray inbound broadly without a deliberate policy.
- If enabling `PROXY_TOKEN`, ensure the mobile client can send the handshake header. Never put secrets in a URL path or commit them.
- Cloud Run WebSocket connections are long-lived HTTP requests subject to Cloud Run request timeout and instance lifecycle limits. Set an appropriate timeout and test reconnect behavior.
- Load-test and measure latency on Orange and MTN Cameroon before rollout.
- This relay forwards WebSocket frames; it does not implement VLESS authentication. Xray remains responsible for VLESS UUID/authentication.

## Current deployment status

Source scaffold only. No Cloud Run service, DNS, TLS certificate, firewall rule, or VPS configuration has been changed by generating this repository package.
