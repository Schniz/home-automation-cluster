# Tang

Network unlock for LUKS disks (Clevis). Runs on the main machine, LAN only.

- URL: `http://192.168.31.38:7500`
- Thumbprint: `d7zVvaM60gr4lp30hrOw7L-dJY_vKsVfW5_aerASGwc`
- Keys: `keys/*.jwk.secret` (git-secret). They are the backup. **Do not regenerate them**: all bindings break.

The router must have a DHCP reservation for `192.168.31.38`. Do not forward port 7500.

## Bind a client (Arch / Omarchy)

Keep your passphrase. It is the fallback.

```sh
sudo pacman -S clevis curl mkinitcpio-nfs-utils
yay -S mkinitcpio-clevis-hook
sudo clevis luks bind -d /dev/<luks-partition> tang \
  '{"url":"http://192.168.31.38:7500","thp":"d7zVvaM60gr4lp30hrOw7L-dJY_vKsVfW5_aerASGwc"}'
```

Then configure the initramfs: https://wiki.archlinux.org/title/Clevis#Mkinitcpio_hook

The initramfs needs a network. The stock `net` hook is for wired network only, not Wi-Fi.
