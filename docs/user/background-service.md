# Running T3 Code in the background

## Manage the service

Install the `mn` CLI first ([Command line](./install.md#command-line)), then run these commands on the host machine:

| Task                                    | Command                                                   |
| --------------------------------------- | --------------------------------------------------------- |
| Set up access from other devices        | `mn up`                                                   |
| Check how other devices reach it        | `mn status`                                               |
| Install and start (or repair)           | `mn service install`                                      |
| Check status and log path               | `mn service status`                                       |
| Update to a newer release               | `mn update`                                               |
| Restart                                 | `mn service restart`                                      |
| Stop and remove from startup            | `mn service uninstall`                                    |
| Remove service, launcher, and downloads | `mn uninstall` (keeps `~/.t3/userdata` and `service.env`) |

- Pairing codes are never written to logs; run `mn pair` or `mn up` on the host to connect a device.
- `mn update` asks before restarting (pass `--yes` in scripts). Pin a version with `mn update 0.0.42`, switch tracks with `--channel nightly`, or downgrade with `--allow-downgrade`.

## Use the desktop app on the same computer

Only one server can use a T3 home at a time. If the service is already running when you open the desktop app, choose **Turn off and open**. This turns off **Settings → Environments → Local environment** and leaves the service running.

If your projects don't appear, sign in to T3 Connect, or run `mn pair` and add the link in **Settings → Environments**. To go back to the app's own server, run `mn service uninstall`, then turn **Local environment** back on.

## Local network access

See [remote pairing](./remote-access.md#pair-over-a-lan-or-private-network). Linux VMs automatically expose only Tailscale for direct access. Use `mn up --lan` to enable LAN or `mn up --no-lan` to stop. On untrusted networks set `T3CODE_HOST=127.0.0.1` in `service.env` to keep traffic inside Connect. It overrides `T3CODE_LAN`.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your T3 home directory (`~/.t3/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
T3CODE_PORT=3773
T3CODE_HOST=127.0.0.1
```

- `PATH`, `T3CODE_HOME`, `T3_BOOT_SERVICE_UNIT`, and `T3_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `mn service restart` after editing (and `chmod 600 ~/.t3/service.env` if it holds secrets).

If an agent is missing, set **Settings → Providers → Command** to its absolute path on the host. After restarting, check `mn service status` and refresh the provider.

## Keep running after logout

- Linux needs systemd user services and lingering. For memory pressure run `mn service protect` as your user, review the changes before granting sudo, then restart the service. Reverse with `mn service protect --undo`.
- On macOS and Windows stay logged in and lock the screen. On macOS, if protected folders fail, grant Full Disk Access to the `mn` path in `~/Library/LaunchAgents/com.t3tools.t3code.service.plist`.

### Limit agent memory and CPU

On Linux hosts with systemd user scopes, put overrides in `~/.t3/service.env` and run `mn service restart`. All agents under the same user share these limits. For example, to start throttling at 2 GiB, cap memory at 3 GiB and allow up to one and a half CPUs, use

```dotenv
MNCODE_AGENT_MEMORY_HIGH_MB=2048
MNCODE_AGENT_MEMORY_MAX_MB=3072
MNCODE_AGENT_CPU_QUOTA=150%
```

To leave room for other services as RAM changes, use `MNCODE_AGENT_RESERVED_MEMORY_MB` to subtract a reserve before calculating the defaults. An explicit high or maximum replaces that default. Memory values are positive whole MiB, bounded by 256 MiB and installed RAM. The throttle cannot exceed the maximum. Without swap, throttling stays off unless you explicitly set it.

Invalid values are ignored. The equivalent `T3CODE_` names take precedence. Remove overrides and restart to restore memory defaults. To clear a runtime CPU quota, remove its variable and run `systemctl --user set-property --runtime app-t3code-agents.slice CPUQuota=` if you set that quota here.

## Troubleshooting

Run `mn service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"` (or `ssh -t your-server '...'`), then retry setup as your normal user. Never run T3 Code as root. |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and verify `systemd-logind`.                                                           |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to verify systemd user support.                                                                |
| `service-disabled` / `service-stopped` | Check the log and `systemctl --user status t3code.service`, then run `mn service install`.                                                      |
| `restart-pending`                      | Run `mn service restart` to switch to the newly installed version.                                                                              |

For T3 Connect issues, see [T3 Connect troubleshooting](./t3-connect-troubleshooting.md).

## Reclaim database space

**Settings → Labs → Delete old tool calls** permanently removes older tool details and reasoning above 1 GiB, including inactive subagent output after two days and ordinary thread output after 30. Compaction can shorten older calls after two days. Messages remain. Turn this off on each host to stop deletion. Lost details stay lost and long outputs can still be truncated.

Space returns gradually. **Settings → Maintenance → Reclaim** forces compaction and **stops running agents**. Older databases need this once before they shrink automatically.

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
mn doctor          # Interactive repair (auto-stops/restarts a background service)
mn doctor --dry-run
mn doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `mn doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and threads exist in the current database (`--fix` never deletes it automatically).
