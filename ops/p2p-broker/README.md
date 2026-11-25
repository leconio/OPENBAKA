# Mirror service (P2P broker)

This Compose project runs the signaling broker, the H5 viewer and a STUN listener for phone mirror links. Media and touch events travel directly between the desktop host and the viewer over WebRTC; the broker never relays them.

Components:

- `broker`: Node service on `127.0.0.1:18783`. Creates temporary rooms, validates tickets and serves the H5 files. Not exposed directly.
- `edge`: Caddy on ports 80/443. Terminates HTTPS/WSS and preserves the real client address in `X-Kaka-Client-IP`.
- `stun`: coturn in STUN-only mode on port 3478 TCP and UDP.

## Requirements

- A Linux host reachable over a public IPv4 address and a domain you control. Allow the listening ports in the cloud firewall as well as on Linux.
- Docker Engine with Compose v2.
- DNS-only `A` records for your signaling hostname. Add an `AAAA` record when the server has reachable IPv6.
- Inbound TCP 80, TCP 443, TCP 3478 and UDP 3478.
- Caddy uses the address of the client connection for room binding. With this Compose setup, point DNS directly at the server and allow TCP/UDP 3478 to reach coturn.

## Build the deployment context

On the source machine, with dependencies installed:

```sh
npm ci
node scripts/p2p/build-web.mjs
node scripts/p2p/assemble-broker.mjs
```

`build-web.mjs` compiles the H5 viewer and writes a source snapshot and per-file hashes. `assemble-broker.mjs` verifies those hashes and prints the deployment directory:

```text
{"sourceSnapshotId":"<build-id>","target":".../artifacts/p2p-broker/<build-id>"}
```

Copy the **contents** of the printed `target` directory into `~/openbaka-p2p-context/` on the server. It contains the built `app/`, `web/`, `Dockerfile`, `compose.yaml`, `Caddyfile`, `nftables.conf`, and the firewall unit. Keep the complete `sourceSnapshotId` for the server's `.env`.

## First install

Run these commands on the Linux server after uploading the deployment context. The paths below match the bundled firewall unit.

```sh
sudo mkdir -p /opt/kakabaka-p2p
sudo rsync -a "$HOME/openbaka-p2p-context/" /opt/kakabaka-p2p/
cd /opt/kakabaka-p2p
sudo install -d -m 0750 -o 1000 -g 1000 state tls edge-config keys

# Initialize two independent keys and preserve existing files.
sudo sh -eu -c '
  umask 077
  set -C
  for key in signing host; do
    if [ ! -e "keys/$key" ]; then openssl rand -hex 32 > "keys/$key"; fi
  done
  chown 1000:1000 keys/signing keys/host
  chmod 0600 keys/signing keys/host
'
```

`keys/signing` signs room tickets and viewer-IP digests. `keys/host` enables authenticated rooms and operator diagnostics. Ordinary desktop links use the rate-limited temporary-room API and do not need the host key.

Create `/opt/kakabaka-p2p/.env`:

```dotenv
KAKA_BUILD_ID=<build-id printed by assemble-broker.mjs>
KAKA_PUBLIC_HOST=mirror.example.com
KAKA_STUN_IPV4=203.0.113.10
KAKA_STUN_IPV6=2001:db8::10
```

`KAKA_PUBLIC_HOST` is the bare DNS name used for Caddy's certificate. Set `KAKA_STUN_IPV4` and `KAKA_STUN_IPV6` to the local addresses coturn can bind. Use `ip -brief address` to check them. A cloud VM may have a private address on its network interface and a separate public IP in DNS. On an IPv4-only host, remove the IPv6 `--listening-ip` line from `compose.yaml` and omit `KAKA_STUN_IPV6` from `.env`.

Open the host firewall. For example, with `ufw`:

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
```

Install the optional nftables ingress limits for STUN:

```sh
sudo cp kakabaka-stun-firewall.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kakabaka-stun-firewall
```

The unit loads `/opt/kakabaka-p2p/nftables.conf`; update the path there if you deploy elsewhere. It rejects malformed datagrams and rate-limits UDP and new TCP connections per source address.

Start and verify:

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl -fsS https://mirror.example.com/p2p/api/health
```

A healthy response includes:

```json
{
  "service": "kakabaka-p2p-broker",
  "protocolVersion": 2,
  "transport": "direct-only",
  "oneTimeLinks": true,
  "invitationPolicy": "first-video-ip",
  "temporaryRooms": true,
  "build": "<build-id>",
  "tcpStun": "mirror.example.com:3478"
}
```

Check that `broker` and `stun` are healthy in `docker compose ps`, that Caddy is running, and that the public HTTPS response reports the same `build` as the deployment context. The desktop connection check reads the HTTPS health endpoint. Verify WSS and direct media by opening a real view link from another network. Check port 3478 separately over TCP and UDP.

| Symptom | What to check |
| --- | --- |
| HTTPS fails or Caddy restarts | Verify DNS for `KAKA_PUBLIC_HOST`, inbound TCP 80/443, and the Caddy logs |
| The broker cannot open the database or key files | Inspect owners and permissions of `state/` and `keys/` for container UID 1000 |
| coturn fails to start | Confirm the configured addresses exist on the host and nothing else listens on 3478 |
| Health succeeds and the viewer stays on the connection screen | Check the WSS connection and STUN on both transports. Test with an independent viewer network and inspect the desktop's direct-path status |

Use `docker compose logs --tail 80 broker edge stun` for local diagnostics. Remove credentials, private links, and personal data before sharing logs.

## Connect the desktop app

Open **Settings → Network → Network traversal**, enter `https://mirror.example.com/p2p`, and choose **Save address**. The address must end in `/p2p`; the app derives `mirror.example.com:3478` for STUN.

For unattended installs, create `<data-folder>/p2p/host-config.json` or point `KAKA_P2P_CONFIG` at a JSON file. The data folder is available from **Settings → Data controls → Open data folder**.

```json
{
  "broker": "https://mirror.example.com/p2p",
  "tcpSTUN": "mirror.example.com:3478",
  "udpSTUN": ["mirror.example.com:3478"]
}
```

Optional transport fields include `tcpFallbacks` (array), `tcpBindPort` (integer), `httpKeepalive` (`host:port`), and `scrcpyServerPath` (absolute path). A configuration with `broker` alone uses temporary rooms. To select authenticated rooms, add `apiKey` with the value in `keys/host` to the same private configuration file. Saving a STUN change for the same broker preserves its key. Treat the host key as a credential and keep it out of screenshots and version control.

## Upgrade and rollback

1. Keep the previous build context and its `sourceSnapshotId` for rollback.
2. Copy in the new context and retain `.env`, `state/`, `tls/`, `edge-config/`, and `keys/`. Reapply local Compose adjustments such as the IPv4-only listener.
3. Set `KAKA_BUILD_ID` to the new digest, run `docker compose config --quiet`, then run `docker compose up -d --build`.
4. Check that `/p2p/api/health` reports the new build and open a new view link from another network.

For rollback, restore the previous context and its build ID, then build and start the services again with the same state, TLS files, and keys.

## Security model

- Links are random, one-time and expire after 15 minutes by default.
- When video starts, the room binds to the viewer's public IP. Refreshing from that IP works until expiry; a different IP cannot reuse the invitation.
- Rate limits apply to room creation, joins and signaling, per source address and in total.
- The H5 page keeps its ticket in memory only.
- Viewers open in view mode. Remote touch is allowed only after the desktop grants control and the native host verifies the per-grant credentials.
- The broker stores only a keyed digest of the viewing IP. It does not store video, touch events or messages.
- The broker must see the real client address. Keep Caddy in front and keep the broker port private. Do not proxy through a service that rewrites `Host` or drops `X-Kaka-Client-IP`.

The desktop computer must keep running. Direct connections can still fail behind symmetric NAT, corporate firewalls or networks that block WebRTC; there is no TURN relay.
