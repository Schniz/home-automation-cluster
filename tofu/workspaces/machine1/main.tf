variable "example_vm_enabled" {
  description = "Create the example VM. Off by default."
  type        = bool
  default     = false
}

variable "runner_vm_cpus" {
  description = "vCPUs for each ephemeral GARM runner VM."
  type        = number
  default     = 4
}

variable "runner_vm_memory" {
  description = "Memory limit for each ephemeral GARM runner VM."
  type        = string
  default     = "8GiB"
}

# GARM uses this profile as the pool flavor. The default profile supplies the
# root disk and the NIC, so this only sets CPU and memory limits.
resource "incus_profile" "garm_vm" {
  name = "garm-vm"

  config = {
    "limits.cpu"    = tostring(var.runner_vm_cpus)
    "limits.memory" = var.runner_vm_memory
  }
}

resource "incus_instance" "example_vm" {
  count = var.example_vm_enabled ? 1 : 0

  name  = "example-vm"
  image = "images:ubuntu/24.04"
  type  = "virtual-machine"

  config = {
    "boot.autostart" = true
    "limits.cpu"     = 2
    "limits.memory"  = "2GiB"
  }

  wait_for {
    type = "agent"
  }
}

output "instances" {
  value = {
    for name, i in incus_instance.example_vm : name => {
      status = i.status
      ipv4   = i.ipv4_address
    }
  }
}
