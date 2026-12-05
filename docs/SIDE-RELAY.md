# Private side-instance relay: staged, not activated

The host relay owns two UNIX sockets under the user runtime directory. It forwards
only to the host's loopback ports 8952 (existing Board MCP), 8953 (existing registry
MCP) and 8790 (the Writing workbench: it accepts the assistants' document delegation
only from a loopback caller, so the relay is what lets the Neon container use it). A container listener on 127.0.0.1 forwards to each mounted socket. The
relay does not authenticate or issue credentials: the existing upstream services
must continue enforcing their own authentication. Anyone able to access the socket
can attempt to connect, so its directory and socket permissions matter.

Prepared files:
- systemd/neon-private-relay.service: a user unit, not installed or enabled.
- compose.side-bridge.yaml: opt-in bind mount and Neon environment.
- examples/side-registry.modules.json: registry URL, allow-list and token name.
- app/core/relay: host and container relay implementations.

Before activation:
1. Review the fixed destinations, service account, the runtime-directory ownership,
   Docker user-ID mapping, and private socket ACLs on the actual host. Confirm the
   container is the only intended consumer. The current Compose path assumes UID 1000.
2. Confirm both live services authenticate requests and review their exposed tool
   permissions. Do not expose either listener to the LAN.
3. Arrange the existing Board credential and the registry credential through a
   protected, user-authorized mechanism. Do not print them or copy them into Git.
   The registry example names a Settings token but contains no credential.
4. Install and start the user unit, build the updated image, and apply the side
   Compose files plus compose.side-bridge.yaml. This is not yet done. Ensure the
   helper service uses the same complete list of Compose files before using its
   install actions.
5. In a controlled test, check unauthenticated requests are refused, then verify
   authenticated read-only Board and registry calls from Neon. Check the relay
   remains private, and restart it once. Verify scheduler ownership before enabling
   any existing watches.

The relay deliberately refuses an already existing socket path. After an unclean
kill, an operator must establish that no process owns the socket and remove the
stale socket themselves; it is never silently unlinked.

Third destination, added 2026-11-23: `workbench` -> 127.0.0.1:8790 on the host (in the container: 127.0.0.1:18790).
The same rules apply: a fixed destination, a socket mode 0600 in the private directory, and the workbench still
authenticates every request with its own bearer token (kept in Neon's token store as `writing-workbench`, never
printed). Restarting the relay unit recreates the runtime directory, so recreate the Neon container afterwards
(its bind mount points at the old directory until then).

