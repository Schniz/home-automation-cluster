# machine2 workspace (OpenTofu + Incus)

Manages Incus system containers and VMs on machine2 (Arch Linux).

Ansible (`ansible/machine2.yaml`) installs OpenTofu and Incus, initializes Incus, and applies this workspace.

## State

State is local: `/var/lib/tofu/machine2/terraform.tfstate`, owned by the runner user. It lives outside the repo, so checkouts can't delete it. Back it up. Do not commit it.

## Plan on PR

`.github/workflows/tofu-plan.yml` runs `tofu plan` for this workspace on the machine2 runner.
