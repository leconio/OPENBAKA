# Mirror service (P2P broker)

This Compose project runs the signaling broker, the H5 viewer and a STUN listener for phone mirror links. Media and touch events travel directly between the desktop host and the viewer over WebRTC; the broker never relays them.

Components:

- `broker`: Node service on `127.0.0.1:18783`. Creates temporary rooms, validates tickets and serves the H5 files. Not exposed directly.
- `edge`: Caddy on ports 80/443. Terminates HTTPS/WSS and preserves the real client address in `X-Kaka-Client-IP`.
- `stun`: coturn in STUN-only mode on port 3478 TCP and UDP.

## Requirements

- A Linux host with a public IPv4 address and a domain you control.
- Docker Engine with Compose v2.
- DNS-only `A` and `AAAA` records for `mirror.example.com`. Replace the example host with your own.
- Inbound TCP 80, TCP 443, TCP 3478 and UDP 3478.
- Do not put a CDN or HTTP proxy in front of this host. Cloudflare's proxy, for example, breaks WSS/STUN and hides the viewer address used for link binding.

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

Copy the contents of that directory to the server, for example `/opt/kakabaka-p2p`. It contains the built `app/`, `web/`, `Dockerfile`, `compose.yaml`, `Caddyfile`, `nftables.conf` and the firewall unit.

## First install

```sh
sudo mkdir -p /opt/kakabaka-p2p
sudo rsync -a artifacts/p2p-broker/<build-id>/ /opt/kakabaka-p2p/
cd /opt/kakabaka-p2p
sudo mkdir -p state tls edge-config keys
sudo chown -R 1000:1000 state tls edge-config keys

# Two independent random secrets, at least 32 characters.
openssl rand -hex 32 | sudo tee keys/signing >/dev/null
openssl rand -hex 32 | sudo tee keys/host >/dev/null
sudo chown 1000:1000 keys/signing keys/host
sudo chmod 600 keys/signing keys/host
```

`keys/signing` signs room tickets and viewer-IP digests. `keys/host` enables authenticated rooms and operator diagnostics. Ordinary desktop links use the rate-limited temporary-room API and do not need the host key.

Create `/opt/kakabaka-p2p/.env`:

```dotenv
KAKA_BUILD_ID=<build-id printed by assemble-broker.mjs>
KAKA_PUBLIC_HOST=mirror.example.com
KAKA_STUN_IPV4=203.0.113.10
KAKA_STUN_IPV6=2001:db8::10
```

`KAKA_PUBLIC_HOST` must match the DNS name and Caddy's certificate. `KAKA_STUN_IPV4` and `KAKA_STUN_IPV6` are the addresses coturn binds. If the server has no public IPv6 address, edit `compose.yaml`, remove the `--listening-ip=${KAKA_STUN_IPV6...}` argument and the `KAKA_STUN_IPV6` variable, and open only IPv4 STUN.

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

Also check WSS from outside the host and STUN over UDP and TCP 3478. The settings page reports these results after you save the address.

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

Optional transport fields: `tcpFallbacks` (array), `tcpBindPort` (integer), `httpKeepalive` (`host:port`) and `scrcpyServerPath` (absolute path). A configuration with `broker` and no `apiKey` uses temporary rooms. An `apiKey` switches to authenticated rooms and requires the same value as `keys/host`; do not combine `apiKey` with temporary rooms.

## Upgrade and rollback

Deploy the new build context, keep `state`, `tls`, `edge-config` and `keys`, update `KAKA_BUILD_ID` in `.env`, then run `docker compose up -d --build`. Keep `state` during a normal rollback so room binding and expiry stay consistent. Verify `/p2p/api/health` reports the expected build.

## Security model

- Links are random, one-time and expire after 15 minutes by default.
- When video starts, the room binds to the viewer's public IP. Refreshing from that IP works until expiry; a different IP cannot reuse the invitation.
- Rate limits apply to room creation, joins and signaling, per source address and in total.
- The H5 page keeps its ticket in memory only.
- Viewers open in view mode. Remote touch is allowed only after the desktop grants control and the native host verifies the per-grant credentials.
- The broker stores only a keyed digest of the viewing IP. It does not store video, touch events or messages.
- The broker must see the real client address. Keep Caddy in front and keep the broker port private. Do not proxy through a service that rewrites `Host` or drops `X-Kaka-Client-IP`.

The desktop computer must keep running. Direct connections can still fail behind symmetric NAT, corporate firewalls or networks that block WebRTC; there is no TURN relay.
