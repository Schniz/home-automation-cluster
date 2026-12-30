# Ephemeral Proxmox VM runners (GARM)

Two runner tiers:

| Tier | Lives where | Registered to | Label | Can touch the host |
| --- | --- | --- | --- | --- |
| **elevated** | the host, one long-lived runner | `Schniz/home-automation-cluster` only | `home` | yes |
| **scoped** | a fresh Proxmox VM per job | the other repos, one pool each | `scoped` | no |

GARM (GitHub Actions Runner Manager) provisions the scoped tier with
`garm-provider-proxmox`. One queued job becomes one VM, the runner takes exactly
one job, and GARM deletes the VM when the job ends. Nothing from a scoped build
touches the host filesystem.

## How it works

```
GitHub            host:9999 (GARM)           Proxmox 192.168.31.10
  |                     |                         |
  |-- workflow_job ---->|                         |
  |                     |-- create VM ----------->|
  |                     |    cloud-init installs   |
  |                     |    an ephemeral runner  |
  |<-- runner registers-|                         |
  |-- job runs in the VM------------------------->|
  |-- job completed --->|                         |
  |                     |-- delete VM ----------->|
```

The elevated runner stays. It is already repo-scoped to
`home-automation-cluster`, so other repos cannot target it at all. GARM never
adds that repository.

## Files

| File | Purpose |
| --- | --- |
| `ansible/garm/main.yaml` | Installs GARM, `garm-cli` and `garm-provider-proxmox`, writes configs and the systemd unit |
| `ansible/garm/config.toml.j2` | GARM config (API on `:9999`, sqlite, Proxmox provider) |
| `ansible/garm/garm-provider-proxmox.toml.j2` | Proxmox provider config (API URL, VMID range, template, flavors) |
| `ansible/garm/pve-root-ca.pem` | CA certificate of the Proxmox `kamrui` node |
| `ansible/garm/runner-proxmox-extra-specs.json` | Proxmox pool extra specs: no upgrades, `runner` in the `docker` group |
| `ansible/garm/bootstrap.sh` | Bootstrap: admin, PAT, one Proxmox pool per scoped repo |
| `ansible/garm/PROXMOX.md` | Runbook for recreating the Proxmox host and rotating the API token |

## Setup

1. Prepare Proxmox (see [`PROXMOX.md`](PROXMOX.md)):

   ```sh
   garm-provider-proxmox init --yes --vmid-range 7000-7099 --image ubuntu-24.04 \
     --disk-storage local-lvm --bridge vmbr0 --pool garm-runners \
     --iso-storage garm-cloudinit --provider-api-url https://192.168.31.10:8006 \
     --provider-executable /opt/garm/providers.d/garm-provider-proxmox
   ```

   Put the token secret from `/etc/garm/proxmox-token-secret` on the Proxmox
   node into the `PROXMOX_GARM_TOKEN_SECRET` secret of the `home` environment.
   The deploy playbook installs the provider, writes
   `/etc/garm/proxmox-token-secret` and adds the provider to GARM. When the
   secret is empty, the Proxmox provider is skipped and no scoped pools are
   created.

2. Install GARM. `ansible/main.yaml` imports the GARM playbook, so a normal
   deploy does this. To apply it by hand on the host:

   ```sh
   ansible-playbook ansible/garm/main.yaml --connection=local
   ```

3. Route the webhook through Caddy. The Caddyfile lives on the host at
   `/media/SchlezExt/configs/caddy/Caddyfile`. Only the webhook path needs to be
   public; keep the admin API on localhost. Add:

   ```caddyfile
   garm.home.hagever.com {
       handle /webhooks/* {
           reverse_proxy http://192.168.31.38:9999
       }
       respond 404
   }
   ```

   The address is the host LAN IP because Caddy runs in a container. Reload
   Caddy after the change.

4. Bootstrap the scoped pools. The PAT needs `repo` and `admin:repo_hook` for a
   classic token, or repository `Administration: Read and write` and
   `Webhooks: Read and write` for a fine-grained token:

   ```sh
   GH_PAT=... GARM_ADMIN_PASSWORD=... \
     SCOPED_REPOS=Schniz/orbit,Schniz/other-repo \
     ansible/garm/bootstrap.sh
   ```

   Runner VMs reach GARM at `GARM_HOST_IP` (default `192.168.31.38`). Override
   it if the host LAN address changes.

5. Send a job to a scoped runner with the `scoped` label:

   ```yaml
   jobs:
     build:
       runs-on: [self-hosted, scoped]
   ```

`Schniz` is a user account, not an organization, so runners are registered per
repository. Each repository in `SCOPED_REPOS` gets its own GARM entity, webhook
and pool. A runner from one repository cannot run another repository's jobs.

## Pool sizing

The Proxmox defaults are the `medium` flavor (4 vCPU, 8 GiB, 40 GiB), zero warm
runners and at most four concurrent VMs per repository. Change the pool with:

```sh
garm-cli pool update <id> --min-idle-runners=1
garm-cli pool update <id> --max-runners=6
```

Change `PROXMOX_FLAVOR`, `PROXMOX_IMAGE` or `PROXMOX_ARCH` for the bootstrap
defaults, or edit the flavors in `garm-provider-proxmox.toml.j2` and redeploy.
`MIN_IDLE_RUNNERS` and `MAX_RUNNERS` only apply on the first bootstrap run.

The first job pays for image pull, boot and runner install. Set
`MIN_IDLE_RUNNERS=1` if that latency hurts.

## Proxmox provider

See [`PROXMOX.md`](PROXMOX.md) for the full runbook: recreating the setup on a
new Proxmox host and rotating the API token secret.

GARM controls the Proxmox host at `https://192.168.31.10:8006` (node `kamrui`):

- template `garm-ubuntu-2404` on `local-lvm`;
- VMIDs `7000-7099`, resource pool `garm-runners`, cloud-init storage
  `garm-cloudinit`, bridge `vmbr0`;
- API token `garm@pve!provider`;
- source of truth for the token secret is the macOS login keychain (service
  `home-automation-cluster`, account `PROXMOX_GARM_TOKEN_SECRET`), also stored
  as the GitHub `home` environment secret.

`bootstrap.sh` adds one Proxmox pool per scoped repository with the
`self-hosted,scoped` labels and the `medium` flavor. Size the Proxmox pools with
`garm-cli pool update`.

## Elevated runner

`run-playbook.yml` uses `runs-on: [self-hosted, home]`. That is the elevated
runner. It runs Ansible and Docker Compose against the host, so a disposable VM
cannot run it. If you ever add a scoped pool for `home-automation-cluster`, keep
the `home` label off it so these jobs stay on the host.

The elevated label is `home` because that is what the existing runner role
registers. Renaming it to `elevated` means re-registering the host runner and
updating the workflow.

## What this does not isolate

The VM is a separate kernel and filesystem, but it is on `vmbr0` and can reach
the host and the LAN like any other machine. Builds from untrusted pull requests
still need a network ACL or a dedicated bridge. Do not point untrusted fork PRs
at a scoped pool before that exists.

## Operations

```sh
garm-cli provider list
garm-cli pool list
garm-cli runner list
garm-cli runner show <name>
journalctl -u garm -f
```
