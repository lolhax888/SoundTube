# Install on Linux

Steps 1–3 install and run SoundTube manually. Steps 4–5 optionally give it a stable local address and start its server at boot. Run the setup scripts as your normal desktop user; they ask for `sudo` only when changing system settings. If another app already uses port 5173, stop it before starting SoundTube.

## 1. Install Node.js and npm

Use Node.js 20 or newer. Check first:

```sh
node --version
npm --version
```

Package versions vary by distribution release. Use your distribution's package manager if it offers Node.js 20 or newer, or follow [Node.js's official package manager instructions](https://nodejs.org/en/download/package-manager) for a supported install.

| Distribution | Typical package command | Note |
| --- | --- | --- |
| Ubuntu / Debian | `sudo apt update && sudo apt install nodejs npm` | Check `node --version`; older releases may need a newer Node source. |
| Fedora | `sudo dnf install nodejs npm` | Check the installed major version. |
| Arch / Manjaro | `sudo pacman -S nodejs npm` | Check the installed major version. |
| openSUSE | `sudo zypper install nodejs20 npm20` | Package names can differ by release; check with `zypper search nodejs`. |

If your system packages are too old, install a current Node version by the official method linked above, reopen the terminal, and verify both commands again. This guide has not been validated on every distribution.

## 2. Get the source and configure credentials

Download or clone this repository, enter its directory, and run:

```sh
npm ci
cp .env.example .env
```

Edit `.env` with a text editor. Add your own YouTube key and SoundCloud app credentials; see [provider setup](PROVIDERS.md). Never paste credentials into a GitHub issue or commit `.env`.

## 3. Build and start

```sh
npm run build
npm run start:lan
```

The built app listens on port 5173 on all network interfaces. Open `http://127.0.0.1:5173/` on the playback PC. Other devices on the same private LAN use `http://HOST_IP:5173/`. Guests can enter the code shown on the host screen or request access; the host approves requests in their browser. To find the host address, try `hostname -I` or inspect your network settings. Keep the terminal and host browser open while listening.

If the host firewall blocks guests, allow TCP port 5173 from your **local subnet only**. Firewall commands depend on your distribution and network configuration; avoid opening the port to the internet.

## 4. Optional stable `.local` name with Avahi

Your PC's IP address can change when the router assigns a new one. Avahi announces a name over the local network using mDNS, so guests can use `http://soundtube.local:5173/`. This does **not** create a public internet domain or require an account. The setup script sets Avahi's advertised name; it does not rename your Linux PC or change its system hostname.

Install Avahi **on the playback PC** first. Use the command for your distribution:

| Distribution | Install Avahi |
| --- | --- |
| Ubuntu / Debian | `sudo apt install avahi-daemon avahi-utils` |
| Fedora | `sudo dnf install avahi avahi-tools` |
| Arch / Manjaro | `sudo pacman -S avahi` |
| openSUSE | Search for `avahi` and its utilities with `zypper search avahi`; package names vary by release. |

From the SoundTube folder, run:

```sh
bash scripts/setup-local-name.sh soundtube
```

You can choose another name, such as `livingroom`, by replacing `soundtube`. Use lowercase letters, digits, and hyphens, starting with a letter. Choose a name that no other device uses. The script backs up `/etc/avahi/avahi-daemon.conf` to `/etc/avahi/avahi-daemon.conf.soundtube.bak`, sets the Avahi `host-name` and `.local` domain, then enables and restarts `avahi-daemon.service`. It does not edit your router or firewall. To change the name later, rerun it with the new name.

Check that Avahi is running and resolving the name:

```sh
systemctl status avahi-daemon.service
avahi-resolve-host-name soundtube.local
```

Then open `http://soundtube.local:5173/` **on another device**. Test the browser address, not just the lookup command on the host. If the name works on the host but not on a guest, confirm both devices are on the same LAN and that guest Wi-Fi, VLANs, or the router are not blocking multicast. A host firewall may also need to allow mDNS on UDP 5353 in addition to SoundTube on TCP 5173, both on your trusted local network only. The IP address link remains a fallback. Some guest devices or browser/network combinations do not resolve `.local`; in that case use the IP address or configure a DHCP reservation and local DNS name in your router.

## 5. Optional systemd service at boot

Do this after `npm run start:lan` works. Stop that manual server with **Ctrl+C** before installing the service; both cannot use port 5173 at once. In the SoundTube folder, run:

```sh
bash scripts/install-service.sh
```

The script checks for Node.js 20+, builds SoundTube, writes `/etc/systemd/system/soundtube.service`, enables it at boot, and starts it now. It runs the app as your normal user, not as root. It uses the current folder and the Node binary found by `command -v node`, so it also works when Node is installed under your home directory. It refuses to replace a manually running SoundTube server on port 5173. If you move the project folder or change Node installations later, rerun the script so the service gets the new paths. It does not delete your `.env` or local data.

The generated unit is equivalent to the following; the installer fills in the real user and paths:

```ini
[Unit]
Description=SoundTube local media server
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
User=YOUR_USER
WorkingDirectory="/absolute/path/to/soundtube"
Environment=HOST=0.0.0.0
Environment=PORT=5173
Environment=APP_SERVE_STATIC=1
Environment=SOUNDTUBE_NODE_BIN="/absolute/path/to/node"
Environment=SOUNDTUBE_NPM_BIN="/absolute/path/to/npm"
ExecStart="/bin/bash" "/absolute/path/to/soundtube/scripts/run-lan.sh"
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=multi-user.target
```

`WorkingDirectory` points to the original installation folder containing `.env` and local server data. `ExecStart` runs the update-aware launcher, which starts the active version. `SOUNDTUBE_NODE_BIN` and `SOUNDTUBE_NPM_BIN` point to the installed Node.js and npm binaries. `Restart=on-failure` restarts the launcher after a crash; the launcher handles a normal update restart itself. `WantedBy=multi-user.target` enables boot startup. The `.env` credentials remain in your project folder; the unit file does not contain them. If you prefer to write the unit manually, replace every placeholder above, save it as `/etc/systemd/system/soundtube.service`, then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now soundtube.service`.

Check the service and its logs with:

```sh
sudo systemctl status soundtube.service
sudo journalctl -u soundtube.service -n 50 --no-pager
```

The **server** starts at boot. Playback still needs a browser open on the playback PC at `http://127.0.0.1:5173/`; that browser claims the host role automatically. The service does not launch a browser. If you want the browser to open when you log in to the desktop, add this project's `scripts/open-host.sh` as a startup application. On desktops supporting XDG autostart, create `~/.config/autostart/soundtube-host.desktop` with:

```ini
[Desktop Entry]
Type=Application
Name=SoundTube Host
Exec="/absolute/path/to/soundtube/scripts/open-host.sh"
Terminal=false
```

Replace the path with the output of `pwd -P` from your SoundTube folder plus `/scripts/open-host.sh`. The script waits for the service, then opens the local host page in your default browser. It needs `curl` and `xdg-open` (`xdg-utils` on Ubuntu/Debian). Desktop autostart runs at **login**, not before; log in to the playback PC for music to start. If the browser blocks autoplay after a fresh login, press Play once. Guest queue changes can still be saved while the host browser is closed.

## Updating

After you install a version with the update-aware launcher, the host browser checks for a newer **published GitHub release** when it opens. Use **Check for updates** in the host sidebar to check again. When one is available, read its release details and choose **Update now**. SoundTube downloads and builds that release in `.local-updates/`, switches to it only after a successful build, and restarts. Playback pauses during the restart. If the new server immediately fails to start, the launcher restores the previous version. Guests cannot start updates. GitHub must be reachable from the playback PC, and `tar` must be installed.

The original installation folder stays in place. Its `.env`, party state, quota count, and browser data are **not copied into each release folder**. Keep starting SoundTube from the original folder, whether with `npm run start:lan` or the systemd service. Do not start it from inside `.local-updates/releases/`.

**One-time move from an older ZIP install:** stop the manually running server. Extract a new SoundTube ZIP beside your existing folder, then copy the extracted project's files **into your existing SoundTube folder**, replacing code files but keeping the existing folder and its hidden `.env` and `.local-*.json` files. The following example uses placeholder paths; both folders must contain `package.json`:

```sh
cp -a -- /path/to/new-extracted-folder/. /path/to/current-soundtube-folder/
cd /path/to/current-soundtube-folder
npm ci
npm run build
npm run start:lan
```

Do not delete the old folder or run `cp .env.example .env` again. If you use the systemd service, rerun `bash scripts/install-service.sh` once from that original folder instead of `npm run start:lan`. Back up `.env` and `.local-party-state.json` before this one-time migration.

If GitHub has no published release yet, the update check reports that fact and no update is offered. Release tags must match the version in `package.json` (for example, `v0.2.0`). Before the first managed update, a manual fallback is to stop SoundTube, update the source in its original folder, run `npm ci` and `npm run build`, and start it again. After a managed update, the launcher uses the version selected in `.local-updates/active`; changing the original source alone will not change the running version.

## Common problems

- **Port already used:** another process is listening on 5173. Stop that process or choose a free port and update the service and URLs consistently.
- **Service fails to start:** check `sudo journalctl -u soundtube.service -n 50 --no-pager`. If the folder or Node path changed, rerun the installer from the new folder.
- **Guest cannot connect:** check the host IP, firewall, Wi-Fi guest isolation, and whether the built server is listening.
- **`.local` name fails but IP works:** check `systemctl status avahi-daemon.service`, try `avahi-resolve-host-name soundtube.local` on the host, and check mDNS support and multicast access on the guest network.
- **Host does not auto-join:** open the app from the playback PC itself; a remote guest cannot claim the host role.
- **YouTube shows sample results or SoundCloud shows a setup message:** the corresponding credentials are not loaded. Check the `.env` in the server's working directory, then restart the service. Invalid credentials instead produce a provider error; check the server logs.
- **YouTube quota exceeded:** search and followed-channel refreshes use quota; wait for reset or request more quota through Google. Do not rotate keys to evade a quota limit.
- **Some YouTube videos fail:** owners can disable embedding. Use the app's skip behavior or open the video on YouTube.
